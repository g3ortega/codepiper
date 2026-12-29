import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import type { Session } from "../src/types/api";

function session(id: string, minute: number, overrides: Partial<Session> = {}): Session {
  const time = new Date(Date.UTC(2026, 0, 10, 12, minute)).toISOString();
  return {
    id,
    provider: "codex",
    cwd: `/projects/${id}`,
    status: "RUNNING",
    createdAt: time,
    updatedAt: time,
    ...overrides,
  };
}

const saved = session("archive", 0, { status: "STOPPED" });
const approval = session("approval", 1, { provider: "claude-code", status: "NEEDS_PERMISSION" });
const question = session("question", 2, { status: "NEEDS_INPUT" });
const target = session("target", 3, {
  provider: "opencode",
  cwd: "/projects/cart/feature",
  tags: ["launch", "café"],
  metadata: { ui: { customName: "Basket totals" } },
});
const live = [
  approval,
  question,
  target,
  ...Array.from({ length: 6 }, (_, n) => session(`build-${n}`, n + 4)),
];

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

async function fixture(page: Page, sessions: Session[] = [...live, saved], signedIn = true) {
  let socket: WebSocketRoute;
  const input: string[] = [];
  let sessionRequests = 0;
  let holdPaste = false;
  let pasteReply: ((success: boolean) => void) | undefined;
  const dashboard = page.getByRole("heading", { name: "Dashboard" });
  const trigger = page.getByRole("button", { name: "Switch sessions", exact: true });
  const dialog = page.getByRole("dialog", { name: "Switch sessions" });
  const search = dialog.getByRole("textbox", { name: "Search live sessions" });
  const rows = dialog.getByRole("list", { name: "Live sessions" }).getByRole("listitem");

  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (/^pty_(input|paste|key)$/.test(frame.op)) {
        input.push(frame.key ?? frame.data ?? frame.op);
        if (holdPaste && frame.op === "pty_paste") {
          if (frame.chunkIndex === frame.chunkCount - 1) {
            pasteReply = (success) =>
              ws.send(
                JSON.stringify({
                  op: success ? "pty_paste_ack" : "pty_paste_error",
                  requestId: frame.requestId,
                  sessionId: frame.sessionId,
                })
              );
          }
          return;
        }
        ws.send(
          JSON.stringify({
            op: `${frame.op}_ack`,
            requestId: frame.requestId,
            sessionId: frame.sessionId,
          })
        );
      }
    });
  });
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/login") signedIn = true;
    if (path === "/api/auth/logout") signedIn = false;
    if (path === "/api/sessions") sessionRequests++;
    if (/\/(send|keys)$/.test(path)) input.push(path);
    const fixed: Record<string, unknown> = {
      "/api/auth/status": { authenticated: signedIn, setupRequired: false, mfaEnabled: true },
      "/api/auth/login": { ok: true },
      "/api/auth/logout": { ok: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/analytics/overview": { totalMessages: 0, totalTokens: 0 },
      "/api/sessions": { sessions },
      "/api/providers": { providers: [] },
      "/api/workspaces": { workspaces: [] },
      "/api/env-sets": { envSets: [] },
    };
    if (path in fixed) return route.fulfill({ json: fixed[path] });
    const id = path.split("/")[3];
    const current = sessions.find((row) => row.id === id);
    if (current) {
      if (path === `/api/sessions/${id}`) return route.fulfill({ json: { session: current } });
      if (path.endsWith("/git/status"))
        return route.fulfill({ json: { branch: "main", status: [] } });
      if (path.endsWith("/git/log")) return route.fulfill({ json: { log: [] } });
      if (path.endsWith("/git/branches"))
        return route.fulfill({ json: { branches: ["main"], currentBranch: "main" } });
      if (path.endsWith("/output")) return route.fulfill({ json: { output: "Demo" } });
      if (route.request().method() === "POST") return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: "Unavailable in fixture" } });
  });
  return {
    trigger,
    dialog,
    search,
    rows,
    dashboard,
    input,
    holdPaste: () => {
      holdPaste = true;
    },
    reply: (success: boolean) => {
      if (!pasteReply) throw new Error("Waiting for a complete paste");
      pasteReply(success);
      pasteReply = undefined;
    },
    requests: () => sessionRequests,
    send: (message: object) => socket.send(JSON.stringify({ topic: "sessions", ...message })),
    disconnect: () => socket.close(),
  };
}

