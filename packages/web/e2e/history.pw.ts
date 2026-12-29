import type { HistoryEntry, HistoryPage, HistoryQuery } from "@codepiper/core/src/history";
import { expect, type Page, type Route, test } from "@playwright/test";

const timestamp = "2026-02-19T14:00:00Z";
const session = {
  id: "saved",
  provider: "claude-code",
  status: "STOPPED",
  cwd: "/tmp/example",
  createdAt: timestamp,
  updatedAt: timestamp,
};

function entry(id: number, text: string): HistoryEntry {
  return {
    id,
    timestamp,
    source: "transcript",
    type: "user",
    text,
    clippedStart: false,
    clippedEnd: false,
  };
}

function send(route: Route, entries: HistoryEntry[], options: Partial<HistoryPage> = {}) {
  const json: HistoryPage = {
    entries,
    older: null,
    newer: null,
    scanned: entries.length,
    head: entries[0]?.id ?? 0,
    ...options,
  };
  return route.fulfill({ json });
}

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [session] },
      "/api/sessions/saved": { session },
      "/api/providers": { providers: [] },
      "/api/workspaces": { workspaces: [] },
    };
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: { error: "Unexpected API request" } });
  });
});

async function history(page: Page, handle: (route: Route, query: HistoryQuery) => Promise<void>) {
  const calls: HistoryQuery[] = [];
  await page.route("**/api/sessions/saved/history**", (route) => {
    const req = route.request();
    expect(new URL(req.url()).search).toBe("");
    expect(req.method()).toBe("POST");
    const query: HistoryQuery = req.postDataJSON();
    calls.push(query);
    return handle(route, query);
  });
  return calls;
}

test.describe("phone session header", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });

  test("keeps the provider readable and uses the space above both sizes of navigation", async ({
    page,
  }) => {
    let current = session;
    await page.route("**/api/sessions", (route) =>
      route.fulfill({ json: { sessions: [current] } })
    );
    await page.route("**/api/sessions/saved", (route) =>
      route.fulfill({ json: { session: current } })
    );
    await history(page, (route) => send(route, [entry(1, "Last saved message")]));
    const main = page.getByRole("main");
    const nav = page.getByRole("navigation", { name: "Primary" });
    const header = main.getByRole("heading", { level: 1 });
    for (const status of ["STOPPED", "NEEDS_PERMISSION"]) {
      current = { ...session, status };
      await page.goto("/sessions/saved/logs");
      await expect(main.getByText("Last saved message")).toBeVisible();
      await expect(nav.getByRole("button", { name: /Switch sessions/ })).toHaveCount(
        status === "STOPPED" ? 0 : 1
      );
      const model = main.getByRole("button", { name: "Claude Code model details" });
      const checkLabels = async () => {
        for (const label of [header, model.getByText("Claude Code")]) {
          await expect(label).toBeInViewport({ ratio: 1 });
          expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
            1
          );
        }
        expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      };
      await checkLabels();
      await expect(main.getByText("Following latest")).toBeVisible();
      const controls = main.getByRole("button", { name: "Stop", exact: true });
      if (status === "STOPPED") await expect(controls).toBeHidden();
      else await expect(controls).toBeEnabled();
      const tab = await main.getByRole("tabpanel", { name: "Logs" }).boundingBox();
      const bar = await nav.boundingBox();
      if (!(tab && bar)) throw new Error("Missing tab or navigation");
      expect(Math.abs(tab.y + tab.height - bar.y)).toBeLessThan(2);
      await main.getByRole("button", { name: "Rename session" }).tap();
      const input = main.getByRole("textbox", { name: "Session name" });
      await expect(input).toBeInViewport({ ratio: 1 });
      await input.fill("Do not save");
      await expect(nav).toBeHidden();
      await main.getByRole("button", { name: "Cancel rename" }).tap();
      await expect(nav).toBeVisible();
      await expect(header).not.toHaveText("Do not save");
      await page.addStyleTag({ content: "html { font-size: 200% !important }" });
      await checkLabels();
      const actions = main.getByRole("button", {
        name: /^(Sessions|Rename session|Stop|Kill|Recover|Resume|Theme picker.*)$/,
      });
      await expect(actions).toHaveCount(5);
      for (const action of await actions.all()) {
        await expect(action).toBeInViewport({ ratio: 1 });
        const box = await action.boundingBox();
        expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
      }
      const message = main.getByText("Last saved message");
      await message.scrollIntoViewIfNeeded();
      await expect(message).toBeInViewport({ ratio: 1 });
    }
  });
});

