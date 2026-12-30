import { writeFileSync } from "node:fs";

export function checkLaunchDelay(started: number) {
  if (!process.argv.includes("--slow-checkout")) return;
  if (performance.now() - started < 14_900) throw new Error("Slow checkout was not exercised");
  console.log("[slow-checkout] received a launch result after a 15-second Git delay");
}

export function installCheckoutFailures(target: string) {
  // Exercise both sides of the checkout boundary using only the fixture daemon's PATH.
  writeFileSync(
    target,
    [
      "#!/bin/sh",
      "export PATH=/usr/bin:/bin",
      ...(process.argv.includes("--slow-checkout")
        ? ['case "$*" in *"worktree add -b codepiper/"*"/3-codex "*) sleep 15 ;; esac']
        : []),
      'case "$*" in',
      '  *"worktree add -b codepiper/"*"/2-opencode "*) git "$@" && exit 1; exit 2 ;;',
      '  *"worktree add -b codepiper/"*"/3-codex "*|*"worktree add -b codepiper/"*"/1-opencode "*) exit 1 ;;',
      "esac",
      'exec git "$@"',
      "",
    ].join("\n"),
    { mode: 0o700 }
  );
}
