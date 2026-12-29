import type {
  ParallelComparison,
  ParallelGroup,
  ParallelMember,
  ParallelPatch,
  ParallelRetainedCandidate,
  ParallelRunSlot,
} from "../../../core/src/parallel";
import { GitFileError, GitUtils, validateFilePath } from "./gitUtils";
import { readWorktreeRegistry, verifyWorktree } from "./worktreeIdentity";

const MAX_FILES = 2000;
const MAX_TEXT = 256 * 1024;

type Checkout = Omit<ParallelMember, "status">;
type Availability = NonNullable<ParallelRunSlot["checkout"]>;

function retainedSlots(group: ParallelGroup): Checkout[] {
  const entries: Checkout[] = [];
  for (const { id, index, provider, branch, cwd, state } of group.slots ?? []) {
    if ((state === "failed" || state === "interrupted") && id && branch && cwd)
      entries.push({ id, index, provider, branch, cwd });
  }
  return entries;
}

function verifyCandidate(
  member: Checkout,
  source: Awaited<ReturnType<typeof readWorktreeRegistry>>
) {
  // A failed launch has no session record to follow a branch switch.
  return verifyWorktree(source, {
    id: member.id,
    cwd: member.cwd,
    requiredBranch: "status" in member ? undefined : member.branch,
  });
}

async function inspect(member: Checkout, base: string, currentBranch: string | undefined) {
  const empty = { files: [], untracked: [] };
  if (!currentBranch) {
    return { ...empty, error: "Cannot verify the worktree. Check git worktree list." };
  }
  try {
    const { head, files, status } = await Promise.allKeyed({
      head: GitUtils.resolveCommit(member.cwd, "HEAD"),
      files: GitUtils.getWorkingDiffStat(member.cwd, base),
      status: GitUtils.getStatus(member.cwd),
    });
    const untracked = status.filter((file) => file.isUntracked).map((file) => file.path);
    if (files.length + untracked.length > MAX_FILES) {
      return { ...empty, error: `Over ${MAX_FILES} paths. Review this checkout in Git.` };
    }
    return { head, currentBranch, files, untracked };
  } catch {
    return { ...empty, error: "Cannot read the worktree or its base. Check git worktree list." };
  }
}

export async function compareGroup(group: ParallelGroup): Promise<ParallelComparison> {
  const registry = await readWorktreeRegistry(group.repoRoot).catch(() => undefined);
  const states = new Map<string, Availability>();
  async function read<T extends Checkout>(member: T) {
    const checked = registry && (await verifyCandidate(member, registry));
    const branch = checked?.state === "verified" ? checked.branch : undefined;
    states.set(
      member.id,
      checked?.state === "verified"
        ? "available"
        : checked?.state === "missing"
          ? "missing"
          : "unverified"
    );
    return { ...member, ...(await inspect(member, group.baseCommit, branch)) };
  }
  const { members, attempted } = await Promise.allKeyed({
    members: Promise.all(group.members.map(read)),
    attempted: Promise.all(retainedSlots(group).map(read)),
  });
  const retained = attempted.filter((item) => states.get(item.id) === "available");
  const slots = group.slots?.map((slot) => ({
    ...slot,
    checkout: slot.id ? states.get(slot.id) : undefined,
  }));
  const paths = new Map<string, Set<number>>();
  for (const candidate of [...members, ...retained].sort((a, b) => a.index - b.index)) {
    const touched = candidate.files.flatMap((file) =>
      file.origPath ? [file.origPath, file.path] : [file.path]
    );
    for (const path of [...touched, ...candidate.untracked]) {
      const indexes = paths.get(path) ?? new Set<number>();
      indexes.add(candidate.index);
      paths.set(path, indexes);
    }
  }
  const overlaps = [...paths]
    .filter(([, slots]) => slots.size > 1)
    .map(([path, indexes]) => ({ path, indexes: [...indexes] }));
  return { ...group, members, slots, retained, overlaps, capturedAt: new Date().toISOString() };
}

async function candidateText(member: Checkout, path: string): Promise<string | null> {
  if (!(await GitUtils.hasIndexFile(member.cwd, path))) return null;
  try {
    return (await GitUtils.getFileAtRef(member.cwd, "WORKING_TREE", path, MAX_TEXT)).content;
  } catch (error) {
    if (error instanceof GitFileError && error.status === 404) {
      const record = (await GitUtils.getStatus(member.cwd)).find((file) => file.path === path);
      if (record?.workTreeStatus === "D") return null;
    }
    throw error;
  }
}

