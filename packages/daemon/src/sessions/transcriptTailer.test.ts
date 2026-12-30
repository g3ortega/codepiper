import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptTailer } from "./transcriptTailer";

let dir: string;
let path: string;
let lines: string[];
let errors: Error[];
let accepted: number;
let reader: TranscriptTailer;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tailer-"));
  path = join(dir, "transcript.jsonl");
  lines = [];
  errors = [];
  accepted = 0;
  reader = new TranscriptTailer({
    sessionId: "test",
    transcriptPath: path,
    initialOffset: 0,
    onBatch: (batch, offset) => {
      lines.push(...batch);
      accepted = offset;
    },
    onError: (error) => errors.push(error),
  });
});

afterEach(async () => {
  await reader.stop(false);
  rmSync(dir, { recursive: true, force: true });
});

async function waitUntil(condition: () => boolean) {
  const limit = Date.now() + 2500;
  while (!condition() && Date.now() < limit) await Bun.sleep(15);
  expect(condition()).toBe(true);
}

test("waits for a file that does not exist yet", async () => {
  await reader.start();
  expect(errors).toEqual([]);
  writeFileSync(path, "late\n");
  await waitUntil(() => lines.length === 1);
  expect(lines).toEqual(["late"]);
});

test("passes blank, invalid and long lines unchanged and holds back an unfinished one", async () => {
  const complete = ["", "{invalid", "x".repeat(200_000), "你好 مرحبا 🌍"];
  const text = `${complete.join("\n")}\n`;
  writeFileSync(path, `${text}unfin`);
  await reader.start();
  expect(lines).toEqual(complete);
  expect(accepted).toBe(Buffer.byteLength(text));
  appendFileSync(path, "ished\n");
  await waitUntil(() => lines.length === 5);
  expect(lines.at(-1)).toBe("unfinished");
});

test("reads a file that shrinks while running from its start", async () => {
  writeFileSync(path, "old\n".repeat(100));
  await reader.start();
  writeFileSync(path, "new\n");
  await waitUntil(() => lines.length === 101);
  expect(lines.at(-1)).toBe("new");
  expect(accepted).toBe(4);
});

test("reports a file that is deleted or cannot be read", async () => {
  writeFileSync(path, "one\n");
  chmodSync(path, 0);
  await reader.start();
  expect(errors).toHaveLength(1);
  chmodSync(path, 0o600);
  await waitUntil(() => lines.length === 1);
  unlinkSync(path);
  await waitUntil(() => errors.length === 2);
});

test("can stop before it starts and twice, and ignores later writes", async () => {
  await reader.stop();
  writeFileSync(path, "one\n");
  await reader.start();
  await reader.stop();
  await reader.stop();
  appendFileSync(path, "two\n");
  await Bun.sleep(200);
  expect(lines).toEqual(["one"]);
});
