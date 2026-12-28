import { realpath } from "node:fs/promises";
import type {
  ParallelCandidate,
  ParallelComparison,
  ParallelGroup,
  ParallelMember,
  ParallelPatch,
} from "@codepiper/core/src/parallel";
import { GitFileError, GitUtils, validateFilePath } from "./gitUtils";

const MAX_FILES = 2000;
const MAX_TEXT = 256 * 1024;

async function verifyCheckout(member: ParallelMember) {
  const { root, resolved } = await Promise.allKeyed({
    root: GitUtils.getRepoRoot(member.cwd),
    resolved: realpath(member.cwd),
  });
  if (root !== member.cwd || resolved !== member.cwd) throw new Error("Checkout moved");
}

async function inspect(member: ParallelMember, base: string): Promise<ParallelCandidate> {
  const empty = { ...member, files: [], untracked: [] };
  try {
    await verifyCheckout(member);
    const { head, currentBranch, files, status } = await Promise.allKeyed({
      head: GitUtils.resolveCommit(member.cwd, "HEAD"),
      currentBranch: GitUtils.getCurrentBranch(member.cwd),
      files: GitUtils.getWorkingDiffStat(member.cwd, base),
      status: GitUtils.getStatus(member.cwd),
    });
    const untracked = status.filter((file) => file.isUntracked).map((file) => file.path);
    if (files.length + untracked.length > MAX_FILES) {
      return { ...empty, error: `Over ${MAX_FILES} paths. Review this checkout in Git.` };
    }
    return { ...member, head, currentBranch, files, untracked };
  } catch {
    return { ...empty, error: "Cannot read the worktree or its base. Check git worktree list." };
  }
}

export async function compareGroup(group: ParallelGroup): Promise<ParallelComparison> {
  const members = await Promise.all(
    group.members.map((member) => inspect(member, group.baseCommit))
  );
  const paths = new Map<string, Set<number>>();
  for (const candidate of members) {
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
  return { ...group, members, overlaps, capturedAt: new Date().toISOString() };
}

async function candidateText(member: ParallelMember, path: string): Promise<string | null> {
  await verifyCheckout(member);
  if (!(await GitUtils.hasIndexFile(member.cwd, path))) return null;
  try {
    return await GitUtils.getFileAtRef(member.cwd, "WORKING_TREE", path, MAX_TEXT);
  } catch (error) {
    if (error instanceof GitFileError && error.status === 404) {
      const record = (await GitUtils.getStatus(member.cwd)).find((file) => file.path === path);
      if (record?.workTreeStatus === "D") return null;
    }
    throw error;
  }
}

async function baseText(member: ParallelMember, base: string, path: string) {
  await verifyCheckout(member);
  try {
    return await GitUtils.getFileAtRef(member.cwd, base, path, MAX_TEXT);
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
  const source = group.members.find((member) => member.id === left);
  const target = group.members.find((member) => member.id === right);
  if ((!source && left !== "base") || !target || left === right) {
    throw new GitFileError("Select two different sides of this run.", 404);
  }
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
  const members = comparison.members.map((item) => ({
    index: item.index,
    provider: item.provider,
    branch: item.branch,
    head: item.head,
    status: item.status,
    files: item.files,
    untracked: item.untracked,
    error: item.error,
  }));
  const manifest = {
    format: 1,
    baseCommit: comparison.baseCommit,
    capturedAt: comparison.capturedAt,
    requested: comparison.providers,
    members,
    overlaps: comparison.overlaps,
  };
  const summary = [
    "CodePiper parallel review",
    `Base ${manifest.baseCommit}`,
    `Captured ${manifest.capturedAt}`,
    `${members.length} of ${manifest.requested.length} sessions available`,
    "",
    ...members.map(
      (item) =>
        `${item.index + 1}. ${item.provider}  ${item.branch}  ${item.head ?? "unavailable"}\n   ${item.error ?? `${item.files.length} tracked changes, ${item.untracked.length} untracked paths`}`
    ),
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
