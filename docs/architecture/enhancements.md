# Open engineering questions

## How much tmux polling is useful?

A browser may subscribe to one pane while many others sit idle. Measure capture calls and CPU for one visible pane and for a grid, with and without background activity. Include the time to get a fresh screen after switching tabs. Any lower polling rate must still detect a completed process and keep the local screen current.

## Can a provider prove a fork’s identity?

An original conversation ID can reopen the wrong session after a fork. Require a provider signal tied to the launched process. Test simultaneous forks in the same directory, stale transcript files and an operator opening a different conversation. Keep [manual resume](../features/session-launch.md#recover-or-resume) available until the signals are reliable.

## Can the dashboard identify every unanswered tool request?

A Claude transcript can interleave results from several tools. Record the actual event sequence in an isolated fixture before treating a generic tool result as proof that the visible prompt is gone. Include interrupted turns, stale events and multiple outstanding tools. A delayed status must never submit a second answer.

## What belongs in a durable draft?

The current [editor](../features/editing.md) keeps reviews and workflow drafts in the signed-in tab. Saving them across devices would put source excerpts and prompts in another store. Decide who can read them, how they expire and what to do when the file changes before introducing that store.
