export const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

export function formatStatus(status: string): string {
  switch (status) {
    case "RUNNING":
    case "OPEN":
    case "WORKING":
      return `${colors.green}${status}${colors.reset}`;
    case "STARTING":
      return `${colors.yellow}${status}${colors.reset}`;
    case "STOPPED":
      return `${colors.gray}${status}${colors.reset}`;
    case "CRASHED":
    case "FAILED":
      return `${colors.red}${status}${colors.reset}`;
    case "NEEDS_PERMISSION":
      return `${colors.blue}${status}${colors.reset}`;
    case "NEEDS_INPUT":
    case "READY":
      return `${colors.cyan}${status}${colors.reset}`;
    default:
      return status;
  }
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function formatAge(date: Date, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - date.getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

export function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return `...${str.slice(-(maxLen - 3))}`;
}

export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    rows.reduce((n, row) => Math.max(n, Bun.stringWidth(row[i] ?? "")), Bun.stringWidth(h))
  );

  const line = (cells: string[]) =>
    cells
      .map((cell, i) => {
        const value = cell ?? "";
        return value + " ".repeat(Math.max(0, (widths[i] ?? 0) - Bun.stringWidth(value)));
      })
      .join("  ");
  const rule = "─".repeat(widths.reduce((a, b) => a + b, 0) + (widths.length - 1) * 2);

  return [
    `${colors.bold}${line(headers)}${colors.reset}`,
    `${colors.dim}${rule}${colors.reset}`,
    ...rows.map(line),
  ].join("\n");
}

export function success(msg: string): void {
  console.log(`${colors.green}✓${colors.reset} ${msg}`);
}

export function info(label: string, value: string): void {
  console.log(`  ${colors.dim}${label}:${colors.reset} ${value}`);
}

export function terminalText(text: string) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, (ch) => (ch === "\n" || ch === "\t" ? ch : ""));
}
