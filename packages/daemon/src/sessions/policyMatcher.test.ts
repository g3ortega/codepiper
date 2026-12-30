import { describe, expect, test } from "bun:test";
import { matchPattern, valueToString } from "./policyMatcher";

describe("matchPattern", () => {
  test.each<[string, string | string[], boolean]>([
    // Exact text, also upper and lower case
    ["Read", "Read", true],
    ["Write", "Write", true],
    ["Read", "Write", false],
    ["abc", "xyz", false],
    ["Read", "read", false],
    ["READ", "Read", false],
    // Wildcards
    ["Read", "R*", true],
    ["ReadFile", "Read*", true],
    ["FileRead", "*Read", true],
    ["FileReadWrite", "*Read*", true],
    ["Read", "R?ad", true],
    ["Read", "R??d", true],
    ["Read", "R[aeiou]ad", true],
    ["Road", "R[aeiou]ad", true],
    ["Ryad", "R[aeiou]ad", false],
    ["Read", "{Read,Write}", true],
    ["Write", "{Read,Write}", true],
    ["Edit", "{Read,Write}", false],
    // Commands
    ["rm -rf /tmp", "rm *", true],
    ["rm -rf /tmp", "*rm*", true],
    ["git reset --hard HEAD", "*git reset*", true],
    ["ls -la", "rm *", false],
    // Paths. As in a shell pattern, "*" also matches a slash.
    ["/path/to/.env", "**/.env", true],
    ["/workspace/project/.env.local", "**/.env.*", true],
    ["/secrets.json", "**/secrets.*", true],
    ["/a/b/c/file.txt", "**/*.txt", true],
    ["/file.txt", "**/*.txt", true],
    ["/workspace/file.txt", "/workspace/*", true],
    ["/workspace/sub/file.txt", "/workspace/*", true],
    ["/workspace/sub/file.txt", "/workspace/**", true],
    ["/workspace/sub/file.txt", "/workspace/**/*", true],
    // One pattern of a list is enough
    ["Read", ["Read", "Write", "Edit"], true],
    ["Write", ["Read", "Write", "Edit"], true],
    ["Bash", ["Read", "Write", "Edit"], false],
    ["ReadFile", ["Read*", "Write*"], true],
    ["WriteFile", ["Read*", "Write*"], true],
    ["EditFile", ["Read*", "Write*"], false],
    // An exclusion wins over a pattern that matches
    ["file.txt", ["*.txt", "!secrets.txt"], true],
    ["secrets.txt", ["*.txt", "!secrets.txt"], false],
    ["file.txt", ["*.txt", "!file.txt", "!*.env"], false],
    ["/workspace/file.txt", ["**", "!(/tmp/**)"], true],
    ["/tmp/file.txt", ["**", "!(/tmp/**)"], false],
    // Exclusions alone match nothing
    ["secrets.txt", "!secrets.txt", false],
    ["normal.txt", "!secrets.txt", false],
    ["file.txt", ["!*.env"], false],
    [".env", ["!*.env"], false],
    ["file.txt", ["!*.env", "!*.secret"], false],
    [".env", ["!*.env", "!*.secret"], false],
    ["pass.secret", ["!*.env", "!*.secret"], false],
    ["something", ["!"], false],
    // Empty text and patterns
    ["", "", true],
    ["", "something", false],
    ["something", "", false],
    ["anything", [], false],
    ["Read", ["", "Read", ""], true],
    ["Write", ["", "", ""], false],
    // Special characters
    ["file.txt", "file.txt", true],
    ["file[1].txt", "file[1].txt", true],
    ["file(1).txt", "file(1).txt", true],
    ["fichier.txt", "fichier.txt", true],
    ["文件.txt", "文件.txt", true],
  ])("%j with the pattern %j gives %j", (value, pattern, expected) => {
    expect(matchPattern(value, pattern)).toBe(expected);
  });

  test("matches a very long text", () => {
    expect(matchPattern("a".repeat(10000), "a*")).toBe(true);
  });
});

describe("valueToString", () => {
  test.each<[unknown, string]>([
    ["hello", "hello"],
    ["", ""],
    [123, "123"],
    [0, "0"],
    [-456, "-456"],
    [3.14, "3.14"],
    [true, "true"],
    [false, "false"],
    [null, ""],
    [undefined, ""],
    [{ key: "value" }, '{"key":"value"}'],
    [[1, 2, 3], "[1,2,3]"],
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
  ])("%p becomes %j", (value, expected) => {
    expect(valueToString(value)).toBe(expected);
  });
});
