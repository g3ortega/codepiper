import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ApiError, api } from "@/lib/api";
import { workingFiles } from "./review";
import { checkVersions, readDiff } from "./reviewData";

const status = (workTreeHash?: string) => ({
  branch: "feature",
  head: "a".repeat(40),
  status: [
    {
      path: "src/a.ts",
      indexStatus: "M",
      workTreeStatus: "M",
      isUntracked: false,
      isRenamed: false,
      headHash: "h1",
      indexHash: "i1",
      stamp: "10",
      workTreeHash,
    },
  ],
});
const [staged, unstaged] = workingFiles(status());
const files = {
  [String(staged.originalRef)]: { content: "a\n", hash: "h1" },
  INDEX: { content: "a\nb\n", hash: "i1" },
  WORKING_TREE: { content: "a\nb\nc\n", hash: "w1" },
};
const spies: { mockRestore: () => void }[] = [];
function reply<K extends "getGitFile" | "getGitVersions">(name: K, value: (typeof api)[K]) {
  const spy = spyOn(api, name).mockImplementation(value as never);
  spies.push(spy);
  return spy;
}

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe("versions of a review", () => {
  test("one request checks every file, in the same terms as a diff that was read", async () => {
    reply("getGitFile", async (_, ref) => files[ref]);
    const versions = reply("getGitVersions", async () => status("w1"));
    const read = await Promise.all([staged, unstaged].map((file) => readDiff("one", file)));
    const checked = await checkVersions("one", [staged, unstaged, { ...unstaged, key: "gone" }]);
    expect(versions.mock.calls).toEqual([["one", ["src/a.ts"]]]);
    expect([...checked]).toEqual([
      [staged.key, read[0].version],
      [unstaged.key, read[1].version],
      ["gone", null],
    ]);
    versions.mockImplementation(async () => status("w2"));
    const edited = await checkVersions("one", [staged, unstaged]);
    expect(edited.get(staged.key)).toBe(read[0].version);
    expect(edited.get(unstaged.key)).not.toBe(read[1].version);
  });

  test("a file that is too large keeps the server's reason, a version and its patch", async () => {
    reply("getGitVersions", async () => status("w1"));
    const read = reply("getGitFile", async () => {
      throw new ApiError("This file is larger than the limit of 2 MiB.", 413);
    });
    expect(await readDiff("one", unstaged)).toMatchObject({
      kind: "none",
      message: "This file is larger than the limit of 2 MiB.",
      patch: true,
      version: "i1/w1",
    });
    expect(await readDiff("one", { ...unstaged, originalRef: undefined })).toMatchObject({
      patch: false,
    });
    read.mockImplementation(async () => {
      throw new ApiError("Network error", 0);
    });
    await expect(readDiff("one", unstaged)).rejects.toThrow("Network error");
  });
});
