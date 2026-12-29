import { expect, type Page, test } from "@playwright/test";
import { getProviderInfo } from "../src/lib/providerCapabilities";
import type { ProviderInfo, Session } from "../src/types/api";

const seenAt = "2026-12-01T01:00:00Z";
const session: Session = {
  provider: "opencode",
  id: "aabbccdd-1",
  createdAt: seenAt,
  updatedAt: seenAt,
  cwd: "/work/daily",
  status: "RUNNING",
};
function tools(...installed: string[]) {
  return ["claude-code", "codex", "opencode"].map((id) => ({
    ...getProviderInfo(id),
    availability: {
      command: id === "claude-code" ? "claude" : id,
      onPath: installed.includes(id),
      tmuxOnPath: installed.includes("tmux"),
    },
  }));
}
async function setup(page: Page) {
  const state = {
    catalog: tools("tmux", "codex", "opencode") as ProviderInfo[],
    providerStatus: 200,
    sessions: [] as Session[],
    historyStatus: 200,
    historyReads: 0,
    sessionStatus: 200,
    tmuxUnavailable: false,
    writes: [] as string[],
  };
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const send = (json: unknown, status = 200) => route.fulfill({ json, status });
    if (request.method() !== "GET" && path !== "/api/sessions/validate") state.writes.push(path);
    if (path === "/api/providers") return send({ providers: state.catalog }, state.providerStatus);
    if (path === "/api/parallel") {
      state.historyReads++;
      return send({ groups: [] }, state.historyStatus);
    }
    if (path === "/api/sessions")
      return send(
        { sessions: state.sessions, tmuxUnavailable: state.tmuxUnavailable || undefined },
        state.sessionStatus
      );
    const replies: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, mfaEnabled: true, setupRequired: false },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/analytics/overview": { totalMessages: 0, totalTokens: 0, cacheHitRate: 0 },
      "/api/workspaces": { workspaces: [] },
      "/api/env-sets": { envSets: [] },
      "/api/sessions/validate": {
        valid: true,
        errors: [],
        isGitRepo: false,
        directoryExists: true,
        warnings: [],
      },
    };
    if (path in replies) return send(replies[path]);
    return send({}, 404);
  });
  return state;
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

for (const width of [320, 375, 1280]) {
  test(`first action at ${width}px opens the chosen installed provider with the keyboard`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    const state = await setup(page);
    await page.goto("/");
    const main = page.getByRole("main");
    const start = main.getByRole("button", { name: "Start with OpenCode" });
    await expect(start).toBeInViewport();
    const tools = main.getByRole("list", { name: "Provider commands" });
    await expect(tools.getByRole("button")).toHaveCount(2);
    await expect(tools.getByRole("button").first()).toHaveAccessibleName("Start with Codex");
    await expect(tools.getByRole("listitem").last()).toContainText("Command not found");
    await expect(main.getByText("codepiper doctor")).toBeVisible();
    await expect(main.getByText(/Transcript usage/)).toHaveCount(0);
    await expect(main.getByRole("link", { name: "Parallel sessions" })).toHaveAttribute(
      "href",
      "/parallel"
    );
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await start.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "OpenCode" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await dialog.getByLabel("Working directory").fill("/work/daily");
    await expect(dialog.getByRole("region", { name: "Launch summary" })).toContainText("OpenCode");
    await expect(dialog.getByRole("button", { name: "Create Session" })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(start).toBeFocused();
    expect(state.writes).toEqual([]);
  });
}

test("a missing runtime gates launch and a recheck works without reloading", async ({ page }) => {
  const state = await setup(page);
  state.catalog = tools("opencode");
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main.getByText("Install tmux to open a terminal.")).toBeVisible();
  await expect(main.getByRole("button", { name: /Start with/ })).toHaveCount(0);
  state.catalog = tools("tmux");
  await main.getByRole("button", { name: "Recheck" }).click();
  await expect(main.getByText(/Install a coding tool/)).toBeVisible();
  state.catalog = tools("opencode", "tmux");
  await main.getByRole("button", { name: "Recheck" }).click();
  await expect(main.getByRole("button", { name: "Start with OpenCode" })).toBeEnabled();
  await expect(main.getByRole("button", { name: /Start with/ })).toHaveCount(1);
  expect(state.writes).toEqual([]);
});

