import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionHandle } from "@codepiper/core";
import type {
  ParallelComparison,
  ParallelGroup,
  ParallelLaunch,
  ParallelPatch,
} from "@codepiper/core/src/parallel";
import { checkLaunchDelay, installCheckoutFailures } from "./fixture-git";

export async function verifyParallel(options: {
  packageRoot: string;
  root: string;
  env: Record<string, string>;
  socket: string;
  crashDaemon: () => Promise<void>;
  stopDaemon: () => Promise<void>;
  startDaemon: () => Promise<void>;
  livePanes: (sessions: SessionHandle[]) => string[];
  exchange: (session: SessionHandle, round: 1 | 2) => Promise<void>;
  api: <T>(path: string, method?: string, body?: object) => Promise<T>;
}) {
  const { root, env, socket, api, exchange, livePanes, startDaemon, stopDaemon } = options;
  const repo = join(root, "sample repo");
  const cli = resolve(options.packageRoot, "bin/codepiper");
  mkdirSync(repo);
  function git(cwd: string, ...args: string[]) {
    const result = Bun.spawnSync(["git", "-C", cwd, ...args], { env, cwd: root, timeout: 10000 });
    assert.equal(result.exitCode, 0, `git ${args[0]} failed`);
    return result.stdout.toString().trim();
  }
  async function command(args: string[], success = true) {
    const child = Bun.spawn(
      [process.execPath, "--no-install", "--no-env-file", cli, ...args, "--socket", socket],
      { env, cwd: repo, stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: 45000 }
    );
    const { exit, stdout, stderr } = await Promise.allKeyed({
      exit: child.exited,
      stdout: new Response(child.stdout).text(),
      stderr: new Response(child.stderr).text(),
    });
    if (success && exit !== 0)
      throw new Error(`CLI ${args[0]} ${args[1]} failed (${exit}). ${stderr.slice(0, 180)}`);
    if (!success) assert.notEqual(exit, 0, `CLI ${args[0]} unexpectedly succeeded`);
    return stdout;
  }
  async function parallel<T>(...args: string[]) {
    return JSON.parse(await command(["parallel", ...args, "--json"])) as T;
  }

  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Local fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, ".gitignore"), "*.cache\n");
  const file = "code [a].ts";
  const write = (cwd: string, text: string) => writeFileSync(join(cwd, file), text);
  const read = (cwd: string) => readFileSync(join(cwd, file), "utf8");
  write(repo, "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const start = git(repo, "rev-parse", "HEAD");
  write(repo, "later commit\n");
  git(repo, "commit", "-am", "later");
  const latest = git(repo, "rev-parse", "HEAD");
  write(repo, "dirty source\n");
  await command(
    ["parallel", "start", "--base", "no-commit", "-p", "opencode", "-p", "codex"],
    false
  );
  const launch = await parallel<ParallelLaunch>(
    "start",
    "--base",
    "HEAD~1",
    "--dir",
    ".",
    "--label",
    "Two approaches",
    "-p",
    "codex",
    "-p",
    "opencode",
    "-p",
    "claude-code",
    "-p",
    "codex"
  );
  assert.deepEqual(launch.failures, []);
  assert.equal(launch.dirtySource, true);
  const { id, members, baseCommit } = launch.group;
  assert.equal(baseCommit, start);
  assert.equal(members.length, 4);
  assert.equal(new Set(members.map((member) => member.branch)).size, 4);
  const { sessions } = await api<{ sessions: SessionHandle[] }>("/sessions");
  assert.equal(sessions.length, 4);
  const panes = livePanes(sessions);
  const [a, b, c, d] = members;
  assert(a && b && c && d);
  for (const member of members) {
    assert.equal(git(member.cwd, "rev-parse", "HEAD"), start);
    assert.equal(git(member.cwd, "branch", "--show-current"), member.branch);
    assert.equal(read(member.cwd), "base\n");
  }
  assert(!existsSync(join(root, ".claude/projects", c.cwd.replace(/\//g, "-"))));
  write(a.cwd, "candidate one\n");
  git(a.cwd, "commit", "-am", "first option");
  write(b.cwd, "candidate two\n");
  writeFileSync(join(b.cwd, "new.txt"), "stage me\n");
  git(b.cwd, "add", "new.txt");
  writeFileSync(join(c.cwd, "proposal.txt"), "local contents\n");
  writeFileSync(join(d.cwd, "scratch.cache"), "ignored\n");

  // Cross the historical two-second auto-Enter timer before the first intentional message.
  await Bun.sleep(2200);
  for (const session of sessions) await exchange(session, 1);
  await options.crashDaemon();
  assert.deepEqual(livePanes(sessions), panes);
  await startDaemon();
  assert.deepEqual(livePanes(sessions), panes);
  for (const session of sessions) await exchange(session, 2);
  assert.deepEqual(livePanes(sessions), panes);
  const groups = await parallel<{ groups: ParallelLaunch["group"][] }>("list");
  assert.equal(groups.groups[0]?.id, id);
  assert.equal(groups.groups[0]?.members.length, 4);
  const comparison = await parallel<ParallelComparison>("show", id);
  assert.deepEqual(comparison.overlaps, [{ path: file, indexes: [0, 1] }]);
  assert.equal(comparison.members[1]?.files.length, 2);
  assert.deepEqual(comparison.members[2]?.untracked, ["proposal.txt"]);
  assert.deepEqual(comparison.members[3]?.untracked, []);
  const patch = await parallel<ParallelPatch>(
    "diff",
    id,
    "--left",
    "1",
    "--right",
    "2",
    "--path",
    file
  );
  assert.equal(Bun.diff.applyPatch(read(a.cwd), patch.patch), read(b.cwd));
  const zip = join(root, "report.zip");
  await parallel("report", id, "--out", zip);
  assert.equal(statSync(zip).mode & 0o077, 0);
  const bytes = await Bun.file(zip).bytes();
  const entries = await new Bun.Archive(bytes).files();
  const report = await entries.get("review.json")?.text();
  assert.ok(report);
  assert(report.includes("proposal.txt"));
  assert(
    !(
      report.includes("local contents") ||
      report.includes("candidate two") ||
      report.includes(root)
    )
  );
  await command(["parallel", "report", id, "--out", zip], false);
  assert.deepEqual(await Bun.file(zip).bytes(), bytes);
  for (const member of members)
    await api(`/sessions/${member.id}/${member.index % 2 ? "kill" : "stop"}`, "POST");
  const after = await parallel<ParallelComparison>("show", id);
  assert(after.members.every((member) => member.status === "STOPPED" && !member.error));
  assert.equal(read(a.cwd), "candidate one\n");
  assert.equal(read(b.cwd), "candidate two\n");
  assert(existsSync(join(c.cwd, "proposal.txt")));
  assert(existsSync(join(d.cwd, "scratch.cache")));
  assert.equal(read(repo), "dirty source\n");
  assert.equal(git(repo, "rev-parse", "HEAD"), latest);
  assert.equal(git(repo, "stash", "list"), "");

  // Exercise the old single-session contract as well, including clean-only disposal.
  for (const scenario of ["clean", "ignored", "edited", "keep"]) {
    const flag = scenario === "keep" ? "--keep-worktree" : "--worktree";
    await command(["start", "-p", "opencode", "--validate", flag]);
    const result = await api<{ sessions: SessionHandle[] }>("/sessions");
    const single = result.sessions.find(
      (session) => session.status === "STARTING" || session.status === "RUNNING"
    );
    assert(single && !single.metadata?.parallel && single.metadata?.worktree);
    assert.equal(read(single.cwd), "later commit\n");
    if (scenario === "ignored") writeFileSync(join(single.cwd, "scratch.cache"), "local\n");
    if (scenario === "edited") write(single.cwd, "work in progress\n");
    await api(`/sessions/${single.id}/${scenario === "clean" ? "stop" : "kill"}`, "POST");
    assert.equal(existsSync(single.cwd), scenario !== "clean", scenario);
    if (scenario === "edited") assert.equal(read(single.cwd), "work in progress\n");
    if (scenario === "ignored") assert(existsSync(join(single.cwd, "scratch.cache")));
  }
  await stopDaemon();
  await startDaemon();
  const recovered = await parallel<ParallelComparison>("show", id);
  assert.deepEqual(recovered.overlaps, comparison.overlaps);
  assert.equal(recovered.baseCommit, start);

  installCheckoutFailures(join(root, "bin", "git"));
  async function refusedLaunch(...providers: string[]) {
    const args = providers.flatMap((provider) => ["-p", provider]);
    return JSON.parse(
      await command(
        [
          "parallel",
          "start",
          "--launch-id",
          crypto.randomUUID(),
          "--label",
          "Recover me",
          ...args,
          "--json",
        ],
        false
      )
    ) as ParallelLaunch;
  }
  const mixedStarted = performance.now();
  const mixed = await refusedLaunch("codex", "opencode", "codex", "opencode");
  checkLaunchDelay(mixedStarted);
  assert.deepEqual(
    mixed.group.members.map((item) => item.index),
    [0, 3]
  );
  assert.deepEqual(
    mixed.failures.map((item) => item.index),
    [1, 2]
  );
  const [kept, missing] = mixed.failures;
  assert(kept && missing && existsSync(kept.cwd) && !existsSync(missing.cwd));
  write(kept.cwd, "edit in a retained checkout\n");
  const stopped = await refusedLaunch("opencode", "opencode");
  assert.equal(stopped.group.members.length, 0);
  assert.equal(stopped.failures.length, 2);
  const live = (await api<{ sessions: SessionHandle[] }>("/sessions")).sessions.filter((row) =>
    mixed.group.members.some((item) => item.id === row.id)
  );
  assert.equal(live.length, 2);
  const original = livePanes(live);
  for (const row of live) await exchange(row, 1);
  await options.crashDaemon();
  await startDaemon();
  assert.deepEqual(livePanes(live), original);
  for (const row of live) await exchange(row, 2);
  const listed = await parallel<{ groups: ParallelGroup[] }>("list");
  for (const receipt of [mixed, stopped])
    assert(listed.groups.some((g) => g.id === receipt.group.id));
  const launchId = mixed.group.launchId;
  assert(launchId);
  const found = await parallel<{ groups: ParallelGroup[] }>("list", "--launch-id", launchId);
  assert.deepEqual(
    found.groups.map((group) => group.id),
    [mixed.group.id]
  );
  await command(
    ["parallel", "start", "--launch-id", launchId, "-p", "codex", "-p", "codex"],
    false
  );
  assert.deepEqual((await parallel<{ groups: ParallelGroup[] }>("list")).groups, listed.groups);
  assert.deepEqual(livePanes(live), original);
  const afterCrash = await parallel<ParallelComparison>("show", mixed.group.id);
  assert.deepEqual(
    afterCrash.slots?.map((slot) => slot.state),
    ["started", "failed", "failed", "started"]
  );
  assert.deepEqual(
    afterCrash.slots?.slice(1, 3).map((slot) => slot.checkout),
    ["available", "missing"]
  );
  assert.equal(afterCrash.launchId, launchId);
  assert.equal(afterCrash.retained?.[0]?.cwd, kept.cwd);
  const retainedPatch = await parallel<ParallelPatch>(
    "diff",
    mixed.group.id,
    "--right",
    "2",
    "--path",
    file
  );
  assert.equal(Bun.diff.applyPatch("later commit\n", retainedPatch.patch), read(kept.cwd));
  await command(["parallel", "diff", mixed.group.id, "--right", "3", "--path", file], false);
  const failed = await parallel<ParallelComparison>("show", stopped.group.id);
  assert.deepEqual(
    failed.slots?.map((slot) => slot.state),
    ["failed", "failed"]
  );
  assert.equal(failed.members.length, 0);
  for (const session of live) await api(`/sessions/${session.id}/stop`, "POST");
  assert.equal(read(repo), "dirty source\n");
  assert.equal(read(kept.cwd), "edit in a retained checkout\n");
  assert(!existsSync(missing.cwd));
  console.log("[launch-reference] pass: CLI lookup and duplicate refused after daemon crash");
  console.log(
    "[recovery] pass: partial and all-failed runs, surviving processes, retained diff and missing checkout"
  );
}