test("sign-in gates the switcher, prioritizes waiting sessions, and restores keyboard focus", async ({
  page,
}) => {
  const view = await fixture(page, [...live, saved], false);
  await page.goto("/");
  await page.getByLabel("Password").fill("local fixture");
  await page.keyboard.press("Control+k");
  await expect(view.trigger).toHaveCount(0);
  await expect(view.dialog).toHaveCount(0);
  expect(view.requests()).toBe(0);
  await page.getByLabel("Authenticator Code").fill("123456");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(view.dashboard).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("link", { name: "Parallel sessions" })
  ).toHaveAttribute("href", "/parallel");
  await expect(
    page.getByRole("list", { name: "Session overview" }).getByRole("link").first()
  ).toContainText("Needs permission");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Sessions", exact: true })).toHaveText(/9/);
  await expect(nav.getByRole("link", { name: /approval/ })).toBeVisible();
  const opener = nav.getByRole("link", { name: "Dashboard" });
  await opener.focus();
  await page.keyboard.press("Control+k");
  await expect(view.search).toBeFocused();
  await expect(view.rows).toHaveCount(live.length);
  await expect(view.rows.first()).toContainText("Needs permission");
  await expect(view.rows.nth(1)).toContainText("Needs input");
  await expect(view.dialog).not.toContainText("archive");
  await expect(view.dialog.getByRole("link", { name: "Parallel sessions" })).toHaveAttribute(
    "href",
    "/parallel"
  );
  await page.keyboard.press("ArrowDown");
  await expect(view.rows.first().getByRole("link").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(view.rows.nth(1).getByRole("link").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await page.keyboard.press("Meta+k");
  await expect(view.search).toBeFocused();
  await view.search.fill("basket CART #cafe\u0301 OpenCode");
  await expect(view.rows).toHaveCount(1);
  await page.keyboard.press("Shift+Enter");
  await expect(page).toHaveURL(/\/sessions\/target\/git$/);
  await expect(view.dialog).toBeHidden();
  await expect(page.getByRole("tab", { name: "Git" })).toHaveAttribute("aria-selected", "true");
  await nav.getByRole("link", { name: "Sessions", exact: true }).click();
  const filter = page.getByRole("searchbox", { name: "Search sessions" });
  await filter.fill("basket");
  await page.keyboard.press("Control+k");
  await expect(view.dialog).toBeHidden();
  await expect(filter).toBeFocused();
});

test("an edit and a session jump share the same live session list without a WebSocket echo", async ({
  page,
}) => {
  const view = await fixture(page, [target]);
  await page.route("**/api/sessions/target/tags", (route) =>
    route.fulfill({ json: route.request().postDataJSON() })
  );
  await page.goto("/");
  await expect(page.getByRole("list", { name: "Session overview" })).toContainText("Basket totals");
  const before = view.requests();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Sessions", exact: true })
    .click();
  await page.getByRole("button", { name: /Edit tags for Basket/ }).click();
  const editor = page.getByRole("dialog", { name: "Edit session tags" });
  await editor.getByRole("button", { name: "Clear tags" }).focus();
  await page.keyboard.press("Control+k");
  await expect(view.dialog).toBeHidden();
  await editor.getByRole("textbox").fill("Tested");
  await editor.getByRole("button", { name: "Save tags" }).click();
  await expect(editor).toBeHidden();
  await view.trigger.click();
  await view.search.fill("#tested");
  await expect(view.rows.first()).toContainText("Basket totals");
  await page.keyboard.press("Enter");
  await expect(page.locator(".xterm")).toBeVisible();
  await view.trigger.click();
  await expect(view.rows.first()).toContainText("#tested");
  expect(view.requests()).toBe(before);
});

test("a parallel member links back to its original run even when its checkout path differs", async ({
  page,
}) => {
  const id = "8c520c65-91aa-44c5-a27b-adad9de9cc01";
  const label = "Contrast options";
  const repoRoot = "/projects/reader";
  const member = {
    ...target,
    metadata: {
      ...target.metadata,
      parallel: { id, label },
      worktree: { repoRoot },
      launch: { args: ["private-instruction"] },
    },
  };
  const view = await fixture(page, [member, question]);
  const baseCommit = "a".repeat(40);
  const group = {
    id,
    label,
    repoRoot,
    baseCommit,
    createdAt: target.createdAt,
    capturedAt: target.updatedAt,
    providers: [member.provider, question.provider],
    overlaps: [],
    members: [member, question].map((row, index) => ({
      ...row,
      index,
      branch: `choice-${index}`,
      head: baseCommit,
      files: [],
      untracked: [],
    })),
  };
  await page.route("**/api/parallel", (route) => route.fulfill({ json: { groups: [group] } }));
  await page.route(`**/api/parallel/${id}`, (route) => route.fulfill({ json: group }));
  await page.goto("/");
  await view.trigger.click();
  await view.search.fill("private-instruction");
  await expect(view.dialog).toContainText("No matching live sessions");
  await view.search.fill("reader contrast");
  await expect(view.rows).toHaveCount(1);
  const run = view.dialog.getByRole("link", { name: /Parallel run Contrast options/ });
  await expect(run).toHaveAttribute("href", `/parallel?run=${id}`);
  await run.click();
  await expect(view.dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: label })).toBeVisible();
  await expect(page.getByRole("article", { name: "Terminal A" })).toContainText("OpenCode");
});

