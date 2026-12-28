# Run CodePiper on a server

Run one daemon under the account that owns the projects and the provider logins. The dashboard controls that account's terminals. Keep the Unix socket private and the HTTP and WebSocket listeners on loopback. For a second computer, start with [SSH forwarding](#reach-the-dashboard-over-ssh).

**Upgrading an existing host?** [Save a backup](#back-up-before-an-upgrade) before you start a different daemon, even for a quick check. Opening the database can change its schema.

## Choose the installation

Use Linux, macOS or a Linux environment under WSL. Install tmux 3 or newer and sign in to at least one [provider CLI](../../README.md#prerequisites) as the daemon user. Worktrees and review also need Git.

| Installation  | Requirements                                              | What you can run                                                                                         |
| ------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| npm `0.2.1`   | Bun 1.3.5 or newer, npm with installation scripts enabled | Claude Code and Codex. The package includes the dashboard.                                               |
| This checkout | Bun 1.5.0 or newer, Node 24 for the dashboard build       | Also includes interactive OpenCode, model selection, parallel sessions, history controls and the editor. |

For an empty host using npm, run the following in a private terminal.

```sh
npm i -g codepiper@0.2.1
codepiper daemon --web
```

For the development version, run from the repository root. The last line disables automatic history deletion for this launch.

```sh
bun install --frozen-lockfile
bun run build:web
bun run cli retention
CODEPIPER_RETENTION_HOURS=0 bun run cli daemon --web
```

In a second shell with the same account and settings, run `bun run cli daemon status` and `bun run cli providers`. With npm, replace `bun run cli` with `codepiper`. Avoid mixing the global CLI with a different checkout.

## First sign-in

Visit `http://127.0.0.1:3000` on the host. With `--web` and no configured password, the daemon generates a password. It prints the value only when standard output is a terminal. Sign in, scan the authenticator QR code or type its setup key, then enter the current code. Store the recovery codes privately.

For a service that started without a terminal, run `bun run cli auth reset-password --generate` as the daemon user on the same socket. It **rotates the password** and signs out existing browsers. The new password appears in that terminal. Keep it out of service logs. See [login recovery](troubleshooting.md#sign-in-and-authenticator-codes) if you already have a password.

## Reach the dashboard over SSH

From the second computer, replace `your-server` with the SSH host.

```sh
ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 your-server
```

Keep that connection open and visit `http://127.0.0.1:3000` on the second computer. The browser uses `/ws` on the same port. If local port 3000 is taken, change only the first `3000` and use that number in the browser. For a daemon configured to require secure cookies, use its HTTPS address.

## Back up before an upgrade

1. Finish active work and save files in each checkout. Copy any unsaved review notes and workflow drafts before reloading the dashboard.
2. Check **Settings → Daemon → Session Preservation**. The default stops managed sessions during a normal shutdown. With preservation enabled the daemon detaches, but a service manager can still stop the tmux server. A host reboot ends the processes.
3. Stop the service through its manager. For a manually launched daemon, confirm the PID and socket with `bun run cli daemon status` first. Use Ctrl+C in its terminal or `bun run cli daemon stop`. The stop command uses `~/.codepiper/daemon.pid`, regardless of socket selection. Confirm it stopped before changing versions.
4. As the daemon user, set `CODEPIPER_DB_PATH` to the same **absolute** path the service uses, or leave it unset for the default. Save a snapshot with the SQLite CLI. This example requires an existing database and the matching local secrets file.

```sh
(
  set -eu
  umask 077
  db=${CODEPIPER_DB_PATH:-"$HOME/.codepiper/codepiper.db"}
  case "$db" in /*) ;; *) echo "Use an absolute database path" >&2; exit 1 ;; esac
  test -s "$db"
  test -s "$HOME/.codepiper/secrets.json"
  backup=$(mktemp -d "$HOME/codepiper-backup.XXXXXXXX")
  cd "$backup"
  sqlite3 -init /dev/null "$db" ".backup codepiper.db"
  test -s codepiper.db
  test "$(sqlite3 -init /dev/null codepiper.db 'PRAGMA journal_mode=DELETE')" = delete
  test "$(sqlite3 -init /dev/null -readonly codepiper.db 'PRAGMA quick_check')" = ok
  cp "$HOME/.codepiper/secrets.json" .
  printf 'Verified SQLite snapshot in %s\n' "$backup"
)
```

SQLite's [backup command](https://www.sqlite.org/cli.html) includes committed changes that may still be in the [write-ahead log](https://www.sqlite.org/wal.html). A `-wal` file can survive shutdown. Keep it with its database. Never delete it to resolve a startup error.

The example switches only the **new copy** out of WAL mode. After it prints the success message, the snapshot consists of `codepiper.db` and `secrets.json`. The SQLite shell may leave a temporary `-shm` file beside the snapshot. You do not need that file to restore this copy.

The snapshot and keys together can expose private history. Protect the backup and store a copy away from the host. Separately save service settings, any external secrets, session files under `~/.codepiper/sessions`, provider conversation files and uncommitted worktrees you need. A database snapshot cannot recreate those files.

### First start after upgrading

In the new checkout, install dependencies and build the dashboard. Use the same home and database path for the following steps.

1. Run `bun run cli retention` **before starting**. It reads the database without migrating or deleting records. If you expected history and it reports none, check the account and path.
2. Start with `CODEPIPER_RETENTION_HOURS=0` in the daemon environment. This disables automatic deletion. [Schema initialization](../../packages/daemon/src/db/db.ts) still runs in one transaction and drops three obsolete delivery tables, `event_bus_messages`, `event_bus_pending` and `event_bus_consumers`. They stored duplicate queue data. Session events have their own storage. A later startup error, such as a busy port, can occur after this transaction commits.
3. Verify sign-in, review prior sessions and check a known message. Use `bun run cli keep SESSION_ID` to exclude a session from future automatic cleanup and `bun run cli sessions --kept` to verify. Replace `SESSION_ID` with a real ID.
4. Choose the [retention policy](../api/metrics-and-maintenance.md#keep-history-during-an-upgrade) before restarting without the override. The default startup cutoff is 24 hours for eligible stopped and crashed sessions. Scheduled cleanup is off by default.

### Restore a snapshot

Stop the service and verify that no process is using the database. Save the current database, its matching `-wal` and `-shm` files if present, and the current secrets together in a separate protected directory. Leave that set intact. Copy the verified snapshot into a **new, empty directory** owned by the service user. Point `CODEPIPER_DB_PATH` at that copy and restore the matching secrets to the service user's `~/.codepiper/secrets.json`. Restrict the directory to its owner and both files to mode `0600`.

If rolling back, use the application version that made the backup. An older daemon may interpret a migrated database differently. Check the restored copy before starting it. Keep the original snapshot and the displaced state until you have verified the expected history, settings and login.

## Run the checkout with systemd

This Linux example uses an existing service account `codepiper`, home `/home/codepiper` and a built checkout at `/srv/codepiper`. Adjust the Bun path and `PATH` for your provider CLIs. Give that account access to its projects and a private, writable `~/.codepiper` directory. Run the backup and preview first if this account has existing history.

Save as `/etc/systemd/system/codepiper.service`.

```ini
[Unit]
Description=CodePiper
After=network.target

[Service]
Type=simple
User=codepiper
Group=codepiper
WorkingDirectory=/srv/codepiper
Environment=HOME=/home/codepiper
Environment=PATH=/home/codepiper/.bun/bin:/home/codepiper/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=CODEPIPER_SOCKET=/home/codepiper/.codepiper/daemon.sock
Environment=CODEPIPER_RETENTION_HOURS=0
EnvironmentFile=-/etc/codepiper/daemon.env
UMask=0077
ExecStart=/home/codepiper/.bun/bin/bun --no-env-file --no-install /srv/codepiper/packages/daemon/src/main.ts --web
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

This unit runs the daemon in the foreground. The optional environment file can override the values above. This service skips Bun's automatic `.env` loading. Keep it private. The daemon and any shell used for tmux recovery must see the same home and tmux socket. The [systemd stop policy](https://man7.org/linux/man-pages/man5/systemd.kill.5.html) can end other processes started in the unit. Plan a maintenance window before a restart.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now codepiper.service
sudo systemctl status codepiper.service
```

For CLI checks, open a shell as `codepiper`. Match the service's database path and retention settings. Check for conflicting values in the checkout's `.env` files before running the CLI.

```sh
cd /srv/codepiper
export CODEPIPER_SOCKET="$HOME/.codepiper/daemon.sock"
bun run cli daemon status
bun run cli doctor
curl -fsS http://127.0.0.1:3000/api/health
```

`--port` overrides `CODEPIPER_HTTP_PORT` (default `3000`). The separate loopback WebSocket listener uses `CODEPIPER_WS_PORT` (default `9999`). The dashboard needs only the HTTP port, including its `/ws` route.

## Serve HTTPS through NGINX

Use this example when a single NGINX instance terminates TLS on the same host. Replace the hostname and certificate paths. Set these variables for the daemon, for example in `/etc/codepiper/daemon.env`.

```ini
CODEPIPER_ALLOWED_ORIGINS=codepiper.example.com
CODEPIPER_FORCE_SECURE_COOKIES=1
CODEPIPER_TRUST_PROXY_HEADERS=1
```

The origin list accepts comma-separated hostnames or URLs and compares hostnames only. It covers browser WebSocket upgrades and cross-origin writes to the HTTP API. List only hosts you control. Trust forwarded headers only when the proxy supplies them. This example replaces client-provided IP headers because the daemon reads the first forwarded address.

Place the following in the `http` context. Define `$connection_upgrade` only once. See [NGINX WebSocket forwarding](https://nginx.org/en/docs/http/websocket.html).

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name codepiper.example.com;
    ssl_certificate     /etc/letsencrypt/live/codepiper.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/codepiper.example.com/privkey.pem;
    client_max_body_size 12m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 300s;
    }
}
```

Validate the configuration with `sudo nginx -t` before reloading NGINX. Apply the daemon settings at the next planned restart. Sign in at the HTTPS address, open a terminal and verify the browser receives a `101` upgrade on `/ws`.

## Enable Web Push

Configure the daemon with `CODEPIPER_PUSH_ENABLED=1`, a matching VAPID pair in `CODEPIPER_PUSH_PUBLIC_KEY` and `CODEPIPER_PUSH_PRIVATE_KEY`, and a contact such as `CODEPIPER_PUSH_SUBJECT=mailto:ops@example.com`. Keep the private key on the host. Leave `VITE_PUSH_PUBLIC_KEY` unset when building the dashboard to use the public key returned by the daemon. A build-time override takes precedence and must match the daemon.

After restarting, use **Settings → Daemon → Notifications**. Turn on **Enable notifications** and **System notifications** and allow browser notifications. In **Push delivery health**, choose **Resync**, then **Test push**. Verify receipt on the intended device. See [push diagnostics](troubleshooting.md#push-notifications) if no alert appears.
