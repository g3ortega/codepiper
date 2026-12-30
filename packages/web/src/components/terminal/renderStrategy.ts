export interface TerminalRenderState {
  content: string;
  rows: number;
  cols: number;
  renderedLines: string[];
}

export type TerminalRenderPlan =
  | { kind: "noop"; nextState: TerminalRenderState }
  | { kind: "full" | "incremental"; buffer: string; nextState: TerminalRenderState };

const FULL_FRAME_PREFIX = "\x1b[0m\x1b[H\x1b[2J";
const MAX_INCREMENTAL_LINE_PATCHES = 8;
const ESC = String.fromCharCode(27);
const CSI_COMMAND_PATTERN = new RegExp(`${ESC}\\[[0-9;?]*([A-Za-z])`, "g");

export function normalizeContentLines(content: string): string[] {
  const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
  return trimmed.split("\n");
}

function composeRenderedLines(lines: string[], rows: number): string[] {
  const pad = Math.max(0, rows - lines.length);
  if (pad === 0) {
    return lines;
  }
  return [...new Array<string>(pad).fill(""), ...lines];
}

function hasUnsafeControlSequence(line: string): boolean {
  if (!line.includes(ESC)) {
    return false;
  }

  if (line.includes(`${ESC}]`)) {
    // OSC / window-title / clipboard-like sequences are not line-local safe.
    return true;
  }

  const csiMatches = line.matchAll(CSI_COMMAND_PATTERN);
  for (const match of csiMatches) {
    const command = match[1];
    if (command && command !== "m") {
      return true;
    }
  }

  return false;
}

function tryBuildIncrementalBuffer(
  previousLines: string[],
  nextLines: string[],
  rows: number
): string | null {
  if (previousLines.length !== rows || nextLines.length !== rows) {
    return null;
  }

  const changedIndices: number[] = [];
  for (let i = 0; i < rows; i += 1) {
    if ((previousLines[i] ?? "") !== (nextLines[i] ?? "")) {
      changedIndices.push(i);
    }
  }

  if (changedIndices.length === 0) {
    return "";
  }

  if (changedIndices.length > MAX_INCREMENTAL_LINE_PATCHES) {
    return null;
  }

  let buffer = "\x1b[0m";
  for (const rowIndex of changedIndices) {
    const line = nextLines[rowIndex] ?? "";
    if (hasUnsafeControlSequence(line)) {
      return null;
    }

    const row = rowIndex + 1;
    buffer += `\x1b[${row};1H\x1b[0m\x1b[2K${line}`;
  }

  return buffer;
}

export function buildTerminalRenderPlan(
  previousState: TerminalRenderState | null,
  nextInput: { content: string; rows: number; cols: number }
): TerminalRenderPlan {
  const lines = normalizeContentLines(nextInput.content);
  const renderedLines = composeRenderedLines(lines, nextInput.rows);
  const nextState: TerminalRenderState = { ...nextInput, renderedLines };

  if (
    previousState &&
    previousState.rows === nextState.rows &&
    previousState.cols === nextState.cols
  ) {
    if (previousState.content === nextState.content) {
      return { kind: "noop", nextState };
    }

    const incremental = tryBuildIncrementalBuffer(
      previousState.renderedLines,
      nextState.renderedLines,
      nextInput.rows
    );
    if (incremental !== null) {
      if (incremental.length === 0) {
        return { kind: "noop", nextState };
      }
      return { kind: "incremental", buffer: incremental, nextState };
    }
  }

  return {
    kind: "full",
    buffer: `${FULL_FRAME_PREFIX}${nextState.renderedLines.join("\r\n")}`,
    nextState,
  };
}
