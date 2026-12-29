# Open questions

Each of these needs a measurement or a decision before code.

- **How often should the daemon read a screen?** Measure captures and CPU for one watched terminal and for many idle ones. A slower rate must still notice that a process ended.
- **How can CodePiper confirm the ID of a Codex fork?** It needs a signal from the process that was started. Text on the screen and the newest file in a folder are not enough. Until then, people paste the ID.
- **Can the dashboard show which tool requests still wait for an answer?** Claude Code can mix the results of several tools. Record real sequences first. A late status must never answer a question twice.
- **Should review notes and drafts survive a reload?** They would then be stored somewhere, with prompts and code in them. Decide who can read them, and when they are deleted.
- **Can a large transcript slow down other sessions at startup?** If so, read it in parts, with one writer for each session.
- **When would a smaller editor replace Monaco?** It stays for now: both the review and the workflow editor use its side-by-side view, folding and language colours. The first diff downloads about 1.1 MB, and a phone reads the patch without it. Replace it only if a measurement shows that people wait for that download.
- **What would a deeper OpenCode integration use?** It needs stable conversation IDs and tests against its real server.
- **Can several people share a daemon?** Today it assumes one operating system user, and nothing isolates sessions from each other.
