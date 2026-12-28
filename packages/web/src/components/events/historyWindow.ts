import type { HistoryEntry, HistoryPage } from "@codepiper/core/src/history";

export type Page<T = HistoryEntry> = Omit<HistoryPage, "entries"> & { entries: T[] };
export type Direction = "first" | "older" | "newer" | "poll";
export type Cursor = { before?: number; after?: number };

export const WINDOW_SIZE = 100;

export function mergePage<T extends { id: number }>(
  current: Page<T> | undefined,
  next: Page<T>,
  direction: Direction
): Page<T> {
  if (!current || direction === "first") return next;
  const older = direction === "older";
  const known = new Set(current.entries.map((item) => item.id));
  const unseen = next.entries.filter((item) => !known.has(item.id));
  const items = !unseen.length
    ? current.entries
    : older
      ? [...current.entries, ...unseen]
      : [...unseen, ...current.entries];
  const dropped = items.length > WINDOW_SIZE;
  const entries = !dropped
    ? items
    : older
      ? items.slice(-WINDOW_SIZE)
      : items.slice(0, WINDOW_SIZE);
  // When the opposite edge falls out of memory, it must still be reachable.
  return {
    entries,
    head: older ? current.head : next.head,
    older: older ? next.older : dropped ? entries[entries.length - 1].id : current.older,
    newer: !older ? next.newer : dropped ? entries[0].id : current.newer,
    scanned: current.scanned + next.scanned,
  };
}
