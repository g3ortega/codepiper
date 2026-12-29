import type { HistoryEntry, HistoryPage } from "@codepiper/core/src/history";

export type Page<T = HistoryEntry> = Omit<HistoryPage, "entries" | "scanned"> & { entries: T[] };
export type Direction = "first" | "older" | "newer" | "poll";
export type Cursor = { before?: number; after?: number };
export type Read<T> = (cursor: Cursor, signal: AbortSignal) => Promise<Page<T>>;

export const WINDOW_SIZE = 100;

/** Someone at the end wants the newest page, even when more arrived than one poll can hold. */
export async function readPage<T>(
  read: Read<T>,
  direction: Direction,
  cursor: Cursor,
  signal: AbortSignal
): Promise<{ page: Page<T>; direction: Direction }> {
  const page = await read(cursor, signal);
  if (direction !== "poll" || page.newer === null) return { page, direction };
  return { page: await read({}, signal), direction: "first" };
}

/** Only a failed poll repeats itself. The other reads have a Retry button. */
export function keepsPolling(page: Page<unknown>, failed: Direction | null) {
  return page.newer === null && (failed === null || failed === "poll");
}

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
  };
}