test("project scope includes managed worktrees, keeps waits global and finds saved logs without restarting", async ({
  page,
}) => {
  const shop = "/work/shop";
  const worker = session("worker", 5, {
    cwd: "/scratch/slot-b",
    metadata: {
      worktree: { repoRoot: shop, branch: "fix/vat" },
      ui: { customName: "VAT receipts" },
    },
    tags: ["owner review"],
  });
  const past = session("past", 6, {
    cwd: shop,
    status: "STOPPED",
    provider: "claude-code",
    metadata: { ui: { customName: "Earlier receipts" } },
  });
  const view = await fixture(page, [
    { ...approval, cwd: "/personal/shop" },
    worker,
    session("main", 4, { cwd: shop }),
    past,
  ]);
  const writes: string[] = [];
  let historyReads = 0;
  await page.route("**/api/sessions/past/history", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON().view).toBe("logs");
    historyReads++;
    return route.fulfill({
      json:
        historyReads === 1
          ? { ok: true }
          : {
              entries: [
                {
                  id: 1,
                  timestamp: past.createdAt,
                  source: "transcript",
                  type: "assistant",
                  text: "Last receipt",
                  clippedStart: false,
                  clippedEnd: false,
                },
              ],
              head: 1,
              scanned: 1,
              older: null,
              newer: null,
            },
    });
  });
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (
      req.method() !== "GET" &&
      path.startsWith("/api/sessions/") &&
      path !== "/api/sessions/past/history"
    )
      writes.push(path);
  });
  await page.goto("/");
  await view.trigger.click();
  const project = view.dialog.getByRole("combobox", { name: "Project" });
  await expect(project.getByRole("option", { name: "/personal/shop" })).toHaveCount(1);
  const reads = view.requests();
  await project.selectOption(shop);
  await expect(view.rows).toHaveCount(2);
  await expect(view.dialog.getByRole("link", { name: /next waiting/ })).toHaveAttribute(
    "href",
    "/sessions/approval/terminal"
  );
  await view.search.fill('"VAT receipts" #"owner review" fix/vat');
  await expect(view.rows).toHaveCount(1);
  await expect(view.rows.first()).toContainText("fix/vat");
  await view.search.fill("earlier");
  await expect(view.rows).toHaveCount(0);
  await view.dialog.getByRole("checkbox", { name: "Include past" }).check();
  const saved = view.dialog.getByRole("list", { name: "All sessions" }).getByRole("listitem");
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("Stopped");
  await expect(saved.getByRole("button", { name: /^Pin/ })).toHaveCount(0);
  expect(view.requests()).toBe(reads);
  await view.dialog.getByRole("textbox", { name: "Search all sessions" }).press("Enter");
  await expect(page).toHaveURL(/\/sessions\/past\/logs$/);
  await expect(page.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("alert")).toContainText("Couldn’t load messages");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Last receipt")).toBeVisible();
  expect(historyReads).toBe(2);
  expect(writes).toEqual([]);
  expect(view.input).toEqual([]);
});

