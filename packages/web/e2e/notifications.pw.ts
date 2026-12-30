import { mkdir } from "node:fs/promises";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import type { SessionNotificationRecord } from "../src/types/api";

function alertFor(
  id: number,
  provider: string,
  sessionLabel: string,
  eventType: string,
  title: string,
  details = {}
): SessionNotificationRecord {
  return {
    id,
    provider,
    eventType,
    title,
    sessionId: `session-${id}`,
    sourceEventId: null,
    body: null,
    payload: { sessionLabel, ...details },
    createdAt: new Date(Date.now() - 60_000 * (8 - id)).toISOString(),
    readAt: null,
    readSource: null,
  };
}

async function inbox(page: Page) {
  const rows = [
    alertFor(7, "claude-code", "Checkout", "session.permission_required", "Permission required"),
    alertFor(6, "opencode", "Search filters", "session.crashed", "Session crashed", {
      exitCode: 1,
    }),
    alertFor(5, "codex", "Order history", "session.crashed", "Session crashed", { exitCode: 2 }),
    alertFor(4, "claude-code", "Receipts", "session.turn_failed", "Turn failed", {
      error: "rate_limit",
    }),
    alertFor(3, "claude-code", "Import", "session.turn_completed", "Turn completed"),
    alertFor(2, "claude-code", "Account", "session.input_required", "Input required"),
    alertFor(
      1,
      "claude-code",
      `branch-${"a".repeat(120)}`,
      "session.input_required",
      "Input required"
    ),
  ];
  rows[3].readAt = rows[3].createdAt;
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => {
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.op === "subscribe" && frame.topic === "notifications") socket = ws;
    });
  });
  const writes: string[] = [];
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const reply = (json: unknown) => route.fulfill({ json });
    if (request.method() === "POST") writes.push(pathname);
    switch (pathname) {
      case "/api/auth/status":
        return reply({ authenticated: true, mfaEnabled: true, setupRequired: false });
      case "/api/settings/daemon":
        return reply({
          settings: { notificationsEnabled: true, notificationSoundsEnabled: false },
        });
      case "/api/sessions":
        return reply({ sessions: [] });
      case "/api/providers":
        return reply({ providers: [] });
      case "/api/workspaces":
        return reply({ workspaces: [] });
      case "/api/parallel":
        return reply({ groups: [] });
      case "/api/notifications/counts":
        return reply({
          counts: { totalUnread: rows.filter((row) => !row.readAt).length, bySession: {} },
        });
      case "/api/notifications": {
        const before = Number(searchParams.get("before")) || Infinity;
        const unread = searchParams.get("unreadOnly") === "true";
        return reply({
          notifications: rows
            .filter((item) => item.id < before && !(unread && item.readAt))
            .slice(0, Number(searchParams.get("limit"))),
        });
      }
      case "/api/notifications/read":
        for (const row of rows) row.readAt ??= new Date().toISOString();
        return reply({ success: true, updated: rows.length });
      default:
        return route.fulfill({ status: 404, json: {} });
    }
  });
  const bell = page.getByRole("button", { name: /^Notifications/ });
  const dialog = page.getByRole("dialog", { name: "Notifications" });
  await page.goto("/");
  await expect(bell).toHaveAccessibleName("Notifications, 6 unread");
  await expect.poll(() => !!socket).toBe(true);
  return {
    bell,
    dialog,
    writes,
    counts(totalUnread: number) {
      socket?.send(
        JSON.stringify({
          topic: "notifications",
          type: "notification_counts_updated",
          data: { totalUnread, bySession: {} },
        })
      );
    },
    send(item: SessionNotificationRecord) {
      socket?.send(
        JSON.stringify({ topic: "notifications", type: "notification_created", data: item })
      );
    },
  };
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

async function capture(page: Page, name: string) {
  const directory = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

test("notification inbox at 320px shows all three local marks, full counts and failure details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { bell, dialog } = await inbox(page);
  await bell.click();
  const close = dialog.getByRole("button", { name: "Close notification inbox" });
  await expect(close).toBeFocused();
  const heading = dialog.getByRole("heading");
  await expect(heading).toContainText("6");
  const title = await heading.getByText("Notifications", { exact: true }).boundingBox();
  const count = await heading.getByText("6", { exact: true }).boundingBox();
  expect(title && count && count.x >= title.x + title.width).toBe(true);
  const items = dialog.getByRole("link");
  await expect(items).toHaveCount(5);
  for (const [name, file] of [
    ["Claude Code", "claude"],
    ["OpenCode", "opencode"],
    ["Codex", "codex"],
  ]) {
    const logo = items.filter({ hasText: name }).first().locator("img");
    await expect(logo).toBeInViewport();
    await expect(logo).toHaveAttribute("alt", "");
    await expect
      .poll(() =>
        logo.evaluate((image: HTMLImageElement) => {
          const url = new URL(image.currentSrc);
          return image.complete && image.naturalWidth > 0 && url.origin === location.origin
            ? url.pathname
            : "";
        })
      )
      .toMatch(new RegExp(`/${file}[-.].*svg$`));
  }
  expect((await items.first().innerText()).match(/Checkout/g)).toHaveLength(1);
  await expect(items.nth(1)).toContainText("Exit code 1");
  await expect(items.nth(3)).toContainText("API error · rate limit");
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1
  );
  await capture(page, "notification-inbox-phone");
  await dialog.getByRole("button", { name: "Load more" }).click();
  await expect(items).toHaveCount(7);
  expect(
    await items.last().evaluate((node) => node.scrollWidth - node.clientWidth)
  ).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(bell).toBeFocused();
});