test("finds earlier messages, opens unfiltered context and restores the mobile search", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 670 });
  const term = "Café [x].*";
  const match = {
    ...entry(2, `${term} ${"w".repeat(300)}`),
    type: "assistant",
    model: "example",
    tokens: { prompt: 12, completion: 8 },
  };
  const calls = await history(page, (route, query) => {
    if (query.around === 2)
      return send(route, [entry(3, "Next reply"), match, entry(1, "Original question")], {
        newer: 3,
      });
    if (query.after === 3) return send(route, [entry(4, "Last confirmation")]);
    if (query.q || query.role) return send(route, [match], { older: 2 });
    if (query.before === 20) return send(route, [entry(19, "Found under metadata")], { head: 276 });
    return send(route, [], { scanned: 256, head: 276, older: 20 });
  });
  await page.goto("/sessions/saved/logs");
  await expect(page.getByText("Found under metadata")).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search messages" });
  await search.fill(term);
  await page.getByLabel("Message role").selectOption("assistant");
  await expect(page.locator("mark")).toHaveText(term);
  expect(calls).toContainEqual({ view: "logs", q: term, role: "assistant" });
  await expect(page.getByText(/12 input · 8 output tokens/)).toBeVisible();
  const context = page.getByRole("button", { name: "Show in context" });
  await context.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Original question")).toBeVisible();
  expect(calls).toContainEqual({ view: "logs", around: 2 });
  await dialog.getByRole("button", { name: "Load newer" }).click();
  await expect(dialog.getByText("Last confirmation")).toBeVisible();
  expect(calls).toContainEqual({ view: "logs", after: 3 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.getByRole("button", { name: "Back to results" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(context).toBeFocused();
  await expect(search).toHaveValue(term);
  await expect(page.getByLabel("Message role")).toHaveValue("assistant");
  expect(await page.locator("article").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true
  );
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))
  ).not.toContain(term);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByText("Found under metadata")).toBeVisible();
});

test("continues sparse searches and recovers a failed page without losing results", async ({
  page,
}) => {
  let attempts = 0;
  await history(page, (route, query) => {
    if (!query.q) return send(route, [entry(80, "Default results")]);
    if (!query.before) return send(route, [entry(55, "First match")], { older: 55 });
    if (query.before === 55) return send(route, [], { scanned: 256, older: 24, head: 80 });
    if (++attempts === 1) return route.fulfill({ status: 503, json: { error: "Offline" } });
    return send(route, [entry(21, "Second match")], { head: 80 });
  });
  await page.goto("/sessions/saved/logs");
  const input = page.getByRole("searchbox");
  await input.fill("match");
  await input.press("Enter");
  const earlier = page.getByRole("button", { name: "Search earlier" });
  await earlier.click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t load messages");
  await expect(page.locator("article")).toHaveCount(1);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("article")).toHaveCount(2);
  await expect(page.locator("article").last()).toContainText("Second match");
  await expect(earlier).toHaveCount(0);
});

