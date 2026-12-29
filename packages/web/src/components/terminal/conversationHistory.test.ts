import { expect, test } from "bun:test";
import type { Event } from "../../types/api";
import { parseTranscriptEvents, stepsTitle } from "./conversationHistory";

function row(id: number, type: string, content: unknown): Event {
  return {
    id,
    sessionId: "fixture",
    timestamp: "2026-03-02T00:00:00Z",
    source: "transcript",
    type,
    payload: { message: { content } },
  };
}

test("conversation preserves event order and joins tool results by ID across later user records", () => {
  const messages = parseTranscriptEvents([
    row(4, "user", "Continue"),
    row(3, "user", [
      { type: "tool_result", tool_use_id: "two", content: "Error", is_error: true },
      {
        type: "tool_result",
        tool_use_id: "one",
        content: [{ type: "text", text: "<persisted-output>Okay</persisted-output>" }],
      },
    ]),
    row(2, "assistant", [
      { type: "tool_use", name: "Read", id: "one", input: { file: "fixture" } },
      { type: "tool_use", name: "Check", id: "two", input: "make" },
    ]),
    row(1, "user", "Start"),
  ]);
  expect(messages.map((message) => message.id)).toEqual([1, 2, 4]);
  expect(messages[1].steps).toMatchObject([
    { name: "Read", result: { text: "Okay", isError: false } },
    { name: "Check", result: { text: "Error", isError: true } },
  ]);
});

test("conversation ignores malformed blocks, metadata and reminders", () => {
  const messages = parseTranscriptEvents([
    row(5, "assistant", [null, { type: "text", text: {} }, false]),
    { ...row(4, "user", ""), payload: { isMeta: true, content: "internal" } },
    row(3, "user", "</system-reminder>Stay\n<system-reminder>hidden</system-reminder>"),
    row(2, "progress", 42),
    row(1, "user", [null, "Hello", { type: "image" }]),
  ]);
  expect(messages.map((message) => message.content)).toEqual([
    "Hello\n[Image]",
    "</system-reminder>Stay",
  ]);
});

test("conversation folds slash-command output into its preceding command", () => {
  const messages = parseTranscriptEvents([
    row(3, "user", "<local-command-stderr>warning</local-command-stderr>"),
    row(2, "user", "<local-command-stdout>\u001b[01moutput\u001b[0m</local-command-stdout>"),
    row(1, "user", "<command-name>/model</command-name><command-args>example</command-args>"),
  ]);
  expect(messages).toHaveLength(1);
  expect(messages[0].command).toEqual({
    name: "/model",
    args: "example",
    stdout: "output",
    stderr: "warning",
  });
});

test("a reply in several rows shows its tokens once, with the cached part", () => {
  const reply = (id: number, content: unknown, output: number): Event => ({
    ...row(id, "assistant", content),
    payload: {
      message: {
        id: "msg_1",
        content,
        usage: { input_tokens: 3, cache_read_input_tokens: 900, output_tokens: output },
      },
    },
  });
  const messages = parseTranscriptEvents([
    reply(2, [{ type: "tool_use", id: "one", name: "Read" }], 40),
    reply(1, "I will look.", 12),
  ]);
  expect(messages).toHaveLength(1);
  expect(messages[0].tokens).toEqual({ input: 3, cached: 900, output: 40 });
});

test("the steps between two texts fold into one line, in their order", () => {
  const step = (id: number, name: string) =>
    row(id, "assistant", [{ type: "tool_use", id: `t${id}`, name }]);
  const failure = { type: "tool_result", tool_use_id: "t5", content: "No", is_error: true };
  const messages = parseTranscriptEvents([
    row(8, "assistant", "Done"),
    row(7, "assistant", [{ type: "thinking", thinking: "All good" }]),
    row(6, "user", [failure]),
    step(5, "Bash"),
    step(4, "Read"),
    step(3, "Read"),
    row(2, "assistant", "I will look."),
    row(1, "user", "Fix it"),
  ]);
  expect(messages.map(({ first, id, content }) => [first, id, content])).toEqual([
    [1, 1, "Fix it"],
    [2, 7, "I will look."],
    [8, 8, "Done"],
  ]);
  const { steps } = messages[1];
  expect(steps.map((item) => ("name" in item ? item.name : "thinking"))).toEqual([
    "Read",
    "Read",
    "Bash",
    "thinking",
  ]);
  expect(stepsTitle(steps)).toBe("3 steps: Read, Bash (1 failed)");
});
