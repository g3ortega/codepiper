import { describe, expect, spyOn, test } from "bun:test";
import { fetchSessionOutput, parseAttachOptions, verifySessionExists } from "./attach";

const socket = "/tmp/codepiper.sock";

describe("attach command", () => {
  describe("parseAttachOptions", () => {
    test("parses session ID from first argument", () => {
      expect(parseAttachOptions(["session-123"]).sessionId).toBe("session-123");
    });

    test("requires session ID", () => {
      expect(() => parseAttachOptions([])).toThrow("session-id is required");
    });

    test("parses follow mode", () => {
      expect(parseAttachOptions(["session-123", "--follow"]).follow).toBe(true);
      expect(parseAttachOptions(["session-123", "-s", "/custom.sock", "-f"]).follow).toBe(true);
    });

    test("defaults follow mode to false", () => {
      expect(parseAttachOptions(["session-123"]).follow).toBe(false);
    });

    test("uses first positional arg as session id and ignores later positional args", () => {
      expect(parseAttachOptions(["session-123", "--follow", "session-ignored"]).sessionId).toBe(
        "session-123"
      );
    });
  });

  describe("verifySessionExists", () => {
    test("returns the provider of an existing session", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ session: { provider: "codex" } })
      );
      expect(await verifySessionExists("session-123", socket)).toBe("codex");
    });

    test("throws clear not found error for 404", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(null, { status: 404 })
      );
      await expect(verifySessionExists("missing", socket)).rejects.toThrow(
        "Session not found: missing"
      );
    });

    test("maps ENOENT fetch errors to daemon-connect hint", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" })
      );
      await expect(verifySessionExists("session-123", "/tmp/custom.sock")).rejects.toThrow(
        "Failed to connect to daemon at /tmp/custom.sock"
      );
    });
  });

  describe("fetchSessionOutput", () => {
    test("returns output string from daemon payload", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ output: "hello\n" })
      );
      expect(await fetchSessionOutput("session-123", socket)).toBe("hello\n");
    });

    test("returns empty string when daemon payload omits output field", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
      expect(await fetchSessionOutput("session-123", socket)).toBe("");
    });

    test("throws route error for output-unavailable statuses", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json(
          { error: "Session output unavailable" },
          { status: 409, statusText: "Conflict" }
        )
      );
      await expect(fetchSessionOutput("session-123", socket)).rejects.toThrow(
        "Session output unavailable"
      );
    });
  });
});
