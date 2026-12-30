import { expect, test } from "bun:test";
import { lastLines, renderScreen } from "./screen";

test("tail counts actual lines including intentional empty lines", () => {
  expect(lastLines("first\nsecond\n", 1)).toBe("second\n");
  expect(lastLines("a\nb\nc", 2)).toBe("b\nc");
  expect(lastLines("a\nb\nc\n", 2)).toBe("b\nc\n");
  expect(lastLines("a\n\n", 1)).toBe("\n");
  expect(lastLines("\n\n", 1)).toBe("\n");
  expect(lastLines("a\nb", 0)).toBe("");
  expect(lastLines("", 2)).toBe("");
  expect(lastLines("first", 1000000)).toBe("first");
});

test("a shorter screen clears the previous rows, even after a shared Unicode prefix", () => {
  const frame = renderScreen("one\nlarge 🐩\nthree", "one\nsmall 🐈\n", true);
  expect(frame).toContain("\x1b[2Jone\r\nsmall 🐈");
  expect(frame).not.toContain("three");
  expect(renderScreen("old", "", true)).toContain("\x1b[2J");
  expect(renderScreen("same", "same", true)).toBe("");
});

test("piped output emits newly appended text or one complete replacement", () => {
  expect(renderScreen("", "one\n", false)).toBe("one\n");
  expect(renderScreen("one\n", "one\ntwo\n", false)).toBe("two\n");
  expect(renderScreen("prefix XYZ", "prefix 1", false)).toBe("\nprefix 1");
  expect(renderScreen("one\n", "one\n", false)).toBe("");
  expect(renderScreen("one\n", "", false)).toBe("");
});
