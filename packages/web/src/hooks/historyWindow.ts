import type { HistoryEntry, HistoryPage } from "@codepiper/core/src/history";

export type Page<T = HistoryEntry> = Omit<HistoryPage, "entries"> & { entries: T[] };
export type Direction = "first" | "older" | "newer" | "poll";
export type Cursor = { before?: number; after?: number };
export interface Step {
  direction: Direction;
  cursor: Cursor;
  readingOn?: boolean;
}
export type Read<T> = (cursor: Cursor, signal: AbortSignal) => Promise<Page<T>>;

export const WINDOW_SIZE = 100;

/** Someone at the end wants the newest page, even when more arrived than one poll can hold. */
export async function readPage<T>(
  read: Read<T>,
  { direction, cursor }: Step,
  signal: AbortSignal
): Promise<{ page: Page<T>; direction: Direction }> {
  const page = await read(cursor, signal);
  if (direction !== "poll" || page.newer === null) return { page, direction };
  return { page: await read({}, signal), direction: "first" };
}

/** A page can be empty and still have more behind it, so read on in the same direction. */
export function nextStep(
  { older, newer }: Page<unknown>,
  direction: Direction,
  empty: boolean
): Step | null {
  if (!empty) return null;
  if (direction !== "newer" && older !== null)
    return { direction: "older", cursor: { before: older }, readingOn: true };
  if (direction === "newer" && newer !== null)
    return { direction, cursor: { after: newer }, readingOn: true };
  return null;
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
    scanned: current.scanned + (older ? next.scanned : 0),
    head: older ? current.head : next.head,
    older: older ? next.older : dropped ? entries[entries.length - 1].id : current.older,
    newer: !older ? next.newer : dropped ? entries[0].id : current.newer,
  };
}
