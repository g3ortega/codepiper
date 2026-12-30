#!/usr/bin/env bun

import { version } from "../../../package.json";
import { SUPPORTED_PROVIDERS } from "../../core";
import { assertRuntime } from "../../core/src/runtime";
import { parallelHelp } from "./commands/parallelHelp";

const COMMANDS = {
  auth: async (args) => (await import("./commands/auth")).runAuthCommand(args),
  daemon: async (args) => (await import("./commands/daemon")).runDaemonCommand(args),
  retention: async (args) => (await import("./commands/retention")).runRetentionCommand(args),
  start: async (args) => (await import("./commands/start")).runStartCommand(args),
  parallel: async (args) => (await import("./commands/parallel")).runParallelCommand(args),
  stop: async (args) => (await import("./commands/stop")).runStopCommand(args),
  kill: async (args) => (await import("./commands/stop")).runKillCommand(args),
  resume: async (args) => (await import("./commands/session")).runResumeCommand(args),
  resize: async (args) => (await import("./commands/resize")).runResizeCommand(args),
  sessions: async (args) => (await import("./commands/sessions")).runSessionsCommand(args),
  history: async (args) => (await import("./commands/history")).runHistoryCommand(args),
  export: async (args) => (await import("./commands/export")).runExportCommand(args),
  rename: async (args) => (await import("./commands/session")).runRenameCommand(args),
  tag: async (args) => (await import("./commands/session")).runTagCommand(args),
  keep: async (args) => (await import("./commands/keep")).runKeepCommand(args),
  delete: async (args) => (await import("./commands/delete")).runDeleteCommand(args),
  attach: async (args) => (await import("./commands/attach")).runAttachCommand(args),
  send: async (args) => (await import("./commands/send")).runSendCommand(args),
  keys: async (args) => (await import("./commands/keys")).runKeysCommand(args),
  tail: async (args) => (await import("./commands/tail")).runTailCommand(args),
  model: async (args) => (await import("./commands/model")).runModelCommand(args),
  providers: async (args) => (await import("./commands/providers")).runProvidersCommand(args),
  policy: async (args) => (await import("./commands/policy")).runPolicyCommand(args),
  "policy-set": async (args) => (await import("./commands/policy-set")).runPolicySetCommand(args),
  audit: async (args) => (await import("./commands/audit")).runAuditCommand(args),
  analytics: async (args) => (await import("./commands/analytics")).runAnalyticsCommand(args),
  workspace: async (args) => (await import("./commands/workspace")).runWorkspaceCommand(args),
  "env-set": async (args) => (await import("./commands/env-set")).runEnvSetCommand(args),
  logs: async (args) => (await import("./commands/logs")).runLogsCommand(args),
  doctor: async (args) => (await import("./commands/doctor")).runDoctorCommand(args),
  workflow: async (args) => (await import("./commands/workflow")).runWorkflowCommand(args),
  "hook-forward": async () => (await import("./commands/hook-forward")).runHookForwardCommand(),
} satisfies Record<string, (args: string[]) => unknown>;

type CommandName = keyof typeof COMMANDS;

const commandGroups = new Set<CommandName>([
  "analytics",
  "auth",
  "daemon",
  "retention",
  "env-set",
  "parallel",
  "policy",
  "policy-set",
  "workflow",
  "workspace",
]);

function requestedHelp(command: CommandName, args: string[]) {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "-h" || arg === "--help") return true;
    if (!commandGroups.has(command) && command !== "send" && command !== "keys") break;
  }
  return false;
}