test("bounded switcher results can be expanded and traversed without capturing text navigation", async ({
  page,
}) => {
  const view = await fixture(
    page,
    Array.from({ length: 82 }, (_, i) => session(`live-${i}`, i, { cwd: "/project" }))
  );
  await page.goto("/");
  await view.trigger.click();
  await expect(view.rows).toHaveCount(40);
  await view.search.press("End");
  await expect(view.search).toBeFocused();
  await view.search.press("ArrowDown");
  await page.keyboard.press("End");
  await expect(view.rows.last().getByRole("link").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(view.dialog.getByRole("button", { name: "Show 40 more" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(view.rows).toHaveCount(80);
  await expect(view.rows.nth(40).getByRole("link").first()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(view.rows.first().getByRole("link").first()).toBeFocused();
  await view.search.fill("live-81");
  await expect(view.rows).toHaveCount(1);
  await view.search.clear();
  await expect(view.rows).toHaveCount(40);
});

test("Back returns to a filtered page and row without putting the query in storage or the address", async ({
  page,
}) => {
  const project = "/work/private-folder";
  const records = Array.from({ length: 19 }, (_, i) =>
    session(`record-${i}`, i, {
      cwd: project,
      metadata: { ui: { customName: `Release notes ${i}` } },
    })
  );
  await fixture(page, [...records, session("other", 99, { cwd: "/other/private-folder" })]);
  await page.goto("/sessions");
  const main = page.getByRole("main");
  const projectFilter = main.getByRole("combobox", { name: "Project" });
  await projectFilter.selectOption(project);
  const search = main.getByRole("searchbox", { name: "Search sessions" });
  await search.fill("release notes");
  await main.getByRole("button", { name: "Next page" }).click();
  const links = main.getByRole("list", { name: "Sessions" }).getByRole("link", { name: /^Open / });
  await expect(links).toHaveCount(4);
  await search.press("ArrowDown");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(links.nth(1)).toBeFocused();
  const selected = await links.nth(1).getAttribute("href");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${selected}/terminal$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/sessions$/);
  await expect(projectFilter).toHaveValue(project);
  await expect(search).toHaveValue("release notes");
  await expect(links).toHaveCount(4);
  await expect(links.nth(1)).toBeFocused();
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toMatch(/release notes|private-folder/i);
  await page.reload();
  await expect(search).toHaveValue("");
  await expect(projectFilter).toHaveValue("");
});

test("pins and ten-session recency are local IDs and survive reopening the dashboard", async ({
  page,
}) => {
  const { trigger, dialog, search, rows } = await fixture(page);
  await page.goto("/");
  await trigger.click();
  await dialog.getByRole("button", { name: /^Pin Basket/ }).click();
  await expect(rows.nth(2)).toContainText("Pinned");
  await search.fill("build-0");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/sessions\/build-0\/terminal$/);
  await expect(page.locator(".xterm")).toBeVisible();
  await page.goto("/");
  await trigger.click();
  await expect(rows.nth(2)).toContainText("Basket totals");
  await expect(rows.nth(3)).toContainText("Recently opened");
  await expect(rows.nth(3)).toContainText("build-0");
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("codepiper.session-navigation.v1") ?? "{}")
    )
  ).toEqual({ pinned: ["target"], recent: ["build-0"] });
  await dialog.getByRole("button", { name: /^Unpin Basket/ }).click();
  await expect(rows.nth(2)).toContainText("build-0");
  await dialog.getByRole("link", { name: /Git review for Basket/ }).click();
  await expect(page).toHaveURL(/\/sessions\/target\/git$/);
});

async function pasteIntoFocusedElement(page: Page, text: string, pressEnter: boolean) {
  await page.evaluate(
    ({ text, pressEnter }) => {
      const target = document.activeElement;
      if (!target) throw new Error("Expected a focused paste target");
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      // Firefox discards clipboardData supplied to the synthetic event constructor.
      if (event.clipboardData?.getData("text/plain") !== text)
        Object.defineProperty(event, "clipboardData", { value: clipboardData });
      target.dispatchEvent(event);
      if (pressEnter) {
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            bubbles: true,
            cancelable: true,
          })
        );
      }
    },
    { text, pressEnter }
  );
}

