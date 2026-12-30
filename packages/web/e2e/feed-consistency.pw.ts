import type { ParallelComparison } from "@codepiper/core/src/parallel";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";

const id = "56fa0957-71d3-428e-8cf1-197ed8657f0d";
const other = "d8d153f7-0ba6-4a6b-9328-36b362756312";
const date = "2026-01-15T12:00:00Z";

function comparison(runId: string, label: string): ParallelComparison {
  const providers: ParallelComparison["providers"] = ["opencode", "codex"];
  return {
    id: runId,
    label,
    repoRoot: "/example",
    providers,
    baseCommit: "e".repeat(40),
    createdAt: date,
    capturedAt: date,
    members: providers.map((provider, index) => ({
      id: `${runId}-${index}`,
      provider,
      index,
      status: "RUNNING",
      cwd: `/example/${runId}/${index}`,
      branch: `candidate-${index}`,
      files: [],
      untracked: [],
    })),
    overlaps: [],
  };
}

async function fixture(page: Page, withWorker = false) {
  const run = comparison(id, "Original run");
  const next = comparison(other, "Other run");
  const sessions = run.members.map(({ id, provider, status, cwd }) => ({
    id,
    provider,
    status,
    cwd,
    createdAt: date,
    updatedAt: date,
  }));
  let socket: WebSocketRoute;
  const state = {
    run,
    sessions,
    authenticated: true,
    opened: 0,
    drop: () => socket.close(),
    failedList: false,
    detailError: 0,
    listReads: 0,
    send: (event: object) => socket.send(JSON.stringify({ topic: "sessions", ...event })),
  };
  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
    state.opened++;
  });
  await page.route("https://**", (route) => route.abort());
  const api = (pathname: string) => {
    const reply = (json: unknown, status = 200) => ({ json, status });
    if (pathname === "/api/auth/status")
      return reply({ authenticated: state.authenticated, setupRequired: false, mfaEnabled: true });
    if (pathname === "/api/settings/daemon") return reply({ settings: {} });
    if (pathname === "/api/notifications/counts")
      return reply({ counts: { totalUnread: 0, bySession: {} } });
    if (pathname === "/api/providers") return reply({ providers: [] });
    if (pathname === "/api/analytics/overview") return reply({ totalMessages: 0, totalTokens: 0 });
    if (pathname === "/api/sessions") {
      state.listReads++;
      return state.failedList ? reply({ error: "List unavailable" }, 503) : reply({ sessions });
    }
    if (pathname === `/api/sessions/${sessions[0].id}`) return reply({ session: sessions[0] });
    if (pathname.endsWith("/git/status"))
      return reply({
        branch: "main",
        head: run.baseCommit,
        status: [
          {
            path: "note.txt",
            indexStatus: "?",
            workTreeStatus: "?",
            isRenamed: false,
            isUntracked: true,
          },
        ],
      });
    if (pathname.endsWith("/git/branches"))
      return reply({ branches: ["main"], currentBranch: "main" });
    if (pathname.endsWith("/git/log")) return reply({ log: [] });
    if (pathname.endsWith("/git/file")) return reply({ content: "example\n" });
    if (pathname === "/api/parallel") return reply({ groups: [run, next] });
    if (pathname === `/api/parallel/${id}` || pathname === `/api/parallel/${other}`) {
      if (state.detailError) return reply({ error: "Cannot read this run." }, state.detailError);
      return reply(pathname.endsWith(id) ? run : next);
    }
    return reply({ error: "No matching fixture" }, 404);
  };
  if (withWorker) {
    // A controlling worker can receive WebKit requests before Playwright routing.
    await page.exposeFunction("fixtureApi", api);
    await page.addInitScript(() => {
      const { fixtureApi } = window as Window &
        typeof globalThis & {
          fixtureApi: (path: string) => Promise<{ json: unknown; status: number }>;
        };
      const browser: Window = window;
      const request = browser.fetch.bind(browser);
      browser.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
          return request(input, init);
        const { json, status } = await fixtureApi(url.pathname);
        return Response.json(json, { status });
      };
    });
  } else {
    await page.route("**/api/**", (route) =>
      route.fulfill(api(new URL(route.request().url()).pathname))
    );
  }
  return state;
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function holdNext(page: Page, url: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    url,
    async (route) => {
      await gate;
      return route.fallback();
    },
    { times: 1 }
  );
  return { release, started: page.waitForRequest(url) };
}

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]));

