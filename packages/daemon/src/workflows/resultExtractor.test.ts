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

  const extract = (value: ExtractConfig) => extractor.extractAll(sessionId, { value }).value;
  const add = (type: string, payload: object, source: "hook" | "transcript" = "transcript") =>
    db.insertEvent({ sessionId, source, type, payload });

  test("uses the reply Stop carries when the transcript is still a line behind", () => {
    const finding: ExtractConfig = { type: "regex", pattern: "FINDING: (.+)", required: true };
    add("assistant", { message: { content: "FINDING: still looking" } });
    add("Stop", { last_assistant_message: "FINDING: none" }, "hook");
    expect(extract(finding)).toBe("none");
    add("Stop", { last_assistant_message: " " }, "hook");
    expect(extract(finding)).toBe("still looking");
  });

  test("extracts all fields from the final assistant text and skips other transcript records", async () => {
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
    add("assistant", { message: { content: '{"count":0,"ok":false,"empty":" "}' } });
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
    test("should extract using regex pattern with capture group", () => {
      add("AssistantMessage", { content: "I created file: /path/to/app.ts" });

      expect(extract({ type: "regex", pattern: "created file: (.+)" })).toBe("/path/to/app.ts");
    });

    test("should extract using regex pattern with multiple capture groups", () => {
      add("AssistantMessage", { content: "Tests: 42 passing, 3 failing" });

      expect(extract({ type: "regex", pattern: "Tests: (\\d+) passing, (\\d+) failing" })).toEqual([
        "42",
        "3",
      ]);
    });

    test("should return null if regex does not match", () => {
      add("AssistantMessage", { content: "No match here" });

      expect(extract({ type: "regex", pattern: "created file: (.+)" })).toBeNull();
    });

    test("should extract from concatenated transcript events", () => {
      add("AssistantMessage", { content: "First part " });
      add("AssistantMessage", { content: "created file: test.ts" });

      expect(extract({ type: "regex", pattern: "created file: (.+)" })).toBe("test.ts");
    });
  });

  describe("jsonpath extraction", () => {
    const addJson = (value: object) => add("AssistantMessage", { content: JSON.stringify(value) });

    test("should extract using JSONPath from single event", () => {
      addJson({ result: { status: "success", code: 200 } });

      expect(extract({ type: "jsonpath", path: "$.result.status" })).toBe("success");
    });

    test("should extract array using JSONPath", () => {
      addJson({ files: ["app.ts", "test.ts", "config.ts"] });

      expect(extract({ type: "jsonpath", path: "$.files[*]" })).toEqual([
        "app.ts",
        "test.ts",
        "config.ts",
      ]);
    });

    test("should extract nested object using JSONPath", () => {
      addJson({ data: { user: { name: "Alice", age: 30 } } });

      expect(extract({ type: "jsonpath", path: "$.data.user" })).toEqual({
        name: "Alice",
        age: 30,
      });
    });

    test("should return null if JSONPath does not match", () => {
      addJson({ data: "test" });

      expect(extract({ type: "jsonpath", path: "$.nonexistent" })).toBeNull();
    });

    test("should throw error if content is not valid JSON", () => {
      add("AssistantMessage", { content: "Not valid JSON" });

      expect(() => extract({ type: "jsonpath", path: "$.data" })).toThrow();
    });
  });

  describe("edge cases", () => {
    test("should handle session with no events", () => {
      expect(extract({ type: "regex", pattern: "test" })).toBeNull();
    });

    test("should handle events with null or undefined content", () => {
      for (const payload of [{ content: null }, {}]) {
        add("AssistantMessage", payload);
        expect(extract({ type: "regex", pattern: "test" })).toBeNull();
      }
    });

    test("should throw error for unknown extract type", () => {
      expect(() => extract({ type: "unknown" as any, pattern: "test" })).toThrow(
        /unknown extract type/i
      );
    });

    test("should handle large transcript content", () => {
      for (let i = 0; i < 100; i++) add("AssistantMessage", { content: `Line ${i}\n` });
      add("AssistantMessage", { content: "Found: target-value" });

      expect(extract({ type: "regex", pattern: "Found: (.+)" })).toBe("target-value");
    });
  });

  describe("transcript event filtering", () => {
    test("should only extract from transcript events", () => {
      add("Notification", { content: "Should not be included: hook-value" }, "hook");
      add("AssistantMessage", { content: "Should be included: transcript-value" });

      expect(extract({ type: "regex", pattern: "Should be included: (.+)" })).toBe(
        "transcript-value"
      );
    });
  });
});
