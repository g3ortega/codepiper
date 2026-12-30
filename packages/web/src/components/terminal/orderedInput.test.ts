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

test("a message that shows its own failure takes along only what was typed after it", async () => {
  const report = mock((_id: string) => {});
  const send = new OrderedInput(report);
  const enter = mock(async () => {});
  expect(await send.enqueue("A", "", async () => false)).toBe(true);
  expect(report).not.toHaveBeenCalled();
  void send.enqueue("A", "", async () => false);
  expect(await send.enqueue("A", "enter", enter)).toBe(false);
  expect(enter).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledTimes(1);
});

test("input that waits at sign-out is gone, and later input does not wait for it", async () => {
  const report = mock((_id: string) => {});
  const send = new OrderedInput(report);
  const gate = Promise.withResolvers<void>();
  const before = mock(async () => {});
  const after = mock(async () => {});
  void send.enqueue("A", "", () => gate.promise);
  const waiting = send.enqueue("A", "enter", before);
  send.clear();
  expect(await waiting).toBe(false);
  void send.enqueue("A", "x", async () => {
    await nextTurn();
    await after();
  });
  gate.resolve();
  void send.enqueue("A", "y", after);
  await nextTurn();
  await nextTurn();
  expect(before).not.toHaveBeenCalled();
  expect(after).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
});