test("new events appear after an empty first read, even when one poll fails", async ({ page }) => {
  let failed = false;
  const event = {
    ...entry(4, '{"path":"readme.txt"}'),
    source: "hook" as const,
    type: "PermissionRequest",
  };
  const calls = await history(page, (route, query) => {
    if (query.source) return send(route, [event]);
    if (query.after === undefined) return send(route, []);
    if (!failed) {
      failed = true;
      return route.fulfill({ status: 503, json: { error: "Offline" } });
    }
    return send(route, [event]);
  });
  await page.goto("/sessions/saved/events");
  await expect(page.getByText("No events yet.")).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("alert")).toContainText("Couldn’t load events");
  await expect(page.locator("article")).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(calls.filter((q) => q.after === 0)).toHaveLength(2);
  await page.locator("summary").press("Enter");
  await expect(page.locator("article pre")).toHaveText(event.text);
  await page.getByRole("searchbox").fill("readme.txt");
  await page.getByLabel("Event source").selectOption("hook");
  await expect(page.locator("article mark")).toHaveText("readme.txt");
  expect(calls).toContainEqual({ view: "events", source: "hook", q: "readme.txt" });
});

test("conversation skips metadata and attaches output to the right tool after paging", async ({
  page,
}) => {
  const transcript = (id: number, type: string, content: unknown) => ({
    id,
    source: "transcript",
    timestamp,
    type,
    payload: { message: { content } },
  });
  const pages: Record<string, unknown[]> = {
    0: Array.from({ length: 50 }, (_, i) => transcript(i + 1, "progress", null)),
    50: [
      transcript(51, "assistant", [
        { type: "tool_use", id: "result", name: "Read", input: { path: "fixture.ts" } },
      ]),
    ],
    51: [
      transcript(52, "user", [
        { type: "tool_result", tool_use_id: "result", content: "Expected output" },
      ]),
    ],
  };
  await page.route("**/api/sessions/saved/events?**", (route) => {
    const since = new URL(route.request().url()).searchParams.get("since") ?? "";
    return route.fulfill({ json: { events: pages[since], hasMore: since !== "51" } });
  });
  await page.goto("/sessions/saved/terminal");
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  const tool = page.getByRole("button", { name: "Read fixture.ts" });
  await tool.click();
  await expect(tool).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Load newer messages" }).click();
  await expect(page.getByText("Expected output")).toBeVisible();
  await expect(page.getByText("No conversation data yet.")).toHaveCount(0);
});

test("loading newer messages keeps the message that was read last in its place", async ({
  page,
}) => {
  await page.route("**/api/sessions/saved/events?**", (route) => {
    const since = Number(new URL(route.request().url()).searchParams.get("since"));
    const events = Array.from({ length: 50 }, (_, i) => ({
      id: since + i + 1,
      source: "transcript",
      timestamp,
      type: "user",
      payload: { message: { content: `Message ${since + i + 1}` } },
    }));
    return route.fulfill({ json: { events, hasMore: since < 100 } });
  });
  await page.goto("/sessions/saved/terminal");
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  const newer = page.getByRole("button", { name: "Load newer messages" });
  await newer.scrollIntoViewIfNeeded();
  const last = page.getByText("Message 50", { exact: true });
  const place = await last.boundingBox();
  await newer.click();
  await expect(page.getByText("Message 100", { exact: true })).toBeAttached();
  expect(Math.abs(((await last.boundingBox())?.y ?? 0) - (place?.y ?? 0))).toBeLessThan(2);
});