test("an older daemon can open an unchecked command and a history outage has its own retry", async ({
  page,
}) => {
  const state = await setup(page);
  state.providerStatus = 404;
  state.historyStatus = 503;
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main.getByText(/Command availability is unknown/)).toBeVisible();
  await expect(main.getByText("Couldn’t load run history.")).toBeVisible();
  state.historyStatus = 200;
  await main.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(main.getByRole("heading", { name: "Compare approaches" })).toBeVisible();
  await main.getByRole("button", { name: "Start with Codex" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Codex" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  expect(state.writes).toEqual([]);
});

test("unavailable sessions do not masquerade as onboarding and unreported usage isn't zero", async ({
  page,
}) => {
  const state = await setup(page);
  state.sessionStatus = 503;
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main.getByRole("alert")).toContainText("Couldn’t update sessions");
  await expect(main.getByRole("button", { name: /Start with/ })).toHaveCount(0);
  state.sessionStatus = 200;
  state.sessions = [session];
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(main.getByRole("list", { name: "Session overview" })).toBeVisible();
  await expect(main.getByText(/No transcript usage recorded/)).toBeVisible();
  await expect(main.getByText(/0 tokens|0% cache hit rate/)).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Analytics" })).toHaveAttribute("href", "/analytics");
});

test("a failed tmux check keeps waiting sessions visible and the recheck never starts a replacement", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const state = await setup(page);
  state.tmuxUnavailable = true;
  state.sessions = [{ ...session, status: "NEEDS_INPUT" }];
  await page.goto("/");
  const recheck = page.getByRole("button", { name: "Recheck terminals" });
  await expect(recheck).toBeVisible();
  await expect(page.getByText(/couldn’t reach tmux/)).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: /daily/ }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  state.sessionStatus = 503;
  await recheck.click();
  await expect(page.getByText(/Still unable to verify terminals/)).toBeVisible();
  state.sessionStatus = 200;
  state.tmuxUnavailable = false;
  await recheck.click();
  await expect(recheck).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: /daily/ }).first()).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("a narrow session library offers a labeled action without empty search controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 670 });
  await setup(page);
  await page.goto("/sessions");
  const main = page.getByRole("main");
  await expect(main.getByText(/Choose New Session/)).toBeVisible();
  await expect(main.getByRole("searchbox")).toHaveCount(0);
  await main.getByRole("button", { name: "New Session" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Codex" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});

test("provider logos load locally on the dashboard, in the picker and on a phone", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/");
  const main = page.getByRole("main");
  const tools = main.getByRole("list", { name: "Provider commands" });
  const marks = [
    ["Claude Code", "claude"],
    ["Codex", "codex"],
    ["OpenCode", "opencode"],
  ];
  for (const [name, slug] of marks) {
    const image = tools.getByRole("listitem").filter({ hasText: name }).locator("img");
    await expect(image).toHaveAttribute("src", new RegExp(`^/assets/${slug}-.+\\.svg$`));
    await expect(image).toHaveAttribute("alt", "");
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  }

  await page.setViewportSize({ width: 320, height: 660 });
  await main.getByRole("button", { name: "Start with OpenCode" }).click();
  const dialog = page.getByRole("dialog");
  for (const [name, slug] of marks) {
    const choice = dialog.getByRole("button", { name, exact: true });
    await expect(choice.locator(`img[src^="/assets/${slug}-"]`)).toBeInViewport();
  }

  state.sessions = state.catalog.map(({ id }, i) => ({
    ...session,
    id: `fixture-${i}`,
    provider: id,
  }));
  await page.goto("/sessions");
  const list = main.getByRole("list", { name: "Sessions" });
  const nav = page.getByRole("navigation", { name: "Primary" });
  for (const [name, slug] of marks) {
    const row = list.getByRole("listitem").filter({ hasText: name });
    await expect(row.locator(`img[src^="/assets/${slug}-"]`)).toBeVisible();
    const shortcut = nav.getByRole("link", { name: new RegExp(` · ${name} ·`) });
    await expect(shortcut.locator(`img[src^="/assets/${slug}-"]`)).toBeVisible();
  }
  expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(state.writes).toEqual([]);
});
