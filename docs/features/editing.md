# Editing in the dashboard

## Edit a workflow

In **Workflows**, choose **New workflow** or **Edit as copy**. A copy needs its own ID. The original and its run history stay intact.

Try this definition with the ID `check-draft`.

```yaml
name: Check draft
steps:
  - name: ready
    type: log
    message: Ready to review
```

Choose **Preview steps** to check the order, branches and providers before you save. The preview runs in your browser. It flags syntax errors, missing step names, duplicate top-level names and unknown step types. It omits prompts and log messages. The daemon validates the [workflow definition](../../packages/daemon/src/workflows/WORKFLOW_DSL.md) when you save. Running it is a separate action.

### Keep a draft

After an edit, **Pause** or Escape closes the editor. You can visit other pages and return to **Workflows → Resume draft**. Each signed-in tab can hold one draft. Save or discard it before starting another. Reloading, closing the tab or signing out clears it.

**Convert to JSON** keeps your YAML in the draft. Convert back immediately to recover the exact text, including comments. If you changed the JSON, choose **Restore original YAML** to drop those edits or **Convert to YAML** to keep them and replace the old source. Saving stores the parsed definition, so copy any comments you need before saving. Keep credentials out of definitions.

If the workflow list fails to load, you can still resume, edit and preview a draft. Pause it and choose **Try again** on the Workflows page to reconnect before saving.

Choose **Plain text** to edit without Monaco. Touch devices start in plain text. If the editor bundle fails to load, the text stays editable.

## Navigate a Git diff

Open **Git** in a session and select a text file. The left and right arrows switch files. **Previous change** and **Next change** move within the current file. Use **Show spaces and tabs** to inspect indentation. **Split** puts both versions side by side. **Unified** stacks changes in one pane.

Select lines and press Ctrl+Enter or ⌘+Enter to [leave a review note](review.md). If the diff editor fails to load, switch between **Old file** and **New file**, select text and choose **Note selection**. Only versions with text are available. The review is read-only.

## Compose a message on a phone

Return adds a line. Use **Send** or Ctrl+Enter (⌘+Enter on Mac). If you turn on **Enter sends**, Shift+Enter still adds a line. Press Escape to clear the text, then **Undo clear** or ↑ to restore it.

[Attach or paste images](../../packages/site/src/content/docs/guides/multi-device.mdx#compose-on-a-phone) while writing. Keep the composer open until the message goes through. **Retry** reuses completed uploads. **Send again** means the prompt may already contain your text. Check the terminal and choose **Clear draft** if the message arrived.
