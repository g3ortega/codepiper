import { afterEach, describe, expect, mock, test } from "bun:test";
import { fetchSessionOutput, parseAttachOptions, verifySessionExists } from "./attach";

const originalFetch = globalThis.fetch;
describe("attach command", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("parseAttachOptions", () => {
    test("parses session ID from first argument", () => {
      const args = ["session-123"];
      const options = parseAttachOptions(args);

      expect(options.sessionId).toBe("session-123");
      expect(options.socket).toBe(process.env.CODEPIPER_SOCKET || "/tmp/codepiper.sock");
    });

    test("requires session ID", () => {
      const args: string[] = [];
      expect(() => parseAttachOptions(args)).toThrow("session-id is required");
    });

    test("parses socket path", () => {
      const args = ["session-123", "--socket", "/custom/path.sock"];
      const options = parseAttachOptions(args);

      expect(options.sessionId).toBe("session-123");
      expect(options.socket).toBe("/custom/path.sock");
    });

    test("parses follow mode", () => {
      const args = ["session-123", "--follow"];
      const options = parseAttachOptions(args);

      expect(options.follow).toBe(true);
    });

    test("defaults follow mode to false", () => {
      const args = ["session-123"];
      const options = parseAttachOptions(args);

      expect(options.follow).toBe(false);
    });

    test("parses short socket and follow flags", () => {
      const args = ["session-123", "-s", "/custom.sock", "-f"];
      const options = parseAttachOptions(args);

      expect(options.socket).toBe("/custom.sock");
      expect(options.follow).toBe(true);
    });

    test("uses first positional arg as session id and ignores later positional args", () => {
      const args = ["session-123", "--follow", "session-ignored"];
      const options = parseAttachOptions(args);
      expect(options.sessionId).toBe("session-123");
    });
  });

  describe("verifySessionExists", () => {
    test("returns the provider of an existing session", async () => {
      globalThis.fetch = mock(async () => Response.json({ session: { provider: "codex" } })) as any;
      await expect(verifySessionExists("session-123", "/tmp/codepiper.sock")).resolves.toBe(
        "codex"
      );
    });

    test("throws clear not found error for 404", async () => {
      globalThis.fetch = mock(async () => new Response(null, { status: 404 })) as any;
      await expect(verifySessionExists("missing", "/tmp/codepiper.sock")).rejects.toThrow(
        "Session not found: missing"
      );
    });

    test("maps ENOENT fetch errors to daemon-connect hint", async () => {
      globalThis.fetch = mock(async () => {
        throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
      }) as any;
      await expect(verifySessionExists("session-123", "/tmp/custom.sock")).rejects.toThrow(
        "Failed to connect to daemon at /tmp/custom.sock"
      );
    });
  });

  describe("fetchSessionOutput", () => {
    test("returns output string from daemon payload", async () => {
      globalThis.fetch = mock(
        async () => new Response(JSON.stringify({ output: "hello\n" }), { status: 200 })
      ) as any;

      await expect(fetchSessionOutput("session-123", "/tmp/codepiper.sock")).resolves.toBe(
        "hello\n"
      );
    });

    test("returns empty string when daemon payload omits output field", async () => {
      globalThis.fetch = mock(async () => new Response(JSON.stringify({}), { status: 200 })) as any;

      await expect(fetchSessionOutput("session-123", "/tmp/codepiper.sock")).resolves.toBe("");
    });

    test("throws route error for output-unavailable statuses", async () => {
      globalThis.fetch = mock(
        async () =>
          new Response(JSON.stringify({ error: "Session output unavailable" }), {
            status: 409,
            statusText: "Conflict",
          })
      ) as any;

      await expect(fetchSessionOutput("session-123", "/tmp/codepiper.sock")).rejects.toThrow(
        "Session output unavailable"
      );
    });
  });
});
