import { expect, mock, test } from "bun:test";
import { OrderedInput } from "./orderedInput";

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Enter waits for a paste receipt while other terminals stay responsive", async () => {
  const report = mock(() => {});
  const send = new OrderedInput(report);
  const received: string[] = [];
  const gate = Promise.withResolvers<void>();
  send.enqueue("A", "pasted", async () => {
    received.push("pasting");
    await gate.promise;
    received.push("confirmed");
  });
  send.enqueue("A", "enter", async () => {
    received.push("enter");
  });
  send.enqueue("B", "x", async () => {
    received.push("other");
  });
  await nextTurn();
  expect(received).toEqual(["pasting", "other"]);
  gate.resolve();
  await nextTurn();
  expect(received).toEqual(["pasting", "other", "confirmed", "enter"]);
  expect(report).not.toHaveBeenCalled();
});

test("a failed or unconfirmed paste discards the dependent Enter and allows fresh input", async () => {
  const report = mock((_id: string) => {});
  const send = new OrderedInput(report);
  const enter = mock(async () => {});
  send.enqueue("A", "abc", async () => {
    throw new Error("not confirmed");
  });
  send.enqueue("A", "enter", enter);
  await nextTurn();
  expect(enter).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith("A");
  send.enqueue("A", "enter", enter);
  await nextTurn();
  expect(enter).toHaveBeenCalledTimes(1);
});

test("a blocked session caps memory and reports the discarded batch once", async () => {
  for (const flood of ["count", "UTF-8 bytes"]) {
    const report = mock(() => {});
    const send = new OrderedInput(report);
    const gate = Promise.withResolvers<void>();
    const run = mock(async () => {});
    send.enqueue("blocked", "x", () => gate.promise);
    if (flood === "count") {
      for (let i = 0; i < 270; i++) send.enqueue("blocked", "a", run);
    } else {
      const millionEmoji = "📦".repeat(1024 * 1024);
      send.enqueue("blocked", millionEmoji, run);
    }
    send.enqueue("blocked", "enter", run);
    expect(report).toHaveBeenCalledTimes(1);
    gate.resolve();
    await nextTurn();
    expect(run).not.toHaveBeenCalled();
  }
});
