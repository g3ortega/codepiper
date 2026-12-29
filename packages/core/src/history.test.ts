import { expect, test } from "bun:test";
import { historyNeedle, messageText, readMessage } from "./history";

const find = (query: string, text: string, json = true) =>
  historyNeedle(query, json).exec(text.normalize("NFD"))?.[0];

test("a search in JSON finds the text with or without the backslashes that JSON adds", () => {
  const nested = (text: string) => JSON.stringify(JSON.stringify(text));
  for (const [query, text] of [
    ["C:\\new dir", "in C:\\new dir"],
    ["\\\\server\\tools", "\\\\server\\tools"],
    ['say "hi" to', 'say "hi"\nto'],
    ["run \\ --rm", "run \\\n  --rm"],
    ["n foo", "C:\\n\n\nfoo"],
    ["foo \\ñandu", "foo \\ñandú"],
    ["a \\n b", "a \\n b"],
  ] as const)
    for (const json of [JSON.stringify(text), nested(text)])
      expect([query, !!find(query, json)]).toEqual([query, true]);
  expect(find("foo bar", JSON.stringify("foo\\bar"))).toBeUndefined();
  expect(find("\\ foo", JSON.stringify("a foo"))).toBeUndefined();
  expect(find("\\\\", "one \\ here", false)).toBeUndefined();
  expect(find("a\\\\b", "a\\\\b", false)).toBe("a\\\\b");
});

test("a long run of backslashes, spaces, quotes or accents does not stall a search", () => {
  const start = performance.now();
  for (const [query, text, json] of [
    ["\\\\\\\\x", "\\".repeat(130), true],
    ['\\"', "\\".repeat(2000), true],
    ["a \\n \\n \\n b", `a${"\\n".repeat(1000)}`, true],
    ["a \\ \\ \\ b", `a${"\\\\n".repeat(1000)}`, true],
    ["n x", "\\n".repeat(30_000), true],
    [" b", " ".repeat(60_000), false],
    ["\u0301\u0301\u0301", `${"\u0301".repeat(2000)}\u0302\u3099`, false],
  ] as const)
    historyNeedle(query, json).test(text);
  expect(performance.now() - start).toBeLessThan(2000);
});

test("only what Claude Code itself added is left out of a message, never a quote of its tags", () => {
  const read = (type: string, content: unknown) => {
    const message = readMessage(type, { message: { content } });
    return message && messageText(message);
  };
  const result = (content: string) => read("user", [{ type: "tool_result", content }]);
  const block = "<system-reminder>\nBe <b>brief</b>.\n</system-reminder>";
  for (const text of [
    `The rows look like this:\n${block}`,
    "It wraps <persisted-output>long</persisted-output> text.",
  ])
    expect(read("assistant", text)).toBe(text);
  const quote = "What is <system-reminder>this</system-reminder> for?";
  expect(read("user", quote)).toBe(quote);
  expect(read("user", `${block}\nFix it\n${block}\n${block}`)).toBe("Fix it");
  expect(result(`1: ${quote}\n\n${block}`)).toBe(`1: ${quote}`);
  const unwrap = "text.replace('<persisted-output>', '').replace('</persisted-output>', '')";
  expect(result(unwrap)).toBe(unwrap);
  expect(result("<persisted-output>\nPreview\n</persisted-output>\nThe folder was reset")).toBe(
    "Preview\nThe folder was reset"
  );
  const question = "<bash-stdout>ok</bash-stdout> What does this row mean?";
  expect(read("user", question)).toBe(question);
});
