/** Saved values never reach the browser, so an empty one means "unchanged", not "clear it". */
export function envSetChanges(saved: string[], rows: { key: string; value: string }[]) {
  const set: Record<string, string> = {};
  const missing: string[] = [];
  const names = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    names.add(key);
    if (row.value) set[key] = row.value;
    else if (!saved.includes(key)) missing.push(key);
  }
  return { set, unset: saved.filter((key) => !names.has(key)), missing };
}