test("a direct-link review survives a failed session list and an in-flight retry", async ({
  page,
}) => {
  const state = await fixture(page);
  state.failedList = true;
  await page.goto(`/sessions/${state.sessions[0].id}/git`);
  await button(page, "Untracked note.txt").click();
  await button(page, "Mark reviewed").click();
  await button(page, "Add note").click();
  await page.getByLabel("Feedback for the agent").fill("Check the handling of empty files.");
  await button(page, "Save note").click();
  await button(page, "Add note").click();
  await page.getByLabel("Feedback for the agent").fill("Keep this private draft.");
  await button(page, "Pause").click();

  await button(page, "Switch sessions").click();
  const retry = page.getByRole("dialog").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  const pending = await holdNext(page, "**/api/sessions");
  await retry.click();
  await pending.started;
  await page.keyboard.press("Escape");
  await expect(button(page, "Resume draft")).toBeVisible();
  state.failedList = false;
  pending.release();
  await button(page, "Switch sessions").click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("link", { name: /Git review for/ })
      .first()
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "Notes (1)")).toBeVisible();
  await expect(page.getByText("1 of 1 reviewed")).toBeVisible();
  await button(page, "Resume draft").click();
  await expect(page.getByLabel("Feedback for the agent")).toHaveValue("Keep this private draft.");
});

