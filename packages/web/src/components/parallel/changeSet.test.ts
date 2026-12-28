import { describe, expect, test } from "bun:test";
import type { ParallelCandidate, ParallelChange } from "@codepiper/core/src/parallel";
import { changedFiles, initialSides, letter } from "./changeSet";

function member(
  index: number,
  files: ParallelChange[],
  untracked: string[] = []
): ParallelCandidate {
  const id = `slot-${index}`;
  return {
    id,
    index,
    cwd: `/repo/${id}`,
    branch: id,
    status: "RUNNING",
    provider: "codex",
    files,
    untracked,
  };
}

const changed: ParallelChange = { path: "code [a].ts", status: "M", additions: 3, deletions: 1 };
const moved: ParallelChange = {
  ...changed,
  origPath: changed.path,
  path: "renamed.ts",
  status: "R",
};
const binary: ParallelChange = { ...changed, path: "image.png", binary: true };

describe("parallel review matrix", () => {
  test("keeps original slot letters after a partial launch", () => {
    const slots = [member(1, [changed]), member(3, [changed])];
    expect(slots.map((s) => letter(s.index))).toEqual(["B", "D"]);
    const rows = changedFiles(slots);
    expect(rows).toHaveLength(1);
    expect(initialSides(slots, rows[0])).toEqual({ left: "slot-1", right: "slot-3" });
  });
  test("ranks shared paths first including the source of a rename", () => {
    const slots = [member(0, [moved], ["a.txt"]), member(1, [changed])];
    const [row, ...other] = changedFiles(slots);
    expect(row?.path).toBe(changed.path);
    expect(row?.changes.get("slot-0")).toBe("renamed");
    expect(other.map((f) => f.path)).toEqual(["a.txt", "renamed.ts"]);
    expect(initialSides(slots, other[1])).toEqual({ left: "base", right: "slot-0" });
  });
  test("never defaults to the untracked or binary side of a path", () => {
    const slots = [member(0, [binary], [changed.path]), member(1, [changed], ["notes.md"])];
    const rows = changedFiles(slots);
    expect(rows.filter((f) => f.selectable).map((f) => f.path)).toEqual([changed.path]);
    expect(initialSides(slots, rows[0])).toEqual({ left: "base", right: "slot-1" });
    expect(changedFiles([member(0, []), member(1, [])])).toEqual([]);
  });
});
