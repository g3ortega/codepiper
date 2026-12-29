import { beforeEach, expect, test } from "bun:test";
import { orderedInput } from "@/components/terminal/orderedInput";
import { ApiError } from "./api";
import {
  clearInputDrafts,
  getInputDraft,
  removeImage,
  sendInput,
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

test("a message goes out once and leaves no draft, also with the composer closed", async () => {
  const client = daemon();
  setInputText("s", "Compare these");
  stageImages("s", [photo("a.png"), photo("b.png")]);
  const first = sendInput("s", client);
  void sendInput("s", client);
  setInputText("s", "typed during the upload");
  await first;
  expect(client.sent).toEqual(["Compare these\n\n/tmp/a.png\n/tmp/b.png"]);
  expect(getInputDraft("s")).toEqual({
    text: "",
    images: [],
    delivery: "idle",
    error: null,
    history: ["Compare these"],
  });
  expect([...stored.keys()]).toEqual(["codepiper:input:s:history"]);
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
  expect(getInputDraft("s").delivery).toBe("check");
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