async function baseText(member: Checkout, base: string, path: string) {
  try {
    return (await GitUtils.getFileAtRef(member.cwd, base, path, MAX_TEXT)).content;
  } catch (error) {
    if (error instanceof GitFileError && error.status === 404) return null;
    throw error;
  }
}

export async function compareText(
  group: ParallelGroup,
  left: string,
  right: string,
  path: string
): Promise<ParallelPatch> {
  validateFilePath(path);
  const candidates = [...group.members, ...retainedSlots(group)];
  const source = candidates.find((member) => member.id === left);
  const target = candidates.find((member) => member.id === right);
  if ((!source && left !== "base") || !target || left === right) {
    throw new GitFileError("Select two different sides of this run.", 404);
  }
  const registry = await readWorktreeRegistry(group.repoRoot);
  const sides = source ? [source, target] : [target];
  const verified = await Promise.all(sides.map((member) => verifyCandidate(member, registry)));
  if (verified.some((value) => value.state !== "verified")) throw new Error("Unverified worktree");
  const { before, after } = await Promise.allKeyed({
    before: source ? candidateText(source, path) : baseText(target, group.baseCommit, path),
    after: candidateText(target, path),
  });
  if (before === null && after === null)
    throw new GitFileError("Neither side tracks this path.", 404);
  const name = path.replace(/\p{Cc}/gu, (ch) => encodeURIComponent(ch));
  const patch = Bun.diff.createPatch(before ?? "", after ?? "", {
    oldFileName: before === null ? "/dev/null" : `a/${name}`,
    newFileName: after === null ? "/dev/null" : `b/${name}`,
    context: 3,
    maxEditLength: 4000,
  });
  if (patch === undefined)
    throw new GitFileError("Too many changed lines. Open this checkout in Git.", 413);
  return { left, right, path, patch, leftExists: before !== null, rightExists: after !== null };
}

export async function reviewArchive(comparison: ParallelComparison) {
  // Explicit allowlist. Never serialize launch metadata, absolute directories or sources.
  const review = (item: ParallelRetainedCandidate) => ({
    index: item.index,
    provider: item.provider,
    branch: item.branch,
    head: item.head,
    files: item.files,
    untracked: item.untracked,
    error: item.error,
  });
  const members = comparison.members.map((item) => ({ ...review(item), status: item.status }));
  const retained = (comparison.retained ?? []).map(review);
  const slots = comparison.slots?.map(({ index, provider, state, checkout, branch }) => ({
    index,
    provider,
    state,
    checkout,
    branch,
  }));
  const manifest = {
    format: 1,
    baseCommit: comparison.baseCommit,
    capturedAt: comparison.capturedAt,
    requested: comparison.providers,
    members,
    retained,
    slots,
    overlaps: comparison.overlaps,
  };
  const summary = [
    "CodePiper parallel review",
    `Base ${manifest.baseCommit}`,
    `Captured ${manifest.capturedAt}`,
    `${members.length} of ${manifest.requested.length} sessions available`,
    "",
    ...comparison.providers.map((provider, index) => {
      const slot = slots?.[index];
      const item =
        members.find((entry) => entry.index === index) ??
        retained.find((entry) => entry.index === index);
      const state = slot
        ? `  ${slot.state}${slot.checkout ? `, checkout ${slot.checkout}` : ""}`
        : "";
      const name = `${index + 1}. ${provider}${state}`;
      if (!item) return name;
      const counts = `${item.files.length} tracked changes, ${item.untracked.length} untracked paths`;
      return `${name}  ${item.branch}  ${item.head ?? "unavailable"}\n   ${item.error ?? counts}`;
    }),
    "",
    `${manifest.overlaps.length} shared paths. Overlap alone does not establish a merge conflict.`,
    "Counts include tracked edits since the base, including unstaged edits. Untracked entries are names only.",
    "See review.json for filenames and line counts. Review filenames before sharing.",
  ];
  return new Bun.Archive(
    {
      "summary.txt": `${summary.join("\n")}\n`,
      "review.json": `${JSON.stringify(manifest, null, 2)}\n`,
    },
    { format: "zip" }
  ).bytes();
}
