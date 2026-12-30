import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("keyboard search opens the built provider guide under the site base path", async ({
  page,
}) => {
  await page.goto("docs/getting-started/quick-start/");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search documentation" });
  const input = dialog.getByRole("searchbox");
  await expect(input).toBeFocused();
  await input.fill("OpenCode");
  const sessions = dialog.getByRole("link", { name: /^Sessions & Providers/ });
  await expect(sessions).toHaveAttribute("href", "/codepiper/docs/concepts/sessions/");
  await expect(sessions.locator("mark").first()).toBeVisible();
  await sessions.click();
  await expect(page.getByRole("heading", { name: "OpenCode", exact: true })).toBeVisible();
});

test("mobile search can reopen, clear an old query and follow a cleanup result", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("docs/concepts/sessions/");
  const toggle = page.getByRole("button", { name: "Toggle docs navigation" });
  const search = page.getByRole("button", { name: "Search docs" });
  const input = page.getByRole("searchbox");
  await toggle.click();
  await search.click();
  await expect(input).toBeFocused();
  await input.fill('"qzxvqpzjxxz"');
  await expect(page.getByText(/No results for/)).toBeVisible();
  await page.getByRole("button", { name: "Close search" }).click();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await search.click();
  await expect(input).toHaveValue("");
  await input.fill("CODEPIPER_CLEANUP_INTERVAL_MINUTES");
  const cli = page.locator('.docs-search-result[href="/codepiper/docs/api/cli/"]');
  await expect(cli).toBeVisible();
  await cli.click();
  await expect(page).toHaveURL(/\/codepiper\/docs\/api\/cli\/$/);
  await expect(page.locator("main")).toContainText("CODEPIPER_CLEANUP_INTERVAL_MINUTES");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("a missing index reports a search error and leaves navigation usable", async ({ page }) => {
  await page.route("**/pagefind/pagefind.js", (route) => route.abort());
  await page.goto("docs/getting-started/installation/");
  const trigger = page.getByRole("button", { name: /Search docs/ });
  await trigger.click();
  await page.getByRole("searchbox").fill("sessions");
  await expect(page.getByText(/Search is unavailable/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("heading", { name: "Installation", exact: true })).toBeVisible();
});

test("the landing page separates npm installation and source-only capabilities", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("./");
  const install = page.getByRole("button", { name: "Copy install command" });
  await expect(install).toHaveAttribute("data-copy", "npm i -g codepiper@0.2.1");
  const table = page.getByRole("table", { name: "Provider capabilities in the source checkout" });
  await expect(table.getByRole("columnheader", { name: "OpenCode" })).toBeAttached();
  await expect(
    table
      .getByRole("row", { name: /Workflow steps/ })
      .getByRole("cell")
      .last()
  ).toHaveText("No");
  await expect(page.getByText("implement-review-test", { exact: true }).first()).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.getByRole("link", { name: /^Source 0/ }).click();
  await expect(page).toHaveURL(/\/codepiper\/docs\/getting-started\/installation\/#from-source$/);
  await expect(page.getByRole("heading", { name: "From source" })).toBeInViewport();
});

test("development guides open on the relevant task on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [label, needle] of [
    ["Choose a model", "--models codex"],
    ["Find an earlier decision", "Show in context"],
    ["Keep a session", "cli retention"],
    ["Review a patch", "Note selection"],
    ["Read a cost estimate", "Unknown"],
  ]) {
    await page.goto("./");
    await page.getByRole("link", { name: new RegExp(`^${label}`) }).click();
    const target = page.locator("main :target");
    await expect(target).toBeInViewport();
    await expect(page.locator("main")).toContainText(needle);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360
    );
  }
});

test("the phone guide explains how to recover a message after an upload", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("docs/getting-started/dashboard/");
  await page.getByRole("link", { name: "Compose on a phone" }).click();
  await expect(page.locator("main :target")).toHaveText("Compose on a phone");
  const guide = page.locator("main");
  await expect(guide).toContainText("Retry");
  await expect(guide).toContainText("check whether the message arrived");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("the three local SVGs lead from the first screen to the provider comparison", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 660 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("./");
  const compare = page.getByRole("link", { name: /Compare Claude Code/ });
  const table = page.getByRole("table", { name: /Provider capabilities/ });
  const capture = async (name: string) => {
    const dir = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
    if (dir) await page.screenshot({ path: join(dir, name), animations: "disabled" });
  };
  for (const [name, slug] of [
    ["Claude Code", "claude"],
    ["Codex CLI", "codex"],
    ["OpenCode", "opencode"],
  ]) {
    const mark = compare.locator(`img[src*="/${slug}"]`);
    await expect(mark).toBeInViewport();
    await expect(mark).toHaveAttribute("src", /^\/codepiper\/.+\.svg$/);
    await expect(mark).toHaveAttribute("alt", "");
    await expect
      .poll(() => mark.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(table.getByRole("columnheader", { name }).locator("img")).toHaveAttribute(
      "src",
      (await mark.getAttribute("src")) ?? ""
    );
  }
  await capture("provider-hero-phone.png");
  await compare.click();
  await expect(table).toBeInViewport();
  for (const logo of await table.locator("thead img").all()) {
    await expect(logo).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await capture("provider-comparison-phone.png");
});

test("the menu includes every built guide once and adjacent guides follow the same order", async ({
  page,
}) => {
  const files = readdirSync("dist/docs", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith("/index.html"))
    .map((file) => `/codepiper/docs/${file.slice(0, -"index.html".length)}`)
    .sort();
  await page.goto("docs/guides/parallel-sessions/");
  const nav = page.getByRole("navigation", { name: "Documentation", exact: true });
  const links = await nav
    .getByRole("link")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  expect([...links].sort()).toEqual(files);
  const selected = nav.locator('[aria-current="page"]');
  await expect(selected).toHaveText("Parallel sessions");
  const position = links.indexOf(await selected.getAttribute("href"));
  const nearby = page.getByRole("navigation", { name: "Adjacent guides" });
  await expect(nearby.locator('[rel="prev"]')).toHaveAttribute("href", links[position - 1] ?? "");
  await expect(nearby.locator('[rel="next"]')).toHaveAttribute("href", links[position + 1] ?? "");
  await page.setViewportSize({ width: 320, height: 568 });
  const open = page.getByRole("button", { name: "Toggle docs navigation" });
  const close = page.getByRole("button", { name: "Close navigation" });
  await open.click();
  await expect(close).toBeFocused();
  await expect(selected).toHaveText("Parallel sessions");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.press("Enter");
  await expect(close).toBeFocused();
  await close.click();
  await expect(open).toBeFocused();
});

test.describe("static landing page", () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 568 } });

  test("a phone can follow the marks to the full comparison without scripts", async ({ page }) => {
    await page.goto("./");
    const compare = page.getByRole("link", { name: /Compare Claude Code/ });
    await expect(compare).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("link", { name: "Get Started", exact: true }).first()
    ).toBeInViewport({ ratio: 1 });
    await compare.click();
    await expect(page.locator("#providers")).toHaveCSS("opacity", "1");
    const table = page.getByRole("table", { name: /Provider capabilities/ });
    const marks = table.locator("thead img");
    await expect(marks).toHaveCount(3);
    for (const mark of await marks.all()) await expect(mark).toBeInViewport({ ratio: 1 });
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.getByText("Attach over SSH", { exact: true }).click();
    await expect(page.getByText("codepiper attach a1b2c3d4", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Allow|Deny)$/ })).toHaveCount(0);
  });
});
