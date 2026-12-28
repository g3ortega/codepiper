export function lastLines(value: string, count: number) {
  if (!count) return "";
  let start = value.length - (value.endsWith("\n") ? 2 : 1);
  for (let i = 0; i < count; i++) {
    if (start < 0) return value;
    const line = value.lastIndexOf("\n", start);
    if (line < 0) return value;
    start = line - 1;
  }
  return value.slice(start + 2);
}

export function renderScreen(previous: string, current: string, interactive: boolean) {
  if (previous === current) return "";
  if (interactive) {
    // tmux captures a viewport. Replacing an emoji or clearing a row can shorten the frame.
    const text = current.replace(/\r?\n$/, "").replace(/\r?\n/g, "\r\n");
    return `\x1b[0m\x1b[H\x1b[2J${text}\x1b[0m`;
  }
  if (current.startsWith(previous)) return current.slice(previous.length);
  if (!current) return "";
  return previous.endsWith("\n") ? current : `\n${current}`;
}

export function terminalScreen() {
  const interactive = !!process.stdout.isTTY;
  if (interactive) process.stdout.write("\x1b[?1049h\x1b[?25l");
  let previous = "";
  return {
    update(current: string) {
      const delta = renderScreen(previous, current, interactive);
      if (delta) process.stdout.write(delta);
      previous = current;
    },
    close() {
      if (interactive) process.stdout.write("\x1b[0m\x1b[?25h\x1b[?1049l");
    },
  };
}
