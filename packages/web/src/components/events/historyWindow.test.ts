import { describe, expect, test } from "bun:test";
import { mergePage, type Page, WINDOW_SIZE } from "./historyWindow";

type Row = { id: number };

function page(from: number, to: number, options: Partial<Page<Row>> = {}): Page<Row> {
  const entries = Array.from({ length: from - to + 1 }, (_, index) => ({ id: from - index }));
  return { entries, older: null, newer: null, scanned: entries.length, head: from, ...options };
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
    const empty = mergePage(start, page(0, 1, { head: 41, scanned: 8, newer: 38 }), "poll");
    expect(empty.entries).toBe(start.entries);
    expect(empty.newer).toBe(38);
    expect(empty.older).toBe(28);
    const latest = mergePage(empty, page(41, 30), "newer");
    expect(latest.entries).toEqual(page(41, 28).entries);
    expect(latest.newer).toBeNull();
    expect(latest.head).toBe(41);
    const sparse = mergePage(latest, page(0, 1, { older: 12, scanned: 16, head: 47 }), "older");
    expect(sparse.entries).toBe(latest.entries);
    expect(sparse.older).toBe(12);
    expect(sparse.head).toBe(41);
  });
});
