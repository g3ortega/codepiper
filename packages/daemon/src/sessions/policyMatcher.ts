import micromatch from "micromatch";

/**
 * Match a value against a pattern or array of patterns
 *
 * Supports:
 * - Exact matching: "Read" matches "Read"
 * - Glob patterns: "Read*" matches "ReadFile"
 * - Wildcards: "*Read*" matches "FileRead"
 * - Negation: ["*", "!*.env"] matches anything except *.env. An exclusion alone matches nothing.
 * - Arrays: ["Read", "Write"] matches either
 */
export function matchPattern(value: string, pattern: string | string[]): boolean {
  const excluded: string[] = [];
  const wanted: string[] = [];
  for (const item of [pattern].flat()) {
    if (item === "" && value === "") return true;
    if (item.startsWith("!")) excluded.push(item.slice(1));
    else wanted.push(item);
  }
  // "bash" treats a pattern as a shell glob, not as a file path.
  const fits = (list: string[]) => micromatch.isMatch(value, list.filter(Boolean), { bash: true });
  return !fits(excluded) && fits(wanted);
}

/** Text for pattern matching. */
export function valueToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
