import type { ParallelGroup } from "@codepiper/core/src/parallel";
import type { SessionLaunch } from "@codepiper/core/src/sessionLaunch";
import { expect, type Page, test } from "@playwright/test";

const launchId = "af691cf5-2106-4cf4-86e5-4e40bedcec0e";
const sessionId = "ce8f1ed5-168b-482a-b67c-e2c142cdcf38";
const runId = "c97e4336-55fd-414c-8a6d-6bc5239336b6";
const pendingKey = "codepiper.pending-session.v1";
const lookup = `/api/session-launches/${launchId}`;
const terminal = `/sessions/${sessionId}/terminal`;
const comparison = `/parallel?run=${runId}`;

function group(reference: string, id: string): ParallelGroup {
  return {
    id,
    launchId: reference,
    label: "Receipt rounding",
    repoRoot: "/projects/store",
    createdAt: "2026-12-01T01:00:00Z",
    baseCommit: "a".repeat(40),
    providers: ["codex", "opencode"],
    members: [],
  };
}

async function openFinder(page: Page, pending?: string) {
  const server = {
    launch: { state: "registered", launchId, sessionId } as SessionLaunch | null,
    groups: [group(crypto.randomUUID(), crypto.randomUUID()), group(launchId, runId)],
    reads: [] as string[],
    writes: [] as string[],
  };
  if (pending) {
    await page.addInitScript(([key, id]) => sessionStorage.setItem(key, id), [pendingKey, pending]);
  }
  await page.route("https://**", (route) => route.abort());
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET") server.writes.push(pathname);
    if (pending && pathname === `/api/session-launches/${pending}`)
      return route.fulfill({ json: { launch: { state: "starting", launchId: pending } } });
    if (pathname.startsWith("/api/session-launches/") || pathname === "/api/parallel")
      server.reads.push(pathname);
    const replies: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [] },
      "/api/parallel": { groups: server.groups },
      [lookup]: { launch: server.launch },
    };
    if (pathname === lookup && !server.launch) return route.fulfill({ status: 503, json: {} });
    return pathname in replies
      ? route.fulfill({ json: replies[pathname] })
      : route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/sessions");
  const open = page.getByRole("button", { name: "Find launch", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Find a launch" });
  const input = dialog.getByLabel("Launch reference");
  const submit = dialog.getByRole("button", { name: "Check reference" });
  const results = dialog.getByRole("region", { name: "Launch results" });
  return {
    open,
    dialog,
    input,
    submit,
    results,
    server,
    session: dialog.getByRole("link", { name: "Open session" }),
    run: dialog.getByRole("link", { name: "Review run" }),
    async check(id = launchId) {
      if ((await input.inputValue()) !== id) await input.fill(id);
      const done = page.waitForResponse(`**/api/session-launches/${id.trim().toLowerCase()}`);
      await submit.click();
      await done;
      await expect(results).toBeVisible();
      await expect(submit).toBeEnabled();
    },
  };
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

test("a saved reference can match both kinds of launch without replacing a pending attempt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const pending = crypto.randomUUID();
  const view = await openFinder(page, pending);
  await view.input.fill(launchId.replace("-4cf4-", "-1cf4-"));
  await expect(view.submit).toBeDisabled();
  await view.input.press("Enter");
  const pasted = `  ${launchId.toUpperCase()}  `;
  await view.input.fill(pasted);
  await expect(view.submit).toBeEnabled();
  expect(view.server.reads).toEqual([]);
  const fits = await view.input.evaluate(
    (field) =>
      field.scrollWidth <= field.clientWidth + 1 && field.scrollHeight <= field.clientHeight + 1
  );
  expect(fits, "The whole reference should be visible on a phone").toBe(true);
  await view.input.press("Enter");
  await expect(view.input).toHaveValue(pasted);
  await expect(view.session).toHaveAttribute("href", terminal);
  await expect(view.run).toHaveAttribute("href", comparison);
  expect(view.server.reads.sort()).toEqual(["/api/parallel", lookup]);
  expect(await view.dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
    1
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page).toHaveURL("/sessions");
  expect(await page.evaluate((key) => sessionStorage.getItem(key), pendingKey)).toBe(pending);
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).toLowerCase())
  ).not.toContain(launchId);
  await view.input.fill(pending);
  await expect(view.results).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(view.dialog).toBeHidden();
  await view.open.click();
  await expect(view.input).toHaveValue("");
  await expect(view.results).toBeHidden();
  expect(view.server.writes).toEqual([]);
});

test("a missing or uncertain receipt never borrows another session or a similarly named run", async ({
  page,
}) => {
  const view = await openFinder(page);
  view.server.groups.pop();
  for (const state of ["starting", "interrupted", "failed"] as const) {
    view.server.launch = { state, launchId };
    await view.check();
    await expect(view.session).toHaveCount(0);
    await expect(view.run).toHaveCount(0);
  }
  view.server.launch = { state: "registered", launchId: crypto.randomUUID(), sessionId };
  await view.check();
  await expect(view.session).toHaveCount(0);
  await view.check(crypto.randomUUID());
  await expect(view.session).toHaveCount(0);
  await expect(view.run).toHaveCount(0);
  expect(view.server.writes).toEqual([]);
});

test("either lookup can succeed independently and retry replaces the previous result", async ({
  page,
}) => {
  const view = await openFinder(page);
  view.server.launch = null;
  await view.check();
  await expect(view.run).toHaveAttribute("href", comparison);
  await expect(view.session).toHaveCount(0);
  view.server.launch = { state: "registered", launchId, sessionId };
  view.server.groups.push(group(launchId, crypto.randomUUID()));
  await view.check();
  await expect(view.run).toHaveCount(0);
  await expect(view.session).toHaveAttribute("href", terminal);
  await page.route("**/api/parallel", (route) => route.fulfill({ status: 503, json: {} }));
  await view.check();
  await expect(view.session).toHaveAttribute("href", terminal);
  await expect(view.run).toHaveCount(0);
  expect(view.server.writes).toEqual([]);
});

test("editing a pending reference keeps a late reply from replacing the new match", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    Object.defineProperty(window, "fetch", {
      value: (url: RequestInfo | URL, init: RequestInit) =>
        fetch(
          url,
          String(url).includes("/session-launches/") ? { ...init, signal: undefined } : init
        ),
    });
  });
  const view = await openFinder(page);
  const previous = crypto.randomUUID();
  const oldLookup = `**/api/session-launches/${previous}`;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(oldLookup, async (route) => {
    await hold;
    await route.fulfill({
      json: { launch: { state: "registered", launchId: previous, sessionId: crypto.randomUUID() } },
    });
  });
  const started = page.waitForRequest(oldLookup);
  await view.input.fill(previous);
  await view.submit.click();
  await started;
  try {
    await view.check();
    await expect(view.session).toHaveAttribute("href", terminal);
    const stale = page.waitForResponse(oldLookup);
    release();
    await (await stale).finished();
  } finally {
    release();
  }
  await expect(view.run).toHaveAttribute("href", comparison);
  await expect(view.session).toHaveAttribute("href", terminal);
  expect(view.server.writes).toEqual([]);
});