test("Find in conversation reaches unloaded messages and closes at the same reading position", async ({
  page,
}) => {
  const term = "receipt reference";
  const target = entry(620, "Receipt reference #42");
  const calls = await history(page, (route, query) => {
    if (query.around === target.id) return send(route, [target, entry(619, "Before the invoice")]);
    if (query.before === 700) return send(route, [target]);
    return send(route, [], { scanned: 256, older: 700, head: 956 });
  });
  await page.route("**/api/sessions/saved/events?**", (route) => {
    const events = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      source: "transcript",
      timestamp,
      type: "user",
      payload: { message: { content: `Message ${i + 1}` } },
    }));
    return route.fulfill({ json: { events, hasMore: true } });
  });
  await page.goto("/sessions/saved/terminal");
  await expect(page.getByRole("button", { name: "Find in conversation" })).toHaveCount(0);
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  const reading = page.getByText("Message 28", { exact: true });
  await reading.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const place = await reading.boundingBox();
  await page.keyboard.press("Control+f");
  const find = page.getByRole("dialog", { name: "Find in conversation" });
  const search = find.getByRole("searchbox");
  await expect(search).toBeFocused();
  const close = find.getByRole("button", { name: "Close", exact: true });
  const box = await find.boundingBox();
  const button = await close.boundingBox();
  if (!(box && button)) throw new Error("Missing conversation search dialog");
  expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
  expect(button.y).toBeGreaterThanOrEqual(box.y);
  expect(calls).toEqual([]);
  await search.fill(term);
  await search.press("Enter");
  await expect(find.locator("mark")).toHaveText("Receipt reference");
  expect(calls).toContainEqual({ view: "logs", q: term, before: 700 });
  await expect(find.getByRole("link", { name: "Link to entry 620" })).toHaveAttribute(
    "href",
    "/sessions/saved/logs?entry=620"
  );
  const context = find.getByRole("button", { name: "Show in context" });
  await context.click();
  const nearby = page.getByRole("dialog", { name: "Message #620" });
  await expect(nearby.getByText("Before the invoice")).toBeVisible();
  await expect(page).toHaveURL(/\/sessions\/saved\/terminal$/);
  await page.keyboard.press("Escape");
  await expect(context).toBeFocused();
  await expect(search).toHaveValue(term);
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Find in conversation" })).toBeFocused();
  expect(Math.abs(((await reading.boundingBox())?.y ?? 0) - (place?.y ?? 0))).toBeLessThan(2);
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))
  ).not.toContain(term);

  await page.setViewportSize({ width: 320, height: 640 });
  const trigger = page.getByRole("button", { name: "Find in conversation" });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await trigger.click();
  await expect(search).toHaveValue("");
  await search.fill(term);
  await search.press("Enter");
  await expect(context).toBeInViewport();
  expect(await find.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await context.scrollIntoViewIfNeeded();
  await expect(context).toBeInViewport({ ratio: 1 });
  expect(await find.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await context.click();
  const neighbor = nearby.getByText("Before the invoice");
  await neighbor.scrollIntoViewIfNeeded();
  await expect(neighbor).toBeInViewport({ ratio: 1 });
  await nearby.getByRole("button", { name: "Back to results" }).click();
  await expect(context).toBeFocused();
  await close.click();
  await expect(find).toHaveCount(0);
});

test("Enter and Shift+Enter step through the shown results until the query changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const calls = await history(page, (route, query) => {
    const items =
      query.q === "item"
        ? Array.from({ length: 8 }, (_, i) => entry(8 - i, `Item ${8 - i}: ${"text ".repeat(25)}`))
        : [entry(20, "New phrase")];
    return send(route, items);
  });
  await page.goto("/sessions/saved/logs");
  const search = page.getByRole("searchbox", { name: "Search messages" });
  await search.fill("item");
  await search.press("Enter");
  const picked = page.locator('article[aria-current="true"]');
  await expect(picked).toHaveAttribute("data-row", "8");
  const initial = calls.length;
  await search.press("Shift+Enter");
  await expect(picked).toHaveAttribute("data-row", "1");
  await expect(picked).toBeInViewport();
  await expect(search).toBeFocused();
  await search.press("Enter");
  await expect(picked).toHaveAttribute("data-row", "8");
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(picked).toHaveAttribute("data-row", "7");
  await page.getByRole("button", { name: "Previous result" }).click();
  await expect(picked).toHaveAttribute("data-row", "8");
  expect(calls).toHaveLength(initial);
  expect(await page.evaluate(() => document.body.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await search.fill("phrase");
  await search.press("Enter");
  await expect(page.locator("mark")).toHaveText("phrase");
  await expect(page.getByRole("button", { name: "Next result" })).toHaveCount(0);
  expect(calls.at(-1)).toEqual({ view: "logs", q: "phrase" });
});

