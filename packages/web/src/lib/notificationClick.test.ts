import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const origin = "https://codepiper.test";
const review = "/sessions/one/git";
const terminal = "/sessions/two/terminal";

async function clickNotification(urls: string[], closed?: string) {
  const actions: string[] = [];
  const tabs = urls.map((url) => ({
    url: origin + url,
    navigate: () => actions.push(`navigate ${url}`),
    focus: async () => {
      if (url === closed) throw new Error("Tab closed");
      actions.push(`focus ${url}`);
    },
  }));
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(source, {
    URL,
    self: {
      location: new URL("/sw.js?v=1", origin),
      addEventListener: listeners.set.bind(listeners),
      clients: {
        matchAll: async () => tabs,
        openWindow: async (url: string) => actions.push(`open ${url}`),
      },
    },
  });
  let done: Promise<unknown> | undefined;
  listeners.get("notificationclick")?.({
    notification: { close() {}, data: { url: terminal } },
    waitUntil: (pending: Promise<unknown>) => {
      done = pending;
    },
  });
  expect(done).toBeDefined();
  await done;
  return actions;
}

describe("notification click with open work", () => {
  test("focuses the target without navigating the first tab away from its review", async () => {
    expect(await clickNotification([review, terminal])).toEqual([`focus ${terminal}`]);
  });

  test("opens a new window if only an unrelated tab is available", async () => {
    expect(await clickNotification([review])).toEqual([`open ${origin}${terminal}`]);
  });

  test("opens the destination if the matching tab closes before focus", async () => {
    expect(await clickNotification([terminal, review], terminal)).toEqual([
      `open ${origin}${terminal}`,
    ]);
  });
});
