import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "../db/db.ts";
import { ResultExtractor } from "./resultExtractor.ts";
import type { ExtractConfig } from "./workflowTypes.ts";

describe("ResultExtractor", () => {
  let db: Database;
  let extractor: ResultExtractor;
  let sessionId: string;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    extractor = new ResultExtractor(db);
    sessionId = "test-session-123";

    db.createSession({
      id: sessionId,
      provider: "claude-code",
      cwd: "/test",
      status: "RUNNING",
    });
  });

  afterEach(() => {
    db.close();
  });

  const extract = (id: string, value: ExtractConfig) => extractor.extractAll(id, { value }).value;

  test("uses the reply Stop carries when the transcript is still a line behind", () => {
    const add = (source: "hook" | "transcript", type: string, payload: object) =>
      db.insertEvent({ source, sessionId, type, payload });
    const finding: ExtractConfig = { type: "regex", pattern: "FINDING: (.+)", required: true };
    add("transcript", "assistant", { message: { content: "FINDING: still looking" } });
    add("hook", "Stop", { last_assistant_message: "FINDING: none" });
    expect(extract(sessionId, finding)).toBe("none");
    add("hook", "Stop", { last_assistant_message: " " });
    expect(extract(sessionId, finding)).toBe("still looking");
  });

  test("extracts all fields from the final assistant text and skips other transcript records", async () => {
    const add = (type: string, payload: object) =>
      db.insertEvent({ source: "transcript", sessionId, type, payload });
    add("assistant", { message: { content: "working on it" } });
    add("assistant", {
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text: '{"status":"done","files":["one","two"]}' },
        ],
      },
    });
    add("assistant", {
      message: { content: [{ type: "tool_use", name: "Bash", input: { status: "wrong" } }] },
    });
    add("user", {
      message: { role: "user", content: [{ type: "tool_result", content: "wrong" }] },
    });
    add("api-request-blob", { message: { role: "assistant", content: "wrong" } });
    add("assistant", { isSidechain: true, message: { content: "wrong" } });
    add("assistant", { isMeta: true, message: { content: "wrong" } });
    add("assistant", { message: { role: "user", content: "wrong" } });
    const fields: Record<string, ExtractConfig> = {
      status: { type: "jsonpath", path: "$.status" },
      files: { type: "jsonpath", path: "$.files[*]" },
      format: { type: "regex", pattern: "done" },
    };
    expect(extractor.extractAll(sessionId, fields)).toEqual({
      status: "done",
      files: ["one", "two"],
      format: "done",
    });
    add("assistant", {
      message: {
        content: [
          { type: "text", text: "Revised" },
          { type: "text", text: "Result: accepted" },
        ],
      },
    });
    expect(
      extractor.extractAll(sessionId, {
        last: { type: "regex", pattern: "Result: (.*)" },
        stale: { type: "regex", pattern: "done" },
      })
    ).toEqual({ last: "accepted", stale: null });
    expect(() => extractor.extractAll(sessionId, fields)).toThrow("JSON value");
  });

  test("a required result accepts zero and false but blocks empty and missing fields", async () => {
    db.insertEvent({
      sessionId,
      source: "transcript",
      type: "assistant",
      payload: { message: { content: '{"count":0,"ok":false,"empty":" "}' } },
    });
    const field = (key: string): ExtractConfig => ({
      type: "jsonpath",
      path: `$.${key}`,
      required: true,
    });
    expect(extractor.extractAll(sessionId, { count: field("count"), ok: field("ok") })).toEqual({
      count: 0,
      ok: false,
    });
    expect(() => extractor.extractAll(sessionId, { missing: field("missing") })).toThrow("missing");
    expect(() => extractor.extractAll(sessionId, { empty: field("empty") })).toThrow("empty");
  });

  describe("regex extraction", () => {
    test("should extract using regex pattern with capture group", async () => {
      // Insert transcript events
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: "I created file: /path/to/app.ts",
        },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "created file: (.+)",
      };

      const result = extract(sessionId, config);
      expect(result).toBe("/path/to/app.ts");
    });

    test("should extract using regex pattern with multiple capture groups", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: "Tests: 42 passing, 3 failing",
        },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "Tests: (\\d+) passing, (\\d+) failing",
      };

      const result = extract(sessionId, config);
      expect(result).toEqual(["42", "3"]);
    });

    test("should return null if regex does not match", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: "No match here",
        },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "created file: (.+)",
      };

      const result = extract(sessionId, config);
      expect(result).toBeNull();
    });

    test("should extract from concatenated transcript events", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "First part " },
      });

      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "created file: test.ts" },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "created file: (.+)",
      };

      const result = extract(sessionId, config);
      expect(result).toBe("test.ts");
    });
  });

  describe("jsonpath extraction", () => {
    test("should extract using JSONPath from single event", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: JSON.stringify({
            result: { status: "success", code: 200 },
          }),
        },
      });

      const config: ExtractConfig = {
        type: "jsonpath",
        path: "$.result.status",
      };

      const result = extract(sessionId, config);
      expect(result).toBe("success");
    });

    test("should extract array using JSONPath", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: JSON.stringify({
            files: ["app.ts", "test.ts", "config.ts"],
          }),
        },
      });

      const config: ExtractConfig = {
        type: "jsonpath",
        path: "$.files[*]",
      };

      const result = extract(sessionId, config);
      expect(result).toEqual(["app.ts", "test.ts", "config.ts"]);
    });

    test("should extract nested object using JSONPath", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: JSON.stringify({
            data: {
              user: { name: "Alice", age: 30 },
            },
          }),
        },
      });

      const config: ExtractConfig = {
        type: "jsonpath",
        path: "$.data.user",
      };

      const result = extract(sessionId, config);
      expect(result).toEqual({ name: "Alice", age: 30 });
    });

    test("should return null if JSONPath does not match", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: JSON.stringify({ data: "test" }),
        },
      });

      const config: ExtractConfig = {
        type: "jsonpath",
        path: "$.nonexistent",
      };

      const result = extract(sessionId, config);
      expect(result).toBeNull();
    });

    test("should throw error if content is not valid JSON", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {
          content: "Not valid JSON",
        },
      });

      const config: ExtractConfig = {
        type: "jsonpath",
        path: "$.data",
      };

      expect(() => extract(sessionId, config)).toThrow();
    });
  });

  describe("edge cases", () => {
    test("should handle session with no events", async () => {
      const config: ExtractConfig = {
        type: "regex",
        pattern: "test",
      };

      const result = extract(sessionId, config);
      expect(result).toBeNull();
    });

    test("should handle events with null content", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: null },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "test",
      };

      const result = extract(sessionId, config);
      expect(result).toBeNull();
    });

    test("should handle events with undefined content", async () => {
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: {},
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "test",
      };

      const result = extract(sessionId, config);
      expect(result).toBeNull();
    });

    test("should throw error for unknown extract type", async () => {
      const config = {
        type: "unknown" as any,
        pattern: "test",
      };

      expect(() => extract(sessionId, config)).toThrow(/unknown extract type/i);
    });

    test("should handle large transcript content", async () => {
      // Insert many events
      for (let i = 0; i < 100; i++) {
        db.insertEvent({
          sessionId,
          source: "transcript",
          type: "AssistantMessage",
          payload: { content: `Line ${i}\n` },
        });
      }

      // Insert target content
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "Found: target-value" },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "Found: (.+)",
      };

      const result = extract(sessionId, config);
      expect(result).toBe("target-value");
    });
  });

  describe("transcript event filtering", () => {
    test("should only extract from transcript events", async () => {
      // Insert non-transcript event
      db.insertEvent({
        sessionId,
        source: "hook",
        type: "Notification",
        payload: { content: "Should not be included: hook-value" },
      });

      // Insert transcript event
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "Should be included: transcript-value" },
      });

      const config: ExtractConfig = {
        type: "regex",
        pattern: "Should be included: (.+)",
      };

      const result = extract(sessionId, config);
      expect(result).toBe("transcript-value");
    });
  });
});
