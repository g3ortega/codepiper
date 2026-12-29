# Run CodePiper on a server

[Install CodePiper](../../packages/site/src/content/docs/getting-started/installation.mdx) under the user that owns the projects and is signed in to the provider. The daemon listens only on `127.0.0.1`. To reach the dashboard from another device, choose a [remote access method](../../packages/site/src/content/docs/guides/remote-access/overview.mdx), or an SSH tunnel:

```sh
ssh -N -L 3000:127.0.0.1:3000 your-server
```

If you already have sessions, [back up](#back-up-before-an-upgrade) before you start a new version, even to try it. Opening the database can change its format.

## First sign-in

With `--web` and no password yet, the daemon makes one and prints it, but only in a terminal. Sign in with it, scan the QR code, enter the code from your authenticator and save the recovery codes.

A service has no terminal, so its log does not have the password. Make a new one as the same user, with the same `CODEPIPER_SOCKET`:

```sh
bun run cli auth reset-password --generate
```

This also signs out every browser.

## Run with systemd

This example has a user `codepiper` with a built checkout in `/srv/codepiper`. Change the paths, and add your provider's folder to `PATH`. Save it as `/etc/systemd/system/codepiper.service`.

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
EnvironmentFile=-/etc/codepiper/daemon.env
UMask=0077
ExecStart=/home/codepiper/.bun/bin/bun --no-env-file --no-install /srv/codepiper/packages/daemon/src/main.ts --web
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now codepiper.service
```

Put other [environment variables](../features/daemon-settings.md#environment-variables) in `/etc/codepiper/daemon.env`. The unit does not read `.env` files.

systemd can end the tmux server when it stops the unit, and the sessions with it, even when **Session Preservation** is on.

To check it, open a shell as `codepiper`.

```sh
cd /srv/codepiper
export CODEPIPER_SOCKET="$HOME/.codepiper/daemon.sock"
bun run cli daemon status
bun run cli doctor
curl -fsS http://127.0.0.1:3000/api/health
```

## Back up before an upgrade

1. Finish the work in open sessions. Review notes and unsaved workflow drafts are only in the browser tab, so copy them.
2. Stop the daemon: `systemctl stop`, Ctrl+C in its terminal, or `codepiper daemon stop`. The sessions stop too, unless **Settings → Daemon → Session Preservation** is on.
3. As the daemon's user, make a copy of the database and its keys. If you use `CODEPIPER_DB_PATH`, set it first. This needs the `sqlite3` command.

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

`.backup` also copies changes that are still in the `-wal` file, which a plain copy of the `.db` file can miss. Never delete a `-wal` file to fix an error.

The backup can be read with the keys beside it, so protect it. It does not have the provider's conversation files, `~/.codepiper/sessions` or uncommitted work in your projects.

### First start after upgrading

1. Install the new version. In a checkout, run `bun install --frozen-lockfile` and `bun run build:web`.
2. Run `bun run cli retention`. It shows what the next start would delete, which is [nothing unless you set a limit](../api/metrics-and-maintenance.md#history-cleanup).
3. Start the daemon, sign in and open an old session.

### Restore a snapshot

1. Stop the daemon. Move the current database, its `-wal` and `-shm` files and `secrets.json` to another folder, and keep them.
2. Copy the snapshot to a new folder that only the daemon's user can read. Set `CODEPIPER_DB_PATH` to the copied `codepiper.db`, and copy `secrets.json` back to `~/.codepiper/secrets.json`, with mode `0600`.
3. Start the version that made the backup. An older version may not read a newer database correctly.

Keep the snapshot and the moved files until you have checked your history, settings and sign-in.

## Enable Web Push

Push needs an HTTPS address, and a VAPID key pair in the daemon's environment.

```ini
CODEPIPER_PUSH_ENABLED=1
CODEPIPER_PUSH_PUBLIC_KEY=<public key>
CODEPIPER_PUSH_PRIVATE_KEY=<private key>
CODEPIPER_PUSH_SUBJECT=mailto:you@example.com
```

Restart the daemon. On each device, open **Settings → Daemon → Notifications**, turn on **Enable notifications** and **System notifications**, and allow them in the browser. Under **Push delivery health**, choose **Resync** and then **Test push**. If nothing arrives, see [push notifications](troubleshooting.md#push-notifications).
