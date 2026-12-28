import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaudeCodeSettings, generateOverlaySettings } from "../src";

const outputDir = await mkdtemp(join(tmpdir(), "codepiper-example-"));
try {
  const path = await generateOverlaySettings({
    outputDir,
    sessionId: randomUUID(),
    socketPath: join(outputDir, "example.sock"),
    secret: randomUUID(),
  });
  const { hooks }: ClaudeCodeSettings = await Bun.file(path).json();
  console.log(Object.keys(hooks).join("\n"));
} finally {
  await rm(outputDir, { recursive: true, force: true });
}
