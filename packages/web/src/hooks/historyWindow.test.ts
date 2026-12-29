import { describe, expect, test } from "bun:test";
import {
  type Direction,
  keepsPolling,
  mergePage,
  nextStep,
  type Page,
  readPage,
  WINDOW_SIZE,
} from "./historyWindow";

type Row = { id: number };

function page(from: number, to: number, options: Partial<Page<Row>> = {}): Page<Row> {
  const entries = Array.from({ length: from - to + 1 }, (_, index) => ({ id: from - index }));
  return { entries, scanned: entries.length, older: null, newer: null, head: from, ...options };
}

describe("history window", () => {
  test("keeps both edges reachable when switching direction", () => {
    const latest = page(160, 61, { older: 61 });
    const past = mergePage(latest, page(60, 11, { older: 11, head: 170 }), "older");
    expect(past.entries.length).toBe(WINDOW_SIZE);
    expect(past.entries).toEqual(page(110, 11).entries);
    expect(past.older).toBe(11);
    expect(past.newer).toBe(110);
    expect(past.head).toBe(160);
    const back = mergePage(past, page(160, 111, { newer: 160, head: 170 }), "newer");
    expect(back.entries).toEqual(latest.entries);
    expect(back.older).toBe(61);
    expect(back.newer).toBe(160);
    const now = mergePage(back, page(170, 161), "newer");
    expect(now.entries).toEqual(page(170, 71).entries);
    expect(now.older).toBe(71);
    expect(now.newer).toBeNull();
  });

  test("retains the poll cursor across empty scans and overlapping results", () => {
    const start = page(30, 28, { older: 28 });
    const empty = mergePage(start, page(0, 1, { head: 41, newer: 38 }), "poll");
    expect(empty.entries).toBe(start.entries);
    expect(empty.newer).toBe(38);
    expect(empty.older).toBe(28);
    const latest = mergePage(empty, page(41, 30), "newer");
    expect(latest.entries).toEqual(page(41, 28).entries);
    expect(latest.newer).toBeNull();
    expect(latest.head).toBe(41);
    const sparse = mergePage(latest, page(0, 1, { older: 12, head: 47 }), "older");
    expect(sparse.entries).toBe(latest.entries);
    expect(sparse.older).toBe(12);
    expect(sparse.head).toBe(41);
  });

  test("a poll that cannot hold a burst shows the newest page, and polling goes on", async () => {
    const start = page(30, 1);
    const read = async ({ after }: { after?: number }) =>
      after === undefined
        ? page(200, 151, { older: 151 })
        : page(after + 50, after + 1, { newer: after + 50, head: 200 });
    const signal = new AbortController().signal;
    const burst = await readPage(read, { direction: "poll", cursor: { after: 30 } }, signal);
    const live = mergePage(start, burst.page, burst.direction);
    expect(live.entries).toEqual(page(200, 151).entries);
    expect(live).toMatchObject({ head: 200, older: 151, newer: null });
    expect(keepsPolling(live, "poll")).toBe(true);
    expect(keepsPolling(live, "older")).toBe(false);

    const asked = await readPage(read, { direction: "newer", cursor: { after: 30 } }, signal);
    expect(asked.direction).toBe("newer");
    expect(keepsPolling(asked.page, null)).toBe(false);
  });

  test("reads on past empty pages in the same direction, and stops at a result or the end", () => {
    const next = (direction: Direction, options: Partial<Page<Row>>, empty = true) =>
      nextStep(page(0, 1, options), direction, empty);
    for (const direction of ["first", "older"] as const)
      expect(next(direction, { older: 80 })).toMatchObject({
        direction: "older",
        cursor: { before: 80 },
      });
    expect(next("newer", { newer: 90 })?.cursor).toEqual({ after: 90 });
    expect(next("older", { older: 80 }, false)).toBeNull();
    expect(next("older", { newer: 90 })).toBeNull();
    const searched = mergePage(
      page(0, 1, { older: 80, scanned: 1000 }),
      page(0, 1, { scanned: 400 }),
      "older"
    );
    expect(searched.scanned).toBe(1400);
  });
});
