import { SUPPORTED_PROVIDERS } from "../../../core";

export const parallelHelp = `Usage: codepiper parallel <command> [options]

  start  -p codex -p opencode [-d <repo>] [--base <ref>] [--label <name>] [--launch-id <uuid-v4>]
  list   [--launch-id <uuid-v4>]
  show   <run-id>
  diff   <run-id> --path <tracked-file> --right <number> [--left <number|base>]
  report <run-id> --out <new.zip>

Choose 2–4 providers, including repeats (${SUPPORTED_PROVIDERS.join(", ")}).
Put --model <id> or --effort <level> after the -p it applies to. For example,
  codepiper parallel start -p claude-code --model sonnet -p codex --effort high
Only committed files are checked out. Worktrees stay on disk after stop.
Attach to each terminal to confirm trust and enter a task.
Show includes failed starts, retained checkouts and tracked changes since launch.
Use a fresh lowercase UUID v4 for each new launch. After a lost reply, look it up
with list --launch-id before retrying. Only updated daemons reject duplicate IDs,
and only while they retain the run history.
Diff accepts one-based candidate numbers. The left side defaults to the starting commit.
The ZIP lists filenames and counts. It excludes source text and terminal output.
All commands support --socket /path/to/socket and --json.`;