test("a slow All response cannot replace Unread and bulk read works without a socket echo", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const { dialog, bell, writes } = await inbox(page);
  const held = Promise.withResolvers<void>();
  await page.route("**/api/notifications?unreadOnly=false*", async (route) => {
    await held.promise;
    await route.fulfill({ json: { notifications: [] } });
  });
  const first = page.waitForRequest("**/api/notifications?unreadOnly=false*");
  await bell.click();
  await first;
  const unread = dialog.getByRole("button", { name: "Unread", exact: true });
  await unread.click();
  await expect(unread).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("link")).toHaveCount(5);
  held.resolve();
  await expect(dialog).toHaveCSS("color-scheme", "dark");
  await expect(dialog).toBeInViewport({ ratio: 0.99 });
  for (const provider of ["OpenCode", "Codex", "Claude Code"]) {
    await expect(dialog.getByText(provider, { exact: true }).first()).toBeInViewport();
  }
  await capture(page, "notification-inbox-desktop");
  await dialog.getByRole("button", { name: "Load more" }).click();
  await expect(dialog.getByRole("link")).toHaveCount(6);
  await expect(dialog.getByText(/Receipts/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Mark all read" }).click();
  await expect(dialog.getByText("No unread notifications.")).toBeVisible();
  await dialog.getByRole("button", { name: "Unread", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close notification inbox" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bell).toHaveAccessibleName("Notifications");
  expect(writes).toEqual(["/api/notifications/read"]);
});

test("a live alert keeps its provider and opens its terminal without waiting for a read receipt", async ({
  page,
}) => {
  const { dialog, bell, send } = await inbox(page);
  const incoming = alertFor(
    8,
    "opencode",
    "Resolve conflicts",
    "session.crashed",
    "Session crashed",
    { exitCode: 1 }
  );
  send(incoming);
  const toast = page.getByRole("article").filter({ hasText: "Resolve conflicts" });
  await expect(toast).toContainText("OpenCode");
  await expect(toast.locator("img")).toBeVisible();
  await toast.getByRole("button", { name: "Dismiss notification" }).click();
  const held = Promise.withResolvers<void>();
  await page.route("**/api/notifications?unreadOnly=false*", async (route) => {
    await held.promise;
    await route.fallback();
  });
  const initial = page.waitForRequest("**/api/notifications?unreadOnly=false*");
  await bell.click();
  await initial;
  send(incoming);
  send(incoming);
  const newest = dialog.getByRole("link", { name: /Resolve conflicts/ });
  await expect(newest).toHaveCount(1);
  held.resolve();
  await expect(dialog.getByRole("link")).toHaveCount(6);
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/notifications/8/read", async (route) => {
    await pending.promise;
    await route.fulfill({ json: { success: true, changed: true } });
  });
  const read = page.waitForRequest("**/api/notifications/8/read");
  await newest.click();
  expect((await read).postDataJSON()).toEqual({ readSource: "click" });
  await expect(page).toHaveURL(/\/sessions\/session-8\/terminal$/);
  await expect(toast).toHaveCount(0);
  pending.resolve();
});

test("a live unread count wins over a late response and a failed second page can be retried", async ({
  page,
}) => {
  const { bell, dialog, counts } = await inbox(page);
  const opened = Promise.withResolvers<void>();
  await page.route("**/api/notifications/counts", async (route) => {
    await opened.promise;
    await route.fulfill({ json: { counts: { totalUnread: 6, bySession: {} } } });
  });
  const start = page.waitForRequest("**/api/notifications/counts");
  await bell.click();
  await start;
  counts(5);
  const heading = dialog.getByRole("heading");
  await expect(heading).toContainText("5");
  const done = page.waitForResponse("**/api/notifications/counts");
  opened.resolve();
  await done;
  await page.route(
    "**/api/notifications?*before=3*",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 }
  );
  await dialog.getByRole("button", { name: "Load more" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t load notifications.");
  await expect(dialog.getByRole("link")).toHaveCount(5);
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("link")).toHaveCount(7);
  await expect(heading).toContainText("5");
});
