export type TerminalKeyboardDispatch =
  { kind: "key"; key: string } | { kind: "text"; text: string };

const SPECIAL_KEY_MAP: Record<string, string> = {
  Enter: "enter",
  Escape: "escape",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
};

function normalizeModifierToken(raw: string): string | null {
  if (raw === " ") {
    return "space";
  }
  const token = raw.toLowerCase();
  return /^[a-z0-9[\]\\/\-=`;',.^_?]$/.test(token) ? token : null;
}

export function resolveKeyboardInput(
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing" | "getModifierState"
  >
): TerminalKeyboardDispatch | null {
  if (event.isComposing || event.key === "Dead") {
    return null;
  }

  const special = SPECIAL_KEY_MAP[event.key];
  if (special) {
    // Preserve Shift+Tab explicitly for reverse focus/navigation semantics.
    if (special === "tab" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      return { kind: "key", key: "shift+tab" };
    }
    return { kind: "key", key: special };
  }

  if (/^F([1-9]|1[0-2])$/.test(event.key)) {
    return { kind: "key", key: event.key.toLowerCase() };
  }

  if (event.metaKey || event.key.length !== 1) {
    return null;
  }

  // Ctrl and Alt together type a character only as AltGraph.
  if (event.ctrlKey === event.altKey) {
    return !event.ctrlKey || event.getModifierState?.("AltGraph")
      ? { kind: "text", text: event.key }
      : null;
  }

  const token = normalizeModifierToken(event.key);
  return token ? { kind: "key", key: `${event.ctrlKey ? "ctrl" : "alt"}+${token}` } : null;
}

export function isTextEditingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }

  if (target.classList.contains("xterm-helper-textarea")) {
    return false;
  }

  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.isContentEditable ||
    // Window capture runs before dialog and navigation handlers can consume keys or paste.
    target.closest(
      "[contenteditable='true'], [data-message-composer], dialog[open], [role='dialog'], [role='alertdialog'], [role='menu'], nav, header"
    ) !== null
  );
}
