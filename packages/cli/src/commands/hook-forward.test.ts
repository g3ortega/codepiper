import { describe, expect, spyOn, test } from "bun:test";
import { forwardHook } from "./hook-forward";

/**
 * Sample hook event payloads based on Claude Code hooks spec
 */
const SAMPLE_EVENTS = {
  SessionStart: {
    event: "SessionStart",
    session_id: "test-session-123",
    transcript_path: "/tmp/claude/transcript-123.jsonl",
    cwd: "/home/user/project",
    permission_mode: "plan",
    model: "claude-sonnet-4-5",
  },
  Notification: {
    event: "Notification",
    session_id: "test-session-123",
    notification_type: "idle_prompt",
    message: "Agent is idle",
    title: "Idle",
  },
  PermissionRequest: {
    event: "PermissionRequest",
    session_id: "test-session-123",
    tool_name: "Bash",
    tool_input: {
      command: "ls -la",
    },
    transcript_path: "/tmp/claude/transcript-123.jsonl",
  },
  Stop: {
    event: "Stop",
    session_id: "test-session-123",
    stop_hook_active: true,
    transcript_path: "/tmp/claude/transcript-123.jsonl",
  },
};

const TEST_OPTIONS = {
  socketPath: "/tmp/codepiper.sock",
  sessionId: "test-session-123",
  secret: "test-secret",
};

const answer = (decision: object) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });

/** Forwards an event to a daemon that gives this reply, and returns the request that it got. */
async function forward(input: string, reply: object = { success: true }, options = TEST_OPTIONS) {
  using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(reply));
  const result = await forwardHook(input, options);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0] ?? [];
  return { result, url, init, body: JSON.parse(String(init?.body)) };
}

describe("hook-forward command", () => {
  describe("JSON parsing", () => {
    test("parses valid JSON event", async () => {
      const { result, body } = await forward(JSON.stringify(SAMPLE_EVENTS.SessionStart));
      expect(body).toEqual({
        sessionId: "test-session-123",
        event: "SessionStart",
        data: SAMPLE_EVENTS.SessionStart,
      });
      expect(result.exitCode).toBe(0);
    });

    test("handles multiline JSON", async () => {
      const event = {
        ...SAMPLE_EVENTS.PermissionRequest,
        tool_input: { command: "echo 'line1'\necho 'line2'" },
      };
      const { result, body } = await forward(JSON.stringify(event, null, 2), { decision: "allow" });
      expect(body.data).toEqual(event);
      expect(result.exitCode).toBe(0);
    });

    test("throws error on invalid JSON", async () => {
      await expect(forwardHook("not valid json", TEST_OPTIONS)).rejects.toThrow(/Invalid JSON/);
    });

    test("throws error on empty input", async () => {
      await expect(forwardHook("", TEST_OPTIONS)).rejects.toThrow(/No input/);
    });

    test("throws error on whitespace-only input", async () => {
      await expect(forwardHook("   \n  ", TEST_OPTIONS)).rejects.toThrow(/No input/);
    });
  });

  test("uses the provided socket path, session ID and secret", async () => {
    const { init, body } = await forward(
      JSON.stringify(SAMPLE_EVENTS.SessionStart),
      { success: true },
      {
        socketPath: "/custom/socket.sock",
        sessionId: "codepiper-session-456",
        secret: "my-secret-token",
      }
    );
    expect(init).toMatchObject({
      unix: "/custom/socket.sock",
      headers: { "X-CodePiper-Secret": "my-secret-token" },
    });
    expect(body.sessionId).toBe("codepiper-session-456");
  });

  describe("POST to daemon", () => {
    test("sends POST to /hooks/claude endpoint", async () => {
      const { url, init } = await forward(JSON.stringify(SAMPLE_EVENTS.SessionStart));
      expect(url).toBe("http://localhost/hooks/claude");
      expect(init).toMatchObject({
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
    });

    test("includes hook event and codepiper metadata in body", async () => {
      const { body } = await forward(JSON.stringify(SAMPLE_EVENTS.Notification));
      expect(body).toMatchObject({
        sessionId: "test-session-123",
        event: "Notification",
        data: { notification_type: "idle_prompt" },
      });
    });
  });

  describe("PermissionRequest handling", () => {
    test.each([
      ["prints an allow decision", { decision: "allow" }, answer({ behavior: "allow" })],
      [
        "prints an allow decision with its updatedInput",
        { decision: "allow", updatedInput: { command: "ls -la /safe/path" } },
        answer({ behavior: "allow", updatedInput: { command: "ls -la /safe/path" } }),
      ],
      [
        "prints a deny decision with its message",
        { decision: "deny", denialMessage: "Command not allowed" },
        answer({ behavior: "deny", message: "Command not allowed" }),
      ],
      [
        "exits with code 0 for a deny decision, because Claude ignores code 2 here",
        { decision: "deny" },
        answer({ behavior: "deny" }),
      ],
      ["reads allow=true of an older daemon", { allow: true }, answer({ behavior: "allow" })],
      [
        "reads allow=false of an older daemon",
        { allow: false, message: "Blocked by policy" },
        answer({ behavior: "deny", message: "Blocked by policy" }),
      ],
      ["prints nothing for an ask decision", { decision: "ask" }, undefined],
    ])("%s", async (_title, reply, output) => {
      const { result } = await forward(JSON.stringify(SAMPLE_EVENTS.PermissionRequest), reply);
      expect(result.exitCode).toBe(0);
      expect(result.output).toBe(output);
    });
  });

  describe("non-PermissionRequest events", () => {
    test.each(["SessionStart", "Notification", "Stop"] as const)(
      "does not output for %s",
      async (event) => {
        const { result } = await forward(JSON.stringify(SAMPLE_EVENTS[event]));
        expect(result.exitCode).toBe(0);
        expect(result.output).toBeUndefined();
      }
    );
  });

  describe("error handling", () => {
    test("throws error on daemon connection failure", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(
        forwardHook(JSON.stringify(SAMPLE_EVENTS.SessionStart), TEST_OPTIONS)
      ).rejects.toThrow(/Failed to connect to daemon/);
    });

    test.each([
      ["Internal server error", 500],
      ["Session not found", 404],
    ])("throws the error of the daemon: %s (HTTP %d)", async (error, status) => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error }, { status })
      );
      await expect(
        forwardHook(JSON.stringify(SAMPLE_EVENTS.SessionStart), TEST_OPTIONS)
      ).rejects.toThrow(error);
    });

    test("throws error on malformed daemon response", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(new Response("not json"));
      await expect(
        forwardHook(JSON.stringify(SAMPLE_EVENTS.PermissionRequest), TEST_OPTIONS)
      ).rejects.toThrow();
    });
  });
});
