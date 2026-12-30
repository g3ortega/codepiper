import { useEffect, useEffectEvent } from "react";

/** Leave keystrokes to the focused editor, terminal or open dialog. */
export function useDialogShortcut(
  key: "k" | "f",
  open: boolean,
  show: (trigger: HTMLElement | null) => void
) {
  const launch = useEffectEvent(show);
  useEffect(() => {
    if (open) return;
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== key
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, .xterm, .monaco-editor"))
      )
        return;
      if (
        document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu'], dialog[open]")
      )
        return;
      event.preventDefault();
      launch(target instanceof HTMLElement && target !== document.body ? target : null);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [key, open]);
}