test("waiting jump cycles and dialog navigation never sends keystrokes to tmux", async ({
  page,
  browserName,
}) => {
  const { trigger, dialog, search, input } = await fixture(page);
  await page.goto("/");
  const next = page.getByRole("banner").getByRole("link", { name: /next waiting/ });
  await next.click();
  await expect(page).toHaveURL(/\/sessions\/approval\/terminal$/);
  await next.click();
  await expect(page).toHaveURL(/\/sessions\/question\/terminal$/);
  await expect(next).toHaveAttribute("href", "/sessions/approval/terminal");
  const terminal = page.locator(".xterm-helper-textarea");
  await terminal.focus();
  await page.keyboard.press("Control+k");
  await expect.poll(() => input).toEqual(["ctrl+k"]);
  await expect(dialog).toBeHidden();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await search.pressSequentially("question");
  await page.keyboard.press("ArrowLeft");
  await expect(search).toBeFocused();
  expect(await search.evaluate((input) => (input as HTMLInputElement).selectionStart)).toBe(7);
  await page.keyboard.press("ArrowDown");
  const git = dialog.getByRole("link", { name: /^Git review for question/ });
  const pin = dialog.getByRole("button", { name: /^Pin question/ });
  await page.keyboard.press("ArrowRight");
  await expect(git).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(pin).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(git).toBeFocused();
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(tab);
  await expect(pin).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: /^Unpin question/ })).toBeFocused();
  await pasteIntoFocusedElement(page, "Do not send", false);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await terminal.focus();
  await page.keyboard.press("z");
  await expect.poll(() => input).toEqual(["ctrl+k", "z"]);
});

for (const outcome of ["ack", "error", "disconnect"] as const) {
  test(`terminal waits for the final paste receipt before Enter · ${outcome}`, async ({ page }) => {
    const view = await fixture(page);
    view.holdPaste();
    await page.goto("/sessions/target/terminal");
    const terminal = page.locator(".xterm-helper-textarea");
    await terminal.focus();
    const data = `${"a".repeat(8191)}🫒 refunded`;
    await pasteIntoFocusedElement(page, data, true);
    await expect.poll(() => view.input.length).toBe(2);
    expect(view.input.join("")).toBe(data);
    if (outcome === "disconnect") await view.disconnect();
    else view.reply(outcome === "ack");
    if (outcome === "ack") {
      await expect.poll(() => view.input.slice(2)).toEqual(["enter"]);
    } else {
      await expect(page.getByText(/some input could not be confirmed/i)).toBeVisible();
      expect(view.input).toHaveLength(2);
      if (outcome === "error") {
        await page.keyboard.press("r");
        await expect.poll(() => view.input.slice(2)).toEqual(["r"]);
      }
    }
  });
}

test("live search recovers from errors, empty states, status changes, deletion and reconnect", async ({
  page,
}) => {
  const sessions: Session[] = [saved];
  const view = await fixture(page, sessions);
  let failing = true;
  await page.route("**/api/sessions", (route) =>
    failing ? route.fulfill({ status: 503, json: {} }) : route.fallback()
  );
  await page.goto("/");
  await view.trigger.click();
  await expect(view.dialog.getByRole("alert")).toContainText("Couldn’t load");
  failing = false;
  await view.dialog.getByRole("button", { name: "Try again" }).click();
  await expect(view.dialog).toContainText("No live sessions");
  await view.search.fill("new-tag");
  view.send({ type: "session_created", session: target });
  await expect(view.dialog).toContainText("No matching live sessions");
  view.send({ type: "session_tags_updated", sessionId: target.id, tags: ["new-tag"] });
  await expect(view.rows).toHaveCount(1);
  view.send({ type: "session_updated", session: { ...target, status: "NEEDS_INPUT" } });
  await expect(view.rows.first()).toContainText("Needs input");
  await expect(view.rows.first()).toContainText("#new-tag");
  view.send({ type: "session_updated", session: { ...target, status: "STOPPED" } });
  await expect(view.dialog).toContainText("No live sessions");
  view.send({ type: "session_created", session: approval });
  await view.dialog.getByRole("button", { name: "Clear search" }).click();
  await expect(view.search).toBeFocused();
  await expect(view.rows).toHaveCount(1);
  view.send({ type: "session_deleted", sessionId: approval.id });
  await expect(view.rows).toHaveCount(0);
  sessions.push(question);
  await view.disconnect();
  await expect(view.rows.first()).toContainText("Needs input");
});

