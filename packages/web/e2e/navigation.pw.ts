import { expect, type Page, test } from "@playwright/test";

const responses: Record<string, unknown> = {
  "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
  "/api/settings/daemon": { settings: {} },
  "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
  "/api/sessions": { sessions: [] },
  "/api/providers": { providers: [] },
  "/api/workflows": { workflows: [] },
  "/api/policies": { policies: [] },
  "/api/policy-sets": { policySets: [] },
  "/api/workspaces": { workspaces: [] },
  "/api/env-sets": { envSets: [] },
  "/api/analytics/overview": {
    sessionsCount: 0,
    activeSessions: 0,
    totalMessages: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    cacheHitRate: 0,
    costEstimate: 0,
  },
};

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? "").origin;
  const external = new Set<string>();
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.add(url.origin);
      return route.abort();
    }
    if (url.pathname in responses) return route.fulfill({ json: responses[url.pathname] });
    if (url.pathname.startsWith("/api/analytics/")) return route.fulfill({ json: [] });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: {} });
    return route.continue();
  });
  await page.goto("/");
  await expectPage(page, "Dashboard");
  const fonts = await page.evaluate(async () => {
    const sans = await Promise.all(
      [300, 400, 500, 600, 700].map((weight) => document.fonts.load(`${weight} 16px "DM Sans"`))
    );
    const mono = await document.fonts.load('400 16px "DM Mono"');
    return {
      loaded: [...sans, mono].every((faces) => faces.some((face) => face.status === "loaded")),
      sansFaces: new Set(sans.flat()).size,
    };
  });
  expect(fonts).toEqual({ loaded: true, sansFaces: 1 });
  expect([...external]).toEqual([]);
});

async function expectPage(page: Page, heading: string) {
  await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
}

test("the desktop sidebar exposes every destination by name", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(page.getByRole("complementary").getByTitle(/^Build .+/)).toBeVisible();
  for (const name of ["Sessions", "Analytics", "Workflows", "Policies", "Settings", "Dashboard"]) {
    const link = nav.getByRole("link", { name, exact: true });
    await link.click();
    await expectPage(page, name);
    await expect(link).toHaveAttribute("aria-current", "page");
  }
});

test.describe("phone navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("More opens all secondary pages and keeps the primary controls reachable", async ({
    page,
  }) => {
    const nav = page.getByRole("navigation", { name: "Primary" });
    const more = nav.getByRole("button", { name: /^More/ });
    const menu = page.getByRole("menu", { name: /^More/ });
    await nav.getByRole("button", { name: "New Session" }).tap();
    const dialog = page.getByRole("dialog", { name: "Create New Session" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    for (const name of ["Analytics", "Workflows", "Settings"]) {
      await more.tap();
      const item = menu.getByRole("menuitem", { name });
      await expect(item).toBeInViewport({ ratio: 1 });
      expect((await item.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await item.tap();
      await expect(menu).toBeHidden();
      await expectPage(page, name);
      await expect(more).toHaveAccessibleName(new RegExp(name));
    }
    for (const name of ["Policies", "Sessions", "Home"]) {
      await nav.getByRole("link", { name, exact: true }).tap();
      await expectPage(page, name === "Home" ? "Dashboard" : name);
    }
    await expect(more).toHaveAccessibleName("More");
    expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("keyboard navigation restores focus and closes the menu at desktop width", async ({
    page,
  }) => {
    const more = page.getByRole("button", { name: /^More/ });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Analytics" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Workflows" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expectPage(page, "Workflows");
    await more.click();
    await expect(page.getByRole("menuitem", { name: "Workflows" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(page.getByRole("link", { name: "Workflows" })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  test("the header and tab bar keep separate targets at 320px with 200% text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    const header = page.getByRole("banner");
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(header.getByRole("link", { name: "CodePiper dashboard" })).toBeVisible();
    for (const [region, count] of [
      [header, 4],
      [nav, 5],
    ] as const) {
      const controls = region.getByRole("link").or(region.getByRole("button"));
      await expect(controls).toHaveCount(count);
      const boxes = await controls.evaluateAll((elements) =>
        elements.map((element) => {
          const { left, right, height } = element.getBoundingClientRect();
          return { left, right, height };
        })
      );
      let previousRight = 0;
      for (const box of boxes) {
        expect(box.left).toBeGreaterThanOrEqual(previousRight);
        expect(box.right).toBeLessThanOrEqual(320);
        expect(box.right - box.left).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        previousRight = box.right;
      }
    }
    await header.getByRole("button", { name: /^Theme picker/ }).tap();
    const themes = page.getByRole("menu", { name: /^Theme picker/ });
    await expect(themes).toBeInViewport({ ratio: 1 });
    expect(await themes.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(themes).toBeHidden();

    await nav.getByRole("button", { name: "More" }).tap();
    const menu = page.getByRole("menu", { name: /^More/ });
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});
