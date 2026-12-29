import { describe, expect, test } from "bun:test";
import {
  buildPrompt,
  comparisonFiles,
  expectedHashes,
  isValidAnchor,
  lineCount,
  modeChange,
  parseBase,
  selectionAnchor,
  workingFiles,
} from "./review";

const head = "a".repeat(40);
const parent = "b".repeat(40);
const rename = {
  path: "src/resumen final.ts",
  origPath: "src/naïve -> saved.ts",
  indexStatus: "R",
  workTreeStatus: "M",
  isUntracked: false,
  isRenamed: true,
};
const repo = { branch: "feature", head, status: [rename] };

describe("review targets", () => {
  test("separates both sides of a partially staged rename, including a later edit", () => {
    const [staged, unstaged] = workingFiles(repo);
    expect(staged).toMatchObject({
      context: "staged",
      path: rename.path,
      origPath: rename.origPath,
      originalRef: head,
      modifiedRef: "INDEX",
    });
    expect(unstaged).toMatchObject({
      context: "unstaged",
      path: rename.path,
      origPath: undefined,
      originalRef: "INDEX",
      modifiedRef: "WORKING_TREE",
    });
    expect(staged.key).not.toEqual(unstaged.key);
    expect(staged.key).not.toEqual(workingFiles({ ...repo, head: parent })[0].key);
    expect(unstaged.key).not.toEqual(workingFiles({ ...repo, branch: "another" })[1].key);
  });

  test("an edit on disk moves the stamp of its own row and keeps the row open", () => {
    const at = (stamp: string) => workingFiles({ ...repo, status: [{ ...rename, stamp }] });
    const [before, after] = [at("1"), at("2")];
    expect(after.map((file) => file.key)).toEqual(before.map((file) => file.key));
    expect(after[0].stamp).toBe(before[0].stamp as string);
    expect(after[1].stamp).not.toBe(before[1].stamp as string);
  });

  test("staging names the text that was read, and says nothing about unread files", () => {
    const read = new Map([
      ["edited", "i1/w1"],
      ["deleted", "i2/-"],
      ["other", "i3/w3"],
    ]);
    expect(expectedHashes(["edited", "deleted", "unread"], read)).toEqual({
      edited: "w1",
      deleted: null,
    });
  });

  test("a version says when the change makes a file executable, or stops that", () => {
    const at = (headHash: string, indexHash: string) => {
      const [staged] = workingFiles({ ...repo, status: [{ ...rename, headHash, indexHash }] });
      return modeChange(staged.hashes ?? "");
    };
    expect(at("h1", "h1+x")).toBe("Now executable.");
    expect(at("h1+x", "i1")).toBe("No longer executable.");
    expect(at("h1+x", "i1+x")).toBeUndefined();
    expect(modeChange("-/w1+x")).toBe("Now executable.");
    expect(modeChange("i1+x/-")).toBeUndefined();
  });

  test("uses missing sides only for actual additions, deletions and untracked files", () => {
    const files = workingFiles({
      ...repo,
      status: [
        { ...rename, path: "new", indexStatus: "A", workTreeStatus: "" },
        { ...rename, path: "removed", indexStatus: "", workTreeStatus: "D" },
        { ...rename, path: "draft", indexStatus: "?", workTreeStatus: "?", isUntracked: true },
      ],
    });
    expect(files.map((f) => [f.path, f.originalRef, f.modifiedRef])).toEqual([
      ["new", undefined, "INDEX"],
      ["removed", "INDEX", undefined],
      ["draft", undefined, "WORKING_TREE"],
    ]);
  });

  test("the branch view pins both commit ids and keeps rename paths literal", () => {
    const stat = {
      path: rename.path,
      origPath: rename.origPath,
      status: "R",
      additions: 1,
      deletions: 0,
    };
    const data = { files: [stat], originalRef: parent, modifiedRef: head };
    const [branch] = comparisonFiles(data, "HEAD", "main");
    expect(branch).toMatchObject({
      context: "branch",
      originalRef: parent,
      modifiedRef: head,
      origPath: stat.origPath,
    });
    expect(branch.key).not.toBe(comparisonFiles(data, head)[0].key);
    expect(branch.key).not.toBe(comparisonFiles(data, "HEAD", "release")[0].key);
    expect(() => comparisonFiles({ files: [stat] }, "HEAD", "main")).toThrow(/merge base/);
  });

  test("an initial commit has no original blob, even for an empty file", () => {
    const [file] = comparisonFiles(
      {
        originalRef: null,
        modifiedRef: head,
        files: [{ path: "blank", additions: 0, deletions: 0, status: "A" }],
      },
      head
    );
    expect(file.originalRef).toBeUndefined();
    expect(file.modifiedRef).toBe(head);
  });

  test("base links accept only complete SHA-1 or SHA-256 ids", () => {
    expect(parseBase(head.toUpperCase())).toBe(head);
    expect(parseBase("b".repeat(64))).toBe("b".repeat(64));
    for (const ref of [
      "",
      null,
      "HEAD",
      "main",
      head.slice(0, -1),
      `${head}^`,
      `${head}\n`,
      "g".repeat(40),
    ]) {
      expect(parseBase(ref)).toBeNull();
    }
  });
});