function printUsage(): void {
  console.log(`Usage: codepiper <command> [options]

Commands:
  auth          Manage authentication (status, reset-password, reset-mfa, sessions)
  daemon        Start/stop/status of the codepiper daemon
  retention     Preview startup history cleanup without starting the daemon
  start         Start a new session
  parallel      Launch isolated worktrees and compare the results
  stop          Stop a session gracefully
  kill          Force kill a session
  resume        Reopen a stopped session
  resize        Resize a session terminal
  sessions      List sessions or look up a launch
  history       Search saved messages or events
  export        Save a conversation as Markdown or JSON
  rename        Name a session
  tag           Show or change the tags of a session
  keep          Keep a session through automatic cleanup
  delete        Delete the saved history of a stopped session
  attach        Attach to a session (interactive or follow mode)
  send          Send text to a session
  keys          Send key sequences to a session
  tail          Read the latest local screen
  model         Show requested and last observed model
  providers     List supported providers and capabilities
  policy        Manage permission policies (list, get, create, update, delete, toggle, default)
  policy-set    Manage policy sets (list, get, create, update, delete, add-policy, remove-policy)
  audit         View policy decision audit log
  analytics     View analytics (overview, sessions, tools, tokens, activity)
  workspace     Manage workspaces (list, get, create, update, delete)
  env-set       Manage environment sets (list, get, create, update, delete)
  logs          Print and follow the events of a session
  doctor        Run diagnostics and health checks
  workflow      Manage and execute workflows

Internal Commands (called by hooks, not for direct use):
  hook-forward    Forward hook events to daemon

Options:
  -h, --help     Show help for a command or subcommand
  -v, --version  Print the installed CodePiper version

Examples:
  codepiper retention                                    # Preview history cleanup
  codepiper daemon --detach                              # Start daemon in background
  codepiper daemon stop                                  # Stop daemon
  codepiper start --provider claude-code --dir /path     # Start session
  codepiper start --provider codex --dir /path           # Start Codex session
  codepiper start --provider opencode --dir /path        # Start OpenCode terminal
  codepiper parallel start -p codex -p opencode          # Two isolated worktrees
  codepiper parallel list --help                         # How to look up a lost launch
  codepiper stop <session-id>                            # Stop session
  codepiper sessions --waiting                           # Sessions that need you
  codepiper attach <session-id>                          # Attach to session
  codepiper policy list                                  # List all policies
  codepiper policy-set list                              # List policy sets
  codepiper analytics                                    # View analytics overview
  codepiper workspace list                               # List workspaces
  codepiper audit --session <id>                         # View audit log

Commands take a session ID, the first characters of it, or its name.
For more information, visit https://github.com/g3ortega/codepiper
`);
}

