import { beforeEach, expect, test } from "bun:test";
import { orderedInput } from "@/components/terminal/orderedInput";
import { ApiError } from "./api";
import {
  clearInputDrafts,
  getInputDraft,
  hasInputDraft,
  removeImage,
  sendInput,
  setInputError,
  setInputText,
  stageImages,
} from "./terminalInputDrafts";

const stored = new Map<string, string>();
Object.defineProperty(globalThis, "sessionStorage", {
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() {
      return stored.size;
    },
  },
});
const photo = (name: string) => new File([name], name, { type: "image/png" });

function daemon() {
  const uploads: string[] = [];
  const sent: string[] = [];
  const answers: (() => Promise<never> | undefined)[] = [];
  return {
    uploads,
    sent,
    answers,
    uploadImage: async (_: string, { name }: File) => {
      uploads.push(name);
      await answers.shift()?.();
      return { path: `/tmp/${name}`, filename: name };
    },
    sendText: async (_: string, { text }: { text: string }) => {
      sent.push(text);
      await answers.shift()?.();
    },
  };
}

beforeEach(clearInputDrafts);

test("bad history leaves the draft and the previous send warning intact", () => {
  for (const [i, value] of ["{", "null", "{}", '["hello",42]'].entries()) {
    const key = `codepiper:input:s${i}`;
    stored.set(key, "Check this");
    stored.set(`${key}:check`, "1");
    stored.set(`${key}:history`, value);
    expect(getInputDraft(`s${i}`)).toMatchObject({
      history: [],
      text: "Check this",
      delivery: "check",
    });
  }
});

test("restore only the latest 50 messages", () => {
  const items = Array.from({ length: 53 }, (_, i) => `message ${i}`);
  stored.set("codepiper:input:s:history", JSON.stringify(items));
  expect(getInputDraft("s").history).toEqual(items.slice(3));
});

test("a message goes out once and leaves the text that was typed meanwhile", async () => {
  const client = daemon();
  setInputText("s", "Compare these");
  stageImages("s", [photo("a.png"), photo("b.png")]);
  const first = sendInput("s", client);
  void sendInput("s", client);
  setInputText("s", "typed during the upload");
  expect(Object.fromEntries(stored)).toEqual({
    "codepiper:input:s": "typed during the upload",
    "codepiper:input:s:outgoing": "Compare these",
    "codepiper:input:s:images": "1",
  });
  await first;
  expect(client.sent).toEqual(["Compare these\n\n/tmp/a.png\n/tmp/b.png"]);
  expect(getInputDraft("s")).toEqual({
    text: "typed during the upload",
    images: [],
    outgoing: null,
    delivery: "idle",
    error: null,
    history: ["Compare these"],
  });
  setInputText("s", "");
  expect([...stored.keys()]).toEqual(["codepiper:input:s:history"]);
});

test("the page says once that a reload lost the images", async () => {
  stageImages("s", [photo("a.png")]);
  expect([...stored]).toEqual([["codepiper:input:s:images", "1"]]);
  stored.set("codepiper:input:reloaded:images", "1");
  expect(getInputDraft("reloaded").error).toContain("Reattach any missing images");
  expect(hasInputDraft("reloaded")).toBe(true);
  setInputText("reloaded", "Without it");
  expect(getInputDraft("reloaded").error).toBeNull();
  await sendInput("s", daemon());
  removeImage("reloaded", 0);
  expect([...stored.keys()]).toEqual(["codepiper:input:reloaded"]);
});

test("a message that fails after the next one was begun stays apart until it is sent", async () => {
  const client = daemon();
  client.answers.push(() => Promise.reject(new ApiError("Disk full", 500)));
  setInputText("s", "First");
  stageImages("s", [photo("a.png")]);
  const first = sendInput("s", client);
  setInputText("s", "Second");
  stageImages("s", [photo("b.png")]);
  await first;
  expect(getInputDraft("s")).toMatchObject({ text: "Second", error: null, delivery: "retry" });
  expect(getInputDraft("s").outgoing?.text).toBe("First");
  expect(getInputDraft("s").outgoing?.images).toHaveLength(1);
  expect(getInputDraft("s").outgoing?.error).toContain("No message was sent");

  setInputText("s", "Second, longer");
  await sendInput("s", client);
  expect(client.sent).toEqual(["First\n\n/tmp/a.png"]);
  await sendInput("s", client);
  expect(client.sent).toEqual(["First\n\n/tmp/a.png", "Second, longer\n\n/tmp/b.png"]);
  expect(hasInputDraft("s")).toBe(false);
});

