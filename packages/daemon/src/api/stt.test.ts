import { afterEach, describe, expect, test } from "bun:test";
import { SttNotConfiguredError, transcribeAudioFile } from "./stt";

const saved = ["CODEPIPER_STT_COMMAND", "CODEPIPER_STT_COMMAND_JSON"].map(
  (name) => [name, process.env[name]] as const
);

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("transcribeAudioFile", () => {
  test("throws when STT backend is not configured", async () => {
    delete process.env.CODEPIPER_STT_COMMAND;
    delete process.env.CODEPIPER_STT_COMMAND_JSON;

    const file = new File(["hello"], "voice.webm", { type: "audio/webm" });

    await expect(transcribeAudioFile(file)).rejects.toBeInstanceOf(SttNotConfiguredError);
  });

  test("runs configured STT command with input placeholder", async () => {
    process.env.CODEPIPER_STT_COMMAND_JSON = JSON.stringify(["cat", "{input}"]);

    const file = new File(["hello from stt"], "voice.webm", { type: "audio/webm" });
    const result = await transcribeAudioFile(file);

    expect(result.backend).toBe("cat");
    expect(result.transcript).toBe("hello from stt");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });
});
