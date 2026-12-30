import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { demo, fixture, releaseGate } from "./launchFixture";

const home = "/Users/dana";
const projects = `${home}/Projects`;
const longName = "Forschungsberichte-zur-Stadtentwicklung-2026";
const tree: Record<string, string[]> = {
  [home]: ["Desktop", "Documents", "Downloads", "Projects", "Shared", ".config"],
  [projects]: ["Atlas", "Café orders", "Design system", "Maps", "Market", "Web", ".drafts"],
  "/git": ["map-kit", "market", "store"],
  "/git/market": ["src", "tests"],
  "/client": [longName, "المشاريع", "नमूने", "ตัวอย่าง"],
  "/many": Array.from({ length: 52 }, (_, i) => `item ${i + 1}`),
};

async function folders(page: Page) {
  const view = await fixture(page);
  const reads: string[] = [];
  await page.route("**/api/workspaces/browse", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const { path, query, hidden, offset } = request.postDataJSON();
    const directory = path.replace(/^~(?=\/|$)/, home);
    reads.push(directory);
    if (directory === "/git/ma")
      return route.fulfill({ status: 404, json: { error: "Folder not found." } });
    const matches = (tree[directory] ?? []).filter(
      (name) =>
        (hidden || !name.startsWith(".")) && name.toLowerCase().includes(query.toLowerCase())
    );
    await route.fulfill({
      json: {
        directory,
        folders: matches
          .slice(offset, offset + 50)
          .map((name) => ({ name, linked: name === "Design system" })),
        nextOffset: matches.length > offset + 50 ? offset + 50 : null,
      },
    });
  });
  const picker = page.getByRole("dialog", { name: "Choose a folder" });
  return {
    ...view,
    reads,
    picker,
    browse: page.getByRole("button", { name: "Browse folders" }),
    search: picker.getByRole("combobox", { name: "Find a folder" }),
    option: (name: string) => picker.getByRole("option", { name, exact: true }),
    use: picker.getByRole("button", { name: "Use folder" }),
  };
}

async function capture(page: Page, name: string) {
  const directory = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

test("browsing is explicit, Escape preserves a typed path, and a new choice clears the old branch", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const view = await folders(page);
  await view.start();
  await view.cwd.fill("/git/store");
  const worktree = view.dialog.getByLabel("Use Git worktree");
  await worktree.check();
  const branch = view.dialog.getByLabel("Branch", { exact: true });
  await branch.fill("release");
  expect(view.reads).toEqual([]);
  await view.browse.click();
  await expect(view.search).toBeFocused();
  await view.picker.getByRole("button", { name: "Parent folder" }).click();
  await view.option("market").click();
  await expect(view.option("src")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view.browse).toBeFocused();
  await expect(view.cwd).toHaveValue("/git/store");
  await expect(branch).toHaveValue("release");
  await view.browse.click();
  await view.picker.getByRole("button", { name: "Home folder" }).click();
  await view.option("Projects").click();
  await expect(view.option("Design system Link")).toBeVisible();
  await page.mouse.move(0, 0);
  await view.search.press("ArrowDown");
  await view.search.press("ArrowDown");
  await expect(view.option("Café orders")).toHaveAttribute("aria-selected", "true");
  await capture(page, "folder-picker-desktop");
  await view.search.press("ArrowUp");
  await view.search.press("ArrowUp");
  await expect(view.picker.getByRole("option", { selected: true })).toHaveCount(0);
  await view.option("Café orders").click();
  await expect(view.picker.getByText("No subfolders here.")).toBeVisible();
  await view.use.click();
  await expect(view.cwd).toHaveValue(`${projects}/Café orders`);
  await expect(view.create).toBeEnabled();
  await expect(worktree).toHaveCount(0);
  await expect(view.summary).toContainText(`${projects}/Café orders`);
  expect(view.posts).toEqual([]);
});

test("an unfinished path can be completed from its parent or replaced by a relative path", async ({
  page,
}) => {
  const view = await folders(page);
  await view.start();
  await view.cwd.fill("/git/ma");
  await view.browse.click();
  await view.picker.getByRole("button", { name: "Find in parent" }).click();
  await expect(view.option("market")).toBeVisible();
  await view.option("market").click();
  await expect(view.option("src")).toBeVisible();
  await view.picker.getByRole("button", { name: "git", exact: true }).click();
  await view.search.fill("market/tes");
  await expect(view.option("tests")).toHaveAttribute("aria-selected", "true");
  await view.use.click();
  await expect(view.cwd).toHaveValue("/git/market/tests");
  expect(view.posts).toEqual([]);
});