test("a reload during a send keeps the message on its way and the next one apart", () => {
  for (const [id, delivery, word] of [
    ["sent", "check", "Check the terminal"],
    ["waiting", "retry", "not sent"],
  ] as const) {
    const key = `codepiper:input:${id}`;
    stored.set(key, "Second");
    stored.set(`${key}:outgoing`, "First");
    if (delivery === "check") stored.set(`${key}:check`, "1");
    expect(getInputDraft(id)).toMatchObject({ text: "Second", error: null, delivery });
    expect(getInputDraft(id).outgoing).toMatchObject({ text: "First" });
    expect(getInputDraft(id).outgoing?.error).toContain(word);
  }
});

test("a failed upload sends nothing, keeps what was uploaded, and any edit makes a new message", async () => {
  const client = daemon();
  client.answers.push(
    () => undefined,
    () => Promise.reject(new ApiError("Disk full", 500))
  );
  setInputText("s", "Look");
  stageImages("s", [photo("a.png"), photo("b.png")]);
  await sendInput("s", client);
  expect(getInputDraft("s")).toMatchObject({ text: "Look", delivery: "retry" });
  expect(getInputDraft("s").error).toContain("No message was sent");
  expect(client.sent).toEqual([]);

  removeImage("s", getInputDraft("s").images[1]?.id ?? 0);
  expect(getInputDraft("s")).toMatchObject({ delivery: "idle", error: null });
  await sendInput("s", client);
  expect(client.uploads).toEqual(["a.png", "b.png"]);
  expect(client.sent).toEqual(["Look\n\n/tmp/a.png"]);
});

test("a message that may have arrived stays marked through edits, until it is known", async () => {
  const client = daemon();
  client.answers.push(() => Promise.reject(new ApiError("Connection lost", 0)));
  setInputText("s", "Deploy");
  await sendInput("s", client);
  expect(getInputDraft("s").error).toContain("may have arrived");
  setInputText("s", "Deploy now");
  setInputError("s", null);
  expect(getInputDraft("s").delivery).toBe("check");
  expect(getInputDraft("s").error).toContain("may have arrived");
  stageImages("s", [new File(["<svg/>"], "a.svg", { type: "image/svg+xml" })]);
  expect(getInputDraft("s").error).toContain("Invalid image type");
  expect(stored.get("codepiper:input:s:check")).toBe("1");

  client.answers.push(() => Promise.reject(new ApiError("Answer the question first.", 409)));
  await sendInput("s", client);
  expect(getInputDraft("s")).toMatchObject({
    text: "Deploy now",
    delivery: "retry",
    error: "Answer the question first.",
  });
  expect(stored.has("codepiper:input:s:check")).toBe(false);
});

test("a message comes back when the paste before it did not arrive", async () => {
  const client = daemon();
  void orderedInput.enqueue("s", "pasted", () => Promise.reject(new Error("No receipt")));
  setInputText("s", "Explain this");
  await sendInput("s", client);
  expect(client.sent).toEqual([]);
  expect(getInputDraft("s")).toMatchObject({ text: "Explain this", delivery: "retry" });
  expect(getInputDraft("s").error).toContain("No message was sent");
});

test("signing out during an upload stops the message", async () => {
  const client = daemon();
  client.answers.push(() => {
    clearInputDrafts();
    return undefined;
  });
  stageImages("s", [photo("a.png")]);
  await sendInput("s", client);
  expect(client.sent).toEqual([]);
  expect(stored.size).toBe(0);
});

test("a pending upload cannot send to a reopened terminal after sign-out", async () => {
  const client = daemon();
  stageImages("s", [photo("a.png"), photo("b.png")]);
  const pending = sendInput("s", client);
  clearInputDrafts();
  setInputText("s", "New draft");
  await pending;
  expect(client.uploads).toEqual(["a.png"]);
  expect(client.sent).toEqual([]);
  expect(getInputDraft("s")).toMatchObject({ text: "New draft", delivery: "idle", history: [] });
});

test("a late reply cannot clear or flag a new draft in the same terminal", async () => {
  for (const outcome of ["confirmed", "lost"]) {
    const client = daemon();
    if (outcome === "lost") {
      client.answers.push(() => Promise.reject(new ApiError("Connection lost", 0)));
    }
    setInputText("s", "Before sign-out");
    const pending = sendInput("s", client);
    clearInputDrafts();
    setInputText("s", "After sign-in");
    await pending;
    expect(client.sent).toEqual(["Before sign-out"]);
    expect(getInputDraft("s")).toMatchObject({
      text: "After sign-in",
      delivery: "idle",
      error: null,
      history: [],
    });
    expect([...stored]).toEqual([["codepiper:input:s", "After sign-in"]]);
  }
});