test("a late HTTP snapshot cannot erase a newer WebSocket event", async ({ page }) => {
  const view = await fixture(page, [target]);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/sessions", async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto("/");
  await view.trigger.click();
  await expect(view.dialog).toContainText("Loading sessions");
  view.send({ type: "session_tags_updated", sessionId: target.id, tags: ["fresh"] });
  view.send({ type: "session_created", session: approval });
  await expect(view.rows.first()).toContainText("Needs permission");
  release();
  await expect(view.rows).toHaveCount(2);
  await expect(view.rows.last()).toContainText("#fresh");
});

test("pins degrade to temporary state when browser storage is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "codepiper.session-navigation.v1")
        throw new DOMException("Unavailable", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  const view = await fixture(page);
  await page.goto("/");
  await view.trigger.click();
  await view.dialog.getByRole("button", { name: /^Pin Basket/ }).click();
  await expect(view.dialog).toContainText("Browser storage unavailable");
  await page.keyboard.press("Escape");
  await view.trigger.click();
  await expect(view.rows.nth(2)).toContainText("Basket totals");
  await expect(view.dialog.getByRole("button", { name: /^Unpin Basket/ })).toBeVisible();
});

test.describe("phone session switching", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });
  test("project and a result fit above the bottom bar before opening more filters", async ({
    page,
  }) => {
    const view = await fixture(page, [
      { ...approval, cwd: "/one/cart" },
      { ...target, cwd: "/two/cart" },
    ]);
    await page.goto("/sessions");
    const main = page.getByRole("main");
    const project = main.getByRole("combobox", { name: "Project" });
    await expect(project).toBeInViewport({ ratio: 1 });
    const first = main.getByRole("link", { name: /^Open / }).first();
    const hit = await first.boundingBox();
    const bar = await page.getByRole("navigation", { name: "Primary" }).boundingBox();
    if (!(hit && bar)) throw new Error("Missing session or bottom bar");
    expect(hit.y + hit.height).toBeLessThanOrEqual(bar.y);
    await project.selectOption("/two/cart");
    await expect(first).toContainText("Basket totals");
    view.send({ type: "session_deleted", sessionId: target.id });
    await expect(main.getByText(/No sessions match/)).toBeVisible();
    await expect(project).toHaveValue("/two/cart");
    await main.getByRole("button", { name: "Show all sessions" }).tap();
    await expect(first).toContainText("cart");
    await expect(main.getByRole("combobox", { name: "Project" })).toHaveCount(0);
    await main.getByRole("button", { name: "Filters", exact: true }).tap();
    await expect(main.getByLabel("Kept only")).toBeVisible();
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test("keeps the switcher reachable from a session, through magnification and dismissal", async ({
    page,
  }) => {
    const { trigger, dialog, search, rows } = await fixture(page);
    await page.goto("/sessions/target/terminal");
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(trigger).toBeInViewport({ ratio: 1 });
    expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await trigger.tap();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(search).not.toBeFocused();
    const title = await dialog.getByRole("heading", { name: "Switch sessions" }).boundingBox();
    const close = await dialog.getByRole("button", { name: "Close switcher" }).boundingBox();
    if (!(title && close)) throw new Error("Switcher header is missing");
    expect(title.y).toBeGreaterThanOrEqual(close.y);
    expect(title.y + title.height).toBeLessThanOrEqual(close.y + close.height);
    await search.tap();
    await search.fill("basket");
    await expect(rows).toHaveCount(1);
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await dialog.getByRole("button", { name: "Close switcher" }).tap();
    await expect(trigger).toBeFocused();
    await trigger.tap();
    await dialog.getByRole("link", { name: /next waiting/ }).tap();
    await expect(page).toHaveURL(/\/sessions\/approval\/terminal$/);
  });

  test("More offers the switcher with an empty list and a path to saved sessions", async ({
    page,
  }) => {
    const { dialog } = await fixture(page, [saved]);
    await page.goto("/");
    const more = page.getByRole("button", { name: "More" });
    await more.tap();
    await page.getByRole("menuitem", { name: "Switch sessions" }).tap();
    await expect(dialog).toContainText("No live sessions");
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await more.tap();
    await page.getByRole("menuitem", { name: "Switch sessions" }).tap();
    await dialog.getByRole("link", { name: "All sessions" }).tap();
    await expect(page).toHaveURL(/\/sessions$/);
  });
});
