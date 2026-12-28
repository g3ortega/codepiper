#!/bin/sh
# Retained for existing invocations. A name prefix cannot establish ownership or liveness.
set -eu
echo 'CodePiper panes on this tmux server. No sessions will be stopped.' >&2
panes=$(tmux list-panes -a -F '#{session_name} #{pane_id} #{pane_dead}') || exit 1
printf '%s\n' "$panes" | awk '
  $1 ~ /^codepiper-/ { print $1, $2, ($3 == "1" ? "exited" : "live") }
'
echo 'Check codepiper sessions on the matching daemon before stopping a specific session.' >&2