describe("review notes", () => {
  test("anchors count actual lines and reject reversed, fractional and phantom lines", () => {
    expect(["", "\n", "a\nb", "a\r\nb\r\n", "a\n\n", "a\n\n "].map(lineCount)).toEqual([
      0, 1, 2, 2, 2, 3,
    ]);
    const lines = { old: 0, new: 2 };
    expect(isValidAnchor({ side: "file" }, lines)).toBe(true);
    expect(isValidAnchor({ side: "old", start: 1, end: 1 }, lines)).toBe(false);
    expect(isValidAnchor({ side: "new", start: 1, end: 2 }, lines)).toBe(true);
    for (const [start, end] of [
      [0, 1],
      [1.5, 2],
      [1, 2.1],
      [2, 1],
      [1, 3],
      [NaN, 1],
    ]) {
      expect(isValidAnchor({ side: "new", start, end }, lines)).toBe(false);
    }
  });

  test("the prompt quotes paths, includes side, version and feedback, and omits metadata", () => {
    const path = 'src/a"b\n2. another\u202efile';
    const [file] = workingFiles({ ...repo, status: [{ ...rename, path }] });
    const prompt = buildPrompt([
      {
        id: 91,
        file,
        anchor: { side: "old", start: 1, end: 3 },
        lines: { old: 4, new: 1 },
        version: "internal-version",
        text: "Preserve whitespace.\nCheck CRLF.",
      },
    ]);
    expect(prompt).toContain('"src/naïve -> saved.ts" → "src/a\\"b\\n2. another\\u202efile"');
    expect(prompt).toContain("Old lines 1–3");
    expect(prompt).toContain('Staged on "feature" · aaaaaaaaaa → Index');
    expect(prompt).toContain("Preserve whitespace.\n   Check CRLF.");
    expect(prompt).not.toContain("internal-version");
    expect(buildPrompt([])).toBe("");
  });
});

describe("plain review selections", () => {
  test("maps textarea UTF-16 offsets to real lines and excludes the next line at column one", () => {
    const text = "🟢\nmañana\nlast\n";
    expect(selectionAnchor("old", text, 0, 3)).toEqual({ side: "old", start: 1, end: 1 });
    expect(selectionAnchor("new", text, 3, 10)).toEqual({ side: "new", start: 2, end: 2 });
    expect(selectionAnchor("new", text, 2, 11)).toEqual({ side: "new", start: 1, end: 3 });
    expect(selectionAnchor("new", text, 10, 10)).toEqual({ side: "new", start: 3, end: 3 });
    expect(selectionAnchor("old", text, text.length, text.length)).toEqual({
      side: "old",
      start: 3,
      end: 3,
    });
    expect(selectionAnchor("old", "", 0, 0)).toEqual({ side: "file" });
  });
});