test.describe("dashboard updates", () => {
  test.use({ serviceWorkers: "allow" });

  test("activating a new worker keeps a Git review until an explicit reload", async ({ page }) => {
    const state = await fixture(page, true);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/sessions/${state.sessions[0].id}/git`);
    const controller = () => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    expect(await controller()).toMatch(/\/sw\.js\?v=/);
    const update = page.getByRole("region", { name: "Dashboard update" });
    await expect(update).toBeHidden();
    await button(page, "Untracked note.txt").click();
    await button(page, "Add note").click();
    const draft = page.getByLabel("Feedback for the agent");
    await draft.fill("Please test empty files.");
    await button(page, "Pause").click();
    const original = await page.evaluate(() => performance.timeOrigin);
    for (const version of ["next", "next-again"]) {
      await page.evaluate(async (suffix) => {
        await navigator.serviceWorker.register(`/sw.js?v=${suffix}`);
      }, version);
      await expect.poll(controller).toContain(`/sw.js?v=${version}`);
      await expect(update).toBeVisible();
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(original);
      await expect(button(page, "Resume draft")).toBeVisible();
      await expect(update).toContainText("clears drafts");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true
      );
      if (version === "next") {
        await button(page, "Later").click();
        await expect(update).toBeHidden();
        await button(page, "Resume draft").click();
        await expect(draft).toHaveValue("Please test empty files.");
        await button(page, "Pause").click();
      }
    }
    await Promise.all([page.waitForEvent("load"), button(page, "Reload dashboard").click()]);
    await button(page, "Untracked note.txt").click();
    await expect(button(page, "Add note")).toBeVisible();
    await expect(button(page, "Resume draft")).toBeHidden();
    await expect(update).toBeHidden();
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(original);
  });
});

test("a fresh comparison beats cached sessions and newer socket events survive late reads", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(`/parallel?run=${id}`);
  const first = page.getByRole("article", { name: "Terminal A" });
  const second = page.getByRole("article", { name: "Terminal B" });
  const selected = page.getByLabel("Run history").locator("option:checked");
  const refresh = button(page, "Refresh");
  await expect(first).toContainText("Running");
  await expect(selected).toContainText("2 of 2 live");
  const reads = state.listReads;
  for (const member of state.run.members) member.status = "STOPPED";
  await refresh.click();
  await expect.poll(() => state.listReads).toBeGreaterThan(reads);
  await expect(first.getByRole("link", { name: "History" })).toBeVisible();
  await expect(selected).toContainText("Stopped");

  const list = await holdNext(page, "**/api/sessions");
  const detail = await holdNext(page, `**/api/parallel/${id}`);
  await refresh.click();
  await Promise.all([list.started, detail.started]);
  state.send({ type: "session_updated", session: { ...state.sessions[0], status: "NEEDS_INPUT" } });
  state.send({
    type: "session_tags_updated",
    sessionId: state.sessions[1].id,
    tags: ["follow-up"],
  });
  await expect(first).toContainText("Needs input");
  const received = page.waitForResponse("**/api/sessions");
  list.release();
  detail.release();
  await received;
  await expect(refresh).toBeEnabled();
  await expect(first.getByRole("link", { name: "Terminal", exact: true })).toBeVisible();
  await expect(first).toContainText("Needs input");
  await expect(second).toContainText("Stopped");
  await expect(selected).toContainText("1 of 2 live");

  state.failedList = true;
  await refresh.click();
  await expect(page.getByText(/Couldn’t verify all terminal statuses/)).toBeVisible();
  await expect(first).toContainText("Stopped");
  state.failedList = false;
  state.detailError = 503;
  await refresh.click();
  await expect(page.getByText(/Showing the previous comparison/)).toBeVisible();
  await expect(selected).toContainText("Last checked");
  state.detailError = 0;
  await refresh.click();
  await expect(selected).toContainText("Stopped");
  await expect(selected).not.toContainText("Last checked");
  await expect(page.getByText(/Couldn’t verify all terminal statuses/)).toHaveCount(0);
});

test("an expired comparison disappears from stale history without selecting another run", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(`/parallel?run=${id}`);
  const history = page.getByLabel("Run history");
  await expect(history.locator("option:checked")).toContainText("Original run");
  await expect(page.getByRole("article")).toHaveCount(2);
  state.detailError = 404;
  await button(page, "Refresh").click();
  await expect(page.getByText(/Choose another run or start a new one/)).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(history.locator(`option[value="${id}"]`)).toHaveCount(0);
  await expect(history.locator("option:checked")).toHaveText("Choose another run");
  await expect(page.getByRole("main")).not.toContainText("Original run");
  state.detailError = 0;
  await history.selectOption(other);
  await expect(page.getByRole("heading", { name: "Other run" })).toBeVisible();
  state.detailError = 410;
  await button(page, "Refresh").click();
  await expect(history).toHaveCount(0);
  await expect(button(page, "New run")).toBeEnabled();
  await expect(page.getByRole("article")).toHaveCount(0);
});

test("dashboard refresh uses fresh run history and still accepts later terminal changes", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  const recent = page.getByRole("list", { name: "Recent parallel runs" });
  const link = recent.getByRole("link", { name: /Original run/ });
  await expect(link).toContainText("2 of 2 live");
  for (const member of state.run.members) member.status = "STOPPED";
  const reads = state.listReads;
  await button(page, "Refresh runs").click();
  await expect.poll(() => state.listReads).toBeGreaterThan(reads);
  await expect(link).toContainText("Stopped");
  state.send({ type: "session_updated", session: { ...state.sessions[1], status: "NEEDS_INPUT" } });
  await expect(link).toContainText("1 of 2 live");
});

async function interruptFeed(page: Page) {
  const state = await fixture(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Original run/ })).toContainText("2 of 2 live");
  await expect.poll(() => state.opened).toBeGreaterThan(0);
  // A refused WebSocket can coincide with a working HTTP connection.
  await page.evaluate(() => {
    const socket = window.WebSocket;
    window.WebSocket = new Proxy(socket, {
      construct() {
        throw new DOMException("Socket unavailable", "NetworkError");
      },
    });
    window.addEventListener(
      "restore-test-socket",
      () => {
        window.WebSocket = socket;
      },
      { once: true }
    );
  });
  await state.drop();
  await expect(button(page, "Retry now")).toBeVisible();
  return state;
}

test("a returning tab reconnects once and reconciles the missed session list", async ({ page }) => {
  const state = await interruptFeed(page);
  const prior = state.opened;
  const reads = state.listReads;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("restore-test-socket"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(button(page, "Retry now")).toBeHidden();
  await expect.poll(() => state.listReads).toBeGreaterThan(reads);
  expect(state.opened).toBe(prior + 1);
  state.send({ type: "session_updated", session: { ...state.sessions[0], status: "STOPPED" } });
  await expect(page.getByRole("link", { name: /Original run/ })).toContainText("1 of 2 live");
});

test("reconnecting after logout brings back sign-in and stops the retry loop", async ({ page }) => {
  const state = await interruptFeed(page);
  const prior = state.opened;
  state.authenticated = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button(page, "Sign in")).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("restore-test-socket"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(button(page, "Retry now")).toBeHidden();
  expect(state.opened).toBe(prior);
});