test("the highlighted path wins for keyboard selection and opening a folder never launches", async ({
  page,
}) => {
  const view = await folders(page);
  await view.start();
  await view.browse.click();
  await view.search.fill("/git/ma");
  await expect(view.option("map-kit")).toHaveAttribute("aria-selected", "true");
  await view.search.press("ArrowDown");
  await expect(view.option("market")).toHaveAttribute("aria-selected", "true");
  await view.search.press("Enter");
  await expect(view.option("src")).toBeVisible();
  await view.search.press("ArrowDown");
  await view.search.press("ArrowDown");
  await expect(view.option("tests")).toHaveAttribute("aria-selected", "true");
  await view.search.press("Control+Enter");
  await expect(view.cwd).toHaveValue("/git/market/tests");
  await view.browse.click();
  await view.search.fill("~/Projects/ma");
  await expect(view.option("Maps")).toHaveAttribute("aria-selected", "true");
  await view.search.press("ArrowDown");
  await view.search.press("Meta+Enter");
  await expect(view.cwd).toHaveValue(`${projects}/Market`);
  expect(view.posts).toEqual([]);
});

test("a late listing, a failed folder and pagination cannot select the wrong path", async ({
  page,
}) => {
  const view = await folders(page);
  const asked = releaseGate();
  const waiting = releaseGate();
  await page.route(
    "**/api/workspaces/browse",
    async (route) => {
      asked.release();
      await waiting.held;
      await route.fulfill({
        json: {
          directory: "/old",
          folders: [{ name: "previous", linked: false }],
          nextOffset: null,
        },
      });
    },
    { times: 1 }
  );
  await view.start();
  await view.browse.click();
  await asked.held;
  await expect(view.use).toBeDisabled();
  await view.search.fill("/many/");
  await expect(view.option("item 1")).toBeVisible();
  waiting.release();
  await view.picker.getByRole("button", { name: "Next" }).click();
  await expect(view.option("item 52")).toBeVisible();
  await expect(view.option("previous")).toHaveCount(0);
  await expect(view.option("item 1")).toHaveCount(0);
  await view.search.fill("/many/no-match");
  await expect(view.picker.getByText("No matching folders.")).toBeVisible();
  await expect(view.use).toBeDisabled();
  await page.route(
    "**/api/workspaces/browse",
    (route) => route.fulfill({ status: 403, json: { error: "Unavailable" } }),
    { times: 1 }
  );
  await view.search.fill("/client/");
  await expect(view.picker.getByRole("alert")).toBeVisible();
  await expect(view.use).toBeDisabled();
  await view.picker.getByRole("button", { name: "Try again" }).click();
  await expect(view.option(longName)).toBeVisible();
  await view.use.click();
  await expect(view.cwd).toHaveValue("/client");
  expect(view.posts).toEqual([]);
});