test("a finished conversation opens at its first message, and a message links to its entry", async ({
  page,
}) => {
  const asked: (string | null)[] = [];
  await page.route("**/api/sessions/saved/events?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    asked.push(params.get("since"));
    const message = (id: number, content: string) => ({
      id,
      source: "transcript",
      timestamp,
      type: "user",
      payload: { message: { content } },
    });
    const start = params.get("order") === "asc";
    const events = [start ? message(1, "First question") : message(900, "Last question")];
    return route.fulfill({ json: { events, hasMore: true } });
  });
  const calls = await history(page, (route, query) =>
    query.around ? send(route, [entry(1, "First question")]) : send(route, [])
  );
  await page.goto("/sessions/saved/terminal");
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page.getByText("First question")).toBeVisible();
  expect(asked).toEqual(["0"]);
  await page.getByRole("button", { name: "Go to the last message" }).click();
  await expect(page.getByText("Last question")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.getByTitle("Open in Logs").click();
  await expect(page).toHaveURL(/\/sessions\/saved\/logs\?entry=1$/);
  await expect(page.getByRole("dialog").getByText("First question")).toBeVisible();
  expect(calls).toContainEqual({ view: "logs", around: 1 });
  await page.getByRole("button", { name: "Back to results" }).click();
  await expect(page).toHaveURL(/\/logs$/);
});

test("the session menu offers the conversation as a file, with a warning", async ({ page }) => {
  await page.goto("/sessions");
  await page.getByRole("button", { name: "More actions for session saved" }).click();
  await page.getByRole("menuitem", { name: "Export conversation…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("passwords");
  for (const [name, format] of [
    ["Save Markdown", "md"],
    ["Save JSON", "json"],
  ])
    await expect(dialog.getByRole("link", { name })).toHaveAttribute(
      "href",
      `/api/sessions/saved/export?format=${format}`
    );
});

test("a stale search cannot replace newer results", async ({ page }) => {
  let delayed: Route | undefined;
  await history(page, async (route, query) => {
    if (query.q === "previous") {
      delayed = route;
      return;
    }
    return send(route, [entry(5, query.q || "Saved message")]);
  });
  await page.goto("/sessions/saved/logs");
  const search = page.getByRole("searchbox");
  await search.fill("previous");
  await search.press("Enter");
  await expect.poll(() => !!delayed).toBe(true);
  await search.fill("current");
  await search.press("Enter");
  await expect(page.locator("article")).toContainText("current");
  if (!delayed) throw new Error("Expected previous search");
  await send(delayed, [entry(2, "previous result")]);
  await expect(page.locator("article")).toHaveCount(1);
  await expect(page.locator("article")).toContainText("current");
});

test("a search reads on to the next match, shows its progress and can be stopped", async ({
  page,
}) => {
  const calls = await history(page, (route, query) => {
    if (!query.q) return send(route, [entry(1, "Visible")]);
    const before = query.before ?? 100;
    if (before === 90) return send(route, [entry(89, "needle")], { older: 89 });
    if (before === 80) return Promise.resolve();
    return send(route, [], { head: 100, scanned: 1000, older: before - 1 });
  });
  await page.goto("/sessions/saved/logs");
  const search = page.getByRole("searchbox");
  await search.fill("needle");
  await search.press("Enter");
  await expect(page.locator("article")).toContainText("needle");
  await page.getByRole("button", { name: "Search earlier" }).click();
  // Stop on the held request, after ten empty pages, one match and nine more empty pages.
  await expect.poll(() => calls.at(-1)?.before).toBe(80);
  await page.getByRole("button", { name: "Stop, 19,001 events searched" }).click();
  await expect(page.getByRole("button", { name: "Search earlier" })).toBeEnabled();
  expect(calls.at(-1)?.before).toBe(80);
  await expect(page.locator("article")).toHaveCount(1);
});