function printCommandHelp(command: CommandName): void {
  const help: Record<CommandName, string> = {
    parallel: parallelHelp,
    auth: `Usage: codepiper auth <subcommand> [options]

Manage authentication and security settings.

Subcommands:
  status          Show auth configuration status
  reset-password  Reset the dashboard password (or generate one)
  reset-mfa       Disable two-factor authentication
  sessions        List active login sessions
  revoke-all      Revoke all active sessions

Options:
  -s, --socket <path>   Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper auth status
  codepiper auth reset-password
  codepiper auth reset-password --generate
  codepiper auth reset-mfa
  codepiper auth sessions
  codepiper auth revoke-all`,

    retention: `Usage: codepiper retention [--json]

Preview the next startup using this shell's environment. Reads only the local
SQLite database. Does not contact the daemon, run migrations or delete history.

CodePiper keeps saved sessions until you delete them. With
CODEPIPER_RETENTION_HOURS set, startup removes stopped and crashed sessions
older than that. Kept sessions and unfinished workflows are skipped.

Options:
  --json       Print counts and effective settings without paths or session data

Examples:
  codepiper retention
  CODEPIPER_RETENTION_HOURS=720 codepiper retention --json
  CODEPIPER_DB_PATH=/path/to/copy.db codepiper retention`,

    daemon: `Usage: codepiper daemon [start|stop|status] [options]

Start, stop, or check status of the codepiper daemon.

Subcommands:
  start         Start the daemon (default if no subcommand)
  stop          Stop the daemon named by this home directory’s PID file (no options)
  status        Show daemon status

Options:
  -s, --socket <path>         Unix socket path (default: /tmp/codepiper.sock)
  --detach                    Start daemon in background
  --web                       Enable web dashboard
  --port <port>               HTTP port for web dashboard (default: 3000, 0 disables HTTP)
  --web-dir <directory>       Custom web assets directory

Examples:
  codepiper retention                       # Preview history cleanup first
  CODEPIPER_RETENTION_HOURS=720 codepiper daemon --web  # Expire after 30 days
  codepiper daemon                          # Start daemon (foreground)
  codepiper daemon --detach                 # Start daemon (background)
  codepiper daemon --detach --socket /tmp/codepiper-dev.sock
  codepiper daemon --detach --web           # Background + web dashboard
  codepiper daemon stop                     # Stop daemon
  codepiper daemon status                   # Check daemon status

Environment Variables:
  CODEPIPER_SOCKET       Unix socket path (default: /tmp/codepiper.sock)
  CODEPIPER_DB_PATH      SQLite database path (default: ~/.codepiper/codepiper.db)
  CODEPIPER_RETENTION_HOURS  Remove older stopped sessions on start (default: keep all)
  CODEPIPER_WS_PORT      WebSocket port (default: 9999)
  CODEPIPER_HTTP_PORT    HTTP port (default: 3000, overridden by --port)`,

    start: `Usage: codepiper start [options]

Start a new session with the specified provider.

Options:
  -p, --provider <provider>   Provider to use (${SUPPORTED_PROVIDERS.join(", ")})
  -d, --dir <directory>       Working directory (default: current directory)
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -b, --billing <mode>        Billing mode: subscription (default) or api
  --dangerous                 Bypass CodePiper policy checks for this session
  --model <id>                Model ID or alias for Claude Code or Codex
  --effort <level>            Reasoning effort for Claude Code or Codex
  --fallback-model <ids>      Up to three models for Claude Code to try when the
                              first is overloaded
  --env-set <id>              Environment set to apply (repeatable)
  --worktree                  Start a new isolated branch at HEAD
  --create-branch <name>      Create a new branch in worktree
  --branch <name>             Use an existing local branch in a worktree
  --base <ref>                Start a new worktree branch at a commit
  --keep-worktree             Keep even a clean checkout on stop or kill
  --workspace <id>            Use a saved workspace path instead of --dir
  --validate                  Validate configuration before starting
  --launch-id <uuid-v4>       Supply a fresh lowercase UUID v4 for this launch
  -- [args...]                Additional arguments to pass to the provider

Save the optional launch ID before starting. If a reply is lost, run
codepiper sessions --launch-id <uuid-v4> on the same daemon. Only updated
daemons reject duplicate IDs, and only while they retain the record.

OpenCode starts an interactive terminal with its own server (--standalone).
It does not accept --dangerous or extra provider arguments.

Examples:
  codepiper start --provider claude-code --model sonnet --effort high
  codepiper start -p claude-code -d /path/to/repo
  codepiper start -p codex -d /path/to/repo
  codepiper start -p codex --launch-id <uuid-v4>
  codepiper start -p opencode -d /path/to/repo
  codepiper start --provider claude-code --worktree --create-branch feature-x
  codepiper start --provider codex --dangerous
  codepiper start --provider claude-code --env-set prod-keys
  codepiper start --provider claude-code -- --verbose`,

    stop: `Usage: codepiper stop <session-id> [options]

Stop a session gracefully.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper stop abc123de`,

    kill: `Usage: codepiper kill <session-id> [options]

Force kill a session.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper kill abc123de`,

    resize: `Usage: codepiper resize <session-id> <cols> <rows> [options]

Resize a session terminal.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper resize abc123de 120 40`,

    resume: `Usage: codepiper resume <session> [options]

Reopen a stopped or crashed session in its folder. A Claude Code or Codex
conversation continues where it ended.

Options:
  --model <id>                Continue with another model
  --effort <level>            Continue with another reasoning effort
  --restart                   Stop the terminal first if it still runs
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper resume abc123de
  codepiper resume api --model opus --restart`,

    rename: `Usage: codepiper rename <session> <name> | --clear

Name a session. The other commands and the dashboard accept the new name.

Examples:
  codepiper rename abc123de api refactor
  codepiper rename abc123de --clear`,

    tag: `Usage: codepiper tag <session> [tag...] [--remove <tag>]

Show the tags of a session, or add and remove some.

Examples:
  codepiper tag abc123de backend urgent
  codepiper tag abc123de --remove urgent`,

    keep: `Usage: codepiper keep <session-id> [--off] [-s, --socket <path>]

Keep a session and its history through automatic cleanup. Applies to every
client of this daemon. Worktree cleanup is separate. With --off an old session
may expire on the next cleanup if CODEPIPER_RETENTION_HOURS is set. List protected sessions with sessions --kept.`,

    delete: `Usage: codepiper delete <session-id> [-y, --yes] [-s, --socket <path>]

Delete the messages, events, usage and tags of one stopped session, and what
finished workflow runs read from it. Asks first unless you pass --yes. Refuses a running or kept session and one that an
unfinished workflow uses. Git worktrees and the provider's own files stay.`,

    history: `Usage: codepiper history <session-id> [options]

Read a page of saved messages, newest first. A search reads on until it finds
something. Follow the printed cursor with the same filters for the next page.

  --events                    Read raw event summaries instead of messages
  --search <text>             Literal text. Ignores case and accents
  --role <role>               user, assistant, tool or system (messages only)
  --source <source>           hook, transcript, statusline or pty (events only)
  --before <id>               Read an older page
  --after <id>                Read a newer page, or use 0 to start at the beginning
  --around <id>               Open nearby entries without filters
  --limit <n>                 Number of matches per page, 1–50 (default 25)
  --json                      Print entries and cursors as JSON
  -s, --socket <path>         Daemon socket path

  codepiper history 7b90a45c --role assistant --search "retry"
  codepiper history 7b90a45c --events --around 482`,

    export: `Usage: codepiper export <session-id> [options]

Save the whole conversation of a Claude Code session. Markdown leaves thinking
out. JSON has every transcript row. The file can contain secrets, so only you
can read it. An existing file is never replaced.

  --format <format>           md or json (default: md)
  -o, --output <file>         Default: codepiper-<id>.md in this folder
  -s, --socket <path>         Daemon socket path

  codepiper export 7b90a45c
  codepiper export 7b90a45c --format json --output conversation.json`,

    sessions: `Usage: codepiper sessions [options]

List sessions, those that need you first. With --launch-id, check one
launch without starting a terminal. Other commands accept the printed ID or name.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -f, --format <format>       Output format (table, json) (default: table)
  -p, --provider <provider>   Filter by provider
  --status <status>           Filter by status
  --waiting                   Only sessions that need you: an open question, or a
                              finished or failed turn
  --kept                      Only sessions protected from automatic cleanup
  --project <path>            Match a project and its managed worktrees (use . here)
  --search <text>             Match a name, ID, folder, branch, model or tag
  --tag <name>                Match an exact tag
  --launch-id <uuid-v4>       Look up a lowercase UUID v4 from start
  --json                      Shorthand for --format json

Lookup accepts socket and output options only. A registered session may have
stopped. A missing record does not rule out a launch. Check existing terminals
before starting again.

Examples:
  codepiper sessions
  codepiper sessions --launch-id <uuid-v4> --json
  codepiper sessions --waiting
  codepiper sessions --provider claude-code --status RUNNING`,

    attach: `Usage: codepiper attach <session-id> [options]

Attach to a running session for interactive use or to follow output.
Ctrl+C goes to the program. The first line says how to detach.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -f, --follow                Follow mode (read-only, no input)

Examples:
  codepiper attach abc123de
  codepiper attach abc123de --follow`,

    send: `Usage: codepiper send <session-id> [options] [--] [text]

Send text and/or an image to a session.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -n, --newline               Append newline (default: true)
  --draft                     Type one plain-text line without pressing Enter
  --no-newline                Omit the final Enter. Embedded line breaks still reach the terminal.
  --                          Treat all remaining arguments as text, even flags
  -i, --image <path-or-url>   Attach an image (local file or URL)

Examples:
  codepiper send abc123de "What is the capital of France?"
  codepiper send abc123de "Analyze this" --image ./screenshot.png
  codepiper send abc123de --image ./chart.png
  codepiper send abc123de -i https://example.com/diagram.png "Explain this"
  codepiper send abc123de "partial text" --no-newline
  codepiper send abc123de --draft -- "- revisar café --help"
  codepiper send abc123de /compact

Drafts reach the running terminal immediately. Inspect the line before pressing Enter.
Draft mode rejects line breaks, control characters and images. Put options before --.`,

    keys: `Usage: codepiper keys <session-id> <key...> [options]

Send key sequences to a session. Use -- before literal keys that start with a dash.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Supported keys:
  ctrl+c, ctrl+d, ctrl+r, enter, escape, tab, up, down, left, right

Examples:
  codepiper keys abc123de ctrl+c
  codepiper keys abc123de enter
  codepiper keys abc123de up up enter`,

    model: `Usage: codepiper model <session-id> [-s|--socket <path>]

Show the launch settings and last model reported by the transcript.
The transcript may lag behind the terminal. To change models, open
/model in Claude Code or Codex, or /models in OpenCode.`,

    providers: `Usage: codepiper providers [options]

List provider capabilities reported by the daemon.
Use --models codex to read the installed CLI's bundled list. Your account
may have access to different models.

  codepiper providers --models codex --format json

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -f, --format <format>       Output format (table, json) (default: table)

Examples:
  codepiper providers
  codepiper providers --format json`,

    policy: `Usage: codepiper policy <subcommand> [options]

Manage permission policies.

Subcommands:
  list          List all policies
  get <id>      Show policy details
  create        Create a new policy
  update <id>   Update a policy
  delete <id>   Delete a policy
  toggle <id>   Toggle policy enabled/disabled
  default       Show or set what happens when no rule matches (ask or deny)

Options:
  --session <id>    Filter by or assign to session
  --name <name>     Policy name
  --rules <json>    Policy rules (JSON string)
  --priority <n>    Policy priority
  --enabled <bool>  Enable/disable

Examples:
  codepiper policy list
  codepiper policy list --session abc123de
  codepiper policy get "Allow reads"
  codepiper policy create --name "Allow reads" --rules '[{"tool":"Read","action":"allow"}]'
  codepiper policy toggle "Allow reads"
  codepiper policy default deny`,

    "policy-set": `Usage: codepiper policy-set <subcommand> [options]

Manage policy sets.

Subcommands:
  list                              List all policy sets
  get <id>                          Show policy set details with member policies
  create                            Create a new policy set
  update <id>                       Update a policy set
  delete <id>                       Delete a policy set
  add-policy <set-id> <policy-id>   Add a policy to the set
  remove-policy <set-id> <policy-id> Remove a policy from the set

Options:
  --name <name>          Set name
  --description <desc>   Set description
  --default              Mark as default (auto-applied to new sessions)

Examples:
  codepiper policy-set list
  codepiper policy-set create --name "Production" --default
  codepiper policy-set add-policy Production "Allow reads"`,

    audit: `Usage: codepiper audit [options]

View policy decision audit log.

Options:
  --session <id>    Filter by session
  --limit <n>       Number of decisions to show (default: 50)
  -s, --socket <path>  Daemon socket path

Examples:
  codepiper audit
  codepiper audit --session abc123de
  codepiper audit --limit 100`,

    analytics: `Usage: codepiper analytics [subcommand] [options]

View analytics and usage statistics.

Subcommands:
  overview      Summary statistics (default)
  sessions      Session metrics
  tools         Tool usage breakdown
  tokens        Tokens and estimated cost by model
  activity      Activity timeline

Options:
  --days <n>        1, 7 (default), 30, or 0 for all time
  -s, --socket <path>  Daemon socket path

Examples:
  codepiper analytics
  codepiper analytics tokens --days 30
  codepiper analytics tools`,

    workspace: `Usage: codepiper workspace <subcommand> [options]

Manage workspaces.

Subcommands:
  list          List all workspaces
  get <id>      Show workspace details
  create        Create a new workspace
  update <id>   Update a workspace
  delete <id>   Delete a workspace

Options:
  --name <name>         Workspace name
  --path <path>         Workspace directory path

Examples:
  codepiper workspace list
  codepiper workspace create --name "Backend" --path /opt/repos/backend
  codepiper workspace get Backend`,

    "env-set": `Usage: codepiper env-set <subcommand> [options]

Manage environment variable sets.

Subcommands:
  list          List all environment sets
  get <id>      Show env set details with variables
  create        Create a new env set
  update <id>   Update an env set
  delete <id>   Delete an env set

Options:
  --name <name>         Set name
  --description <desc>  Set description
  --var KEY=VALUE       Set a variable (repeatable)
  --unset KEY           Remove a variable (update only, repeatable)
  --replace             Remove every variable that --var does not name (update only)

Examples:
  codepiper env-set list
  codepiper env-set create --name "Production" --var API_KEY=xxx --var DB_HOST=prod-db
  codepiper env-set update Production --var API_KEY=yyy --unset DB_HOST
  codepiper env-set get Production`,

    tail: `Usage: codepiper tail <session-id> [options]

Read the latest saved screen from this host. For an event stream, use logs.

Options:
  -f, --follow                Follow screen replacements, including shorter frames
  -n, --lines <count>         Number of lines to show (default: 50)

Examples:
  codepiper tail abc123de
  codepiper tail abc123de --lines 100
  codepiper tail abc123de --follow`,

    logs: `Usage: codepiper logs <session-id> [options]

Print the stored events of a session, oldest first, and follow new ones. To
search or go back through messages, use codepiper history.

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)
  -f, --follow                Follow mode (stream new events)
  -n, --tail <count>          Newest events to show (default: 100)
  --since <event-id>          Read forward from this ID, up to --tail events.
                              With --follow, without a limit
  --source <source>           Only hook or transcript events
  --type <type>               Only events of this type
  -m, --messages              Only the words of the person and the assistant
  --format <format>           pretty, text (same as --messages) or json

Examples:
  codepiper logs abc123de
  codepiper logs abc123de --tail 50
  codepiper logs abc123de --follow
  codepiper logs abc123de --format json`,

    doctor: `Usage: codepiper doctor [options]

Run diagnostics to check the health of the codepiper installation.

Checks:
  - tmux, Claude Code, Codex CLI and OpenCode CLI installations and versions
  - OpenCode support for --standalone
  - Whether ANTHROPIC_API_KEY is set
  - Daemon status

Options:
  -s, --socket <path>         Daemon socket path (overrides CODEPIPER_SOCKET)

Examples:
  codepiper doctor`,

    workflow: `Usage: codepiper workflow <subcommand> [options]

Manage and execute workflows.

Subcommands:
  create      Create a workflow from a YAML or JSON file
  list        List all workflows
  show        Show a workflow definition
  run         Execute a workflow
  status      Get execution status
  cancel      Cancel a running execution
  logs        View execution logs

Examples:
  codepiper workflow create workflow.yaml
  codepiper workflow list
  codepiper workflow run "Nightly review" --var project=/path
  codepiper workflow status <execution-id>`,

    "hook-forward": `Usage: codepiper hook-forward

Claude calls this command with one hook event on stdin. The daemon sets
CODEPIPER_UNIX_SOCK, CODEPIPER_SESSION and CODEPIPER_SECRET.

PermissionRequest returns a hook decision on stdout for allow or deny.
Both exit successfully. Ask leaves stdout empty so Claude can prompt you.`,
  };

  console.log(help[command]);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    printUsage();
    return;
  }

  if (args[0] === "--version" || args[0] === "-v") {
    console.log(version);
    return;
  }

  const command = args[0] as CommandName;

  const commandArgs = args.slice(1);
  if (requestedHelp(command, commandArgs)) {
    if (command in COMMANDS) {
      printCommandHelp(command);
    } else {
      printUsage();
    }
    return;
  }

  if (!(command in COMMANDS)) {
    console.error(`Error: Unknown command '${command}'`);
    console.error("Run 'codepiper --help' for usage information.");
    process.exit(1);
  }

  try {
    assertRuntime();
    await COMMANDS[command](commandArgs);
  } catch (error: any) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}

main();