test("recent folders distinguish projects with the same name and keep the selected provider", async ({
  page,
}) => {
  const view = await folders(page);
  await page.route("**/api/sessions", (route) =>
    route.fulfill({
      json: {
        sessions: ["/a/shop", "/b/shop", "/a/shop"].map((cwd, n) => ({
          ...demo,
          cwd,
          id: `s${n}`,
        })),
      },
    })
  );
  await view.start();
  await view.dialog.getByRole("button", { name: "OpenCode", exact: true }).click();
  await view.browse.click();
  await view.picker.getByRole("button", { name: "Recent" }).click();
  await expect(view.picker.getByRole("option")).toHaveCount(2);
  await view.picker.getByRole("option", { name: /shop.*\/b\/shop/ }).click();
  await view.use.click();
  await expect(view.cwd).toHaveValue("/b/shop");
  await expect(view.dialog.getByRole("button", { name: "OpenCode", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  expect(view.posts).toEqual([]);
});

test("the parallel picker keeps the draft and clears a base from another repository", async ({
  page,
}) => {
  const view = await folders(page);
  const launches: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/parallel")) launches.push(r.url());
  });
  await page.goto("/parallel?run=new");
  const field = page.getByLabel("Repository directory");
  await field.fill("/git/store");
  await page.getByLabel("Run name").fill("Compare");
  await page.getByLabel("Branch or commit").fill("old-base");
  await view.browse.click();
  await view.search.fill("/git/mark");
  await expect(view.option("market")).toBeVisible();
  await view.search.press("Enter");
  await view.use.click();
  await expect(field).toHaveValue("/git/market");
  await expect(page.getByLabel("Branch or commit")).toHaveValue("");
  await expect(page.getByLabel("Run name")).toHaveValue("Compare");
  await expect(page.getByRole("button", { name: "Start 2 terminals" })).toBeEnabled();
  expect(launches).toEqual([]);
});

test("a pasted dot folder is reachable, and the next picker starts with hidden folders off", async ({
  page,
}) => {
  const view = await folders(page);
  await view.start();
  await view.browse.click();
  const toggle = view.picker.getByRole("button", { name: "Show hidden folders" });
  await expect(view.option(".config")).toHaveCount(0);
  await view.search.fill("~/.config");
  await expect(view.option(".config")).toHaveAttribute("aria-selected", "true");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await view.use.click();
  await expect(view.cwd).toHaveValue(`${home}/.config`);
  await view.browse.click();
  await view.picker.getByRole("button", { name: "Home folder" }).click();
  await expect(view.option("Projects")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(view.option(".config")).toHaveCount(0);
  await view.picker.getByRole("button", { name: "Cancel" }).click();
  await expect(view.cwd).toHaveValue(`${home}/.config`);
  expect(view.posts).toEqual([]);
});

test("a checkout source changes without inspecting until requested", async ({ page }) => {
  const view = await folders(page);
  const inspections: string[] = [];
  await page.route("**/api/git/retained-worktrees", (route) => {
    const { cwd } = route.request().postDataJSON();
    inspections.push(cwd);
    return route.fulfill({ json: { repoRoot: cwd, worktrees: [], truncated: false } });
  });
  await page.goto("/parallel?run=new");
  await page.getByRole("button", { name: "Find checkouts" }).click();
  const inspector = page.getByRole("dialog", { name: "Find checkouts" });
  const open = inspector.getByRole("button", { name: "Browse folders" });
  await open.click();
  await view.search.fill("/git/store");
  await expect(view.option("store")).toBeVisible();
  await view.search.press("Control+Enter");
  await expect(inspector.getByLabel("Source repository")).toHaveValue("/git/store");
  expect(inspections).toEqual([]);
  await inspector.getByRole("button", { name: "Inspect worktrees" }).click();
  await expect(inspector.getByText("No matching worktrees found")).toBeVisible();
  await open.click();
  await view.picker.getByRole("button", { name: "Parent folder" }).click();
  await view.option("market").click();
  await view.use.click();
  await expect(inspector.getByLabel("Source repository")).toHaveValue("/git/market");
  await expect(inspector.getByText("No matching worktrees found")).toHaveCount(0);
  expect(inspections).toEqual(["/git/store"]);
});

test("a workspace saved from a parallel run does not submit the parent form", async ({ page }) => {
  const view = await folders(page);
  const writes: unknown[] = [];
  const starts: unknown[] = [];
  await page.route("**/api/parallel", (route) => {
    if (route.request().method() === "POST") starts.push(route.request().postDataJSON());
    return route.fallback();
  });
  await page.route("**/api/workspaces", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { workspaces: [] } });
    const input = route.request().postDataJSON();
    writes.push(input);
    return route.fulfill({ status: 201, json: { workspace: { id: "market", ...input } } });
  });
  await page.goto("/parallel?run=new");
  const folder = page.getByLabel("Repository directory");
  const bookmark = page.getByRole("button", { name: "Save workspace" });
  await folder.fill("/client");
  await expect(page.getByText("Choose a Git repository.")).toBeVisible();
  await expect(bookmark).toHaveCount(0);
  await folder.fill("/git/market");
  const base = page.getByLabel("Branch or commit");
  await base.fill("release");
  await bookmark.click();
  await page.getByRole("dialog", { name: "Save workspace" }).getByLabel("Name").press("Enter");
  const select = page.getByLabel("Saved workspace");
  await expect(select).toHaveValue("market");
  await expect(base).toHaveValue("release");
  await page.getByRole("button", { name: "Use typed path" }).click();
  await expect(folder).toHaveValue("/git/market");
  await folder.fill("/git/shop");
  await base.fill("dev");
  await select.selectOption("market");
  await expect(base).toHaveValue("");
  expect(writes).toEqual([{ name: "market", path: "/git/market" }]);
  expect(starts).toEqual([]);
  expect(view.posts).toEqual([]);
});

test.describe("folder picker on a phone", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

  test("a lost workspace reply is checked without saving twice or starting a session", async ({
    page,
  }) => {
    const view = await folders(page);
    const saved = { id: "design", name: "فريق التصميم", path: `${projects}/Design system` };
    const writes: unknown[] = [];
    let online = true;
    await page.route("**/api/workspaces", (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        if (!online) return route.abort();
        return route.fulfill({ json: { workspaces: writes.length ? [saved] : [] } });
      }
      writes.push(request.postDataJSON());
      online = false;
      return route.abort();
    });
    await view.start();
    await view.browse.tap();
    await view.option("Projects").tap();
    await view.option("Design system Link").tap();
    await view.use.tap();
    await view.dialog.getByRole("button", { name: "Save workspace" }).tap();
    const save = page.getByRole("dialog", { name: "Save workspace" });
    const name = save.getByLabel("Name");
    await expect(name).toHaveValue("Design system");
    await expect(save.getByText(saved.path)).toBeVisible();
    await name.fill(saved.name);
    await expect(name).toHaveCSS("direction", "rtl");
    const confirm = save.getByRole("button", { name: "Save", exact: true });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    const cancel = save.getByRole("button", { name: "Cancel" });
    const endOfSave = await confirm.evaluate((el) => el.getBoundingClientRect().bottom);
    const startOfCancel = await cancel.evaluate((el) => el.getBoundingClientRect().top);
    expect(startOfCancel - endOfSave).toBeGreaterThanOrEqual(6);
    expect(await save.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await capture(page, "workspace-save-phone");
    await confirm.tap();
    await expect(save.getByRole("alert")).toContainText("confirm the save");
    await expect(name).not.toBeEditable();
    online = true;
    await save.getByRole("button", { name: "Check saved workspaces" }).tap();
    await expect(save).toBeHidden();
    await expect(view.dialog.getByLabel("Saved workspace")).toHaveValue(saved.id);
    await expect(view.summary).toContainText(saved.path);
    await view.dialog.getByRole("button", { name: "Close session form" }).tap();
    await view.open.tap();
    await view.dialog.getByLabel("Saved workspace").selectOption(saved.id);
    await expect(view.summary).toContainText(saved.path);
    expect(writes).toEqual([{ name: saved.name, path: saved.path }]);
    expect(view.posts).toEqual([]);
  });

  test("allows hidden and linked folders, long names and enlarged text", async ({ page }) => {
    const view = await folders(page);
    await page.route("**/api/sessions", (route) => route.fulfill({ json: { sessions: [demo] } }));
    await page.goto("/sessions");
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("button", { name: "New Session" })
      .tap();
    await view.browse.tap();
    await view.option("Projects").tap();
    await expect(view.option("Café orders")).toBeVisible();
    await expect(view.option(".drafts")).toHaveCount(0);
    await expect(view.use).toBeInViewport({ ratio: 1 });
    await expect(view.picker.getByRole("button", { name: "Recent" })).toBeInViewport();
    await capture(page, "folder-picker-phone");
    await view.picker.getByRole("button", { name: "Show hidden folders" }).tap();
    await expect(view.option(".drafts")).toBeVisible();
    await view.option("Design system Link").tap();
    const location = view.picker.getByRole("combobox", { name: "Jump to folder" });
    await expect(location).toHaveValue(`${projects}/Design system`);
    await location.selectOption(projects);
    await expect(location).toHaveValue(projects);
    await view.search.fill("/client/");
    await expect(view.option("المشاريع")).toBeVisible();
    await page.addStyleTag({ content: "html {font-size: 200% !important}" });
    await expect(view.picker).toBeVisible();
    expect(await view.picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await view.option(longName).tap();
    await view.use.tap();
    await expect(view.cwd).toHaveValue(`/client/${longName}`);
    expect(view.posts).toEqual([]);
  });

  test("the workspace picker suggests a name and only saves on explicit confirmation", async ({
    page,
  }) => {
    const view = await folders(page);
    const writes: unknown[] = [];
    const stored = { id: "daily", name: "Daily work", path: "/git/store" };
    await page.route(/\/api\/workspaces(\/daily)?$/, (route) => {
      const req = route.request();
      if (req.method() === "GET") return route.fulfill({ json: { workspaces: [stored] } });
      writes.push(req.postDataJSON());
      return route.fulfill({ json: { workspace: stored } });
    });
    await page.goto("/settings");
    await page.getByRole("button", { name: "New Workspace" }).tap();
    await view.browse.tap();
    await view.option("Projects").tap();
    await view.use.tap();
    const dialog = page.getByRole("dialog", { name: "Create Workspace" });
    await expect(dialog.getByLabel("Name")).toHaveValue("Projects");
    await expect(dialog.getByLabel("Directory path")).toHaveValue(projects);
    await view.browse.tap();
    await view.option("Maps").tap();
    await view.use.tap();
    await expect(dialog.getByLabel("Name")).toHaveValue("Maps");
    await dialog.getByLabel("Name").fill("Daily customer");
    await view.browse.tap();
    await view.picker.getByRole("button", { name: "Parent folder" }).tap();
    await view.use.tap();
    await expect(dialog.getByLabel("Name")).toHaveValue("Daily customer");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    await dialog.getByRole("button", { name: "Cancel" }).tap();
    await page.getByRole("button", { name: "Edit workspace Daily work" }).tap();
    await view.browse.tap();
    await view.picker.getByRole("button", { name: "Parent folder" }).tap();
    await view.option("market").tap();
    await view.use.tap();
    expect(writes).toEqual([]);
    await page.getByRole("button", { name: "Save", exact: true }).tap();
    await expect.poll(() => writes).toEqual([{ name: "Daily work", path: "/git/market" }]);
  });
});
