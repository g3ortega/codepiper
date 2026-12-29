import { expect, type Page, test } from "@playwright/test";

const createdAt = "2026-01-10T12:00:00Z";
const fixture = {
  id: "fixture",
  cwd: "/tmp/fixture",
  provider: "opencode",
  status: "STOPPED",
  createdAt,
  updatedAt: createdAt,
};
const saved = {
  id: "review",
  name: "Review",
  createdAt,
  revision: 1,
  definition: { name: "Review", steps: [{ name: "check", type: "log", message: "Review" }] },
};
const path = "src/totals.ts";
const lines = Array.from({ length: 80 }, (_, index) => `const value${index} = ${index};`);
const old = lines.join("\n");
const current = old.replace("value6", "firstEdit").replace("value70", "secondEdit");
const draft =
  "# keep this comment\nname: Billing\nsteps:\n  - name: check\n    type: log\n    message: Private sample\n";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function fixturePage(page: Page) {
  const writes: string[] = [];
  let authenticated = true;
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/auth/login") authenticated = true;
    if (url.pathname === "/api/auth/logout") authenticated = false;
    if (url.pathname === "/api/notifications/read") return route.fulfill({ json: { ok: true } });
    if (url.pathname === "/api/workflows/validate")
      return route.fulfill({
        json: {
          validationErrors: request.postDataJSON().source.text.includes("steps: [")
            ? [{ line: 2, message: "Check the YAML at the end of the line." }]
            : [],
        },
      });
    if (request.method() !== "GET" && !url.pathname.startsWith("/api/auth/"))
      writes.push(url.pathname);
    if (url.pathname === "/api/workflows" && request.method() === "POST") {
      return route.fulfill({
        status: 201,
        json: { workflow: { ...saved, name: "Billing", ...request.postDataJSON() } },
      });
    }
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated, setupRequired: false, mfaEnabled: true },
      "/api/auth/logout": { ok: true },
      "/api/auth/login": { ok: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [fixture] },
      "/api/sessions/fixture": { session: fixture },
      "/api/sessions/fixture/policy-sets": { policySets: [] },
      "/api/sessions/fixture/effective-policies": { policies: [] },
      "/api/providers": { providers: [] },
      "/api/workflows": { workflows: [saved] },
      "/api/sessions/fixture/git/status": {
        status: [
          { path, indexStatus: "M", workTreeStatus: "", isRenamed: false, isUntracked: false },
        ],
        branch: "review",
        head: "a".repeat(40),
      },
      "/api/sessions/fixture/git/branches": { branches: ["review"], currentBranch: "review" },
      "/api/sessions/fixture/git/log": { log: [] },
      "/api/sessions/fixture/git/file": {
        content: url.searchParams.get("ref") === "INDEX" ? current : old,
      },
    };
    if (url.pathname.endsWith("/executions")) return route.fulfill({ json: { executions: [] } });
    if (url.pathname in responses) return route.fulfill({ json: responses[url.pathname] });
    return route.fulfill({ status: 404, json: { error: "Fixture unavailable" } });
  });
  return writes;
}

test("pauses a draft across pages, restores YAML and previews without saving", async ({ page }) => {
  const writes = await fixturePage(page);
  await page.goto("/workflows");
  await button(page, "Edit as copy").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Plain text").check();
  const text = dialog.getByLabel("Workflow definition");
  await text.fill(draft);
  await dialog.getByLabel("Workflow ID").fill("private-review");
  await button(page, "Convert to JSON").click();
  await expect(text).not.toHaveValue(/keep this comment/);
  await button(page, "Pause").click();
  const navigation = page.getByRole("navigation", { name: "Primary" });
  await navigation.getByRole("link", { name: "Sessions" }).click();
  await expect(page).toHaveURL(/\/sessions$/);
  await page.route("**/api/workflows", (route) => route.abort(), { times: 1 });
  await navigation.getByRole("link", { name: "Workflows" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Could not load workflows."
  );
  await button(page, "Resume draft").click();
  await expect(button(page, "Save as new copy")).toBeDisabled();
  await button(page, "Preview steps").click();
  await expect(dialog.getByRole("region", { name: "Draft steps" })).toContainText("check");
  await button(page, "Pause").click();
  await button(page, "Try again").click();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  await button(page, "Resume draft").click();
  await dialog.getByLabel("Plain text").check();
  await expect(dialog.getByLabel("Workflow ID")).toHaveValue("private-review");
  await button(page, "Convert to YAML").click();
  await expect(text).toHaveValue(draft);
  await button(page, "Preview steps").click();
  await expect(dialog.getByRole("region", { name: "Draft steps" })).toContainText("check");
  await expect(dialog.getByRole("region", { name: "Draft steps" })).not.toContainText(
    "Private sample"
  );
  await text.fill("name: Broken\nsteps: [");
  await expect(dialog.getByRole("region", { name: "Draft steps" })).toHaveCount(0);
  await button(page, "Preview steps").click();
  await expect(dialog.getByRole("alert")).toContainText("Line 2");
  expect(writes).toEqual([]);
  await text.fill(draft);
  await button(page, "Save as new copy").click();
  await expect(page.getByRole("heading", { name: "Billing" })).toBeVisible();
  await expect(button(page, "Resume draft")).toHaveCount(0);
  expect(writes).toEqual(["/api/workflows"]);
});

test("edits a workflow in place, survives a lost reply and never replaces another save", async ({
  page,
}) => {
  await fixturePage(page);
  const text = draft.replace("Private sample", "First");
  let stored = { ...saved, name: "Billing", source: { text, format: "yaml" } };
  let reply: "lost" | "ok" = "lost";
  const revisions: number[] = [];
  await page.route("**/api/workflows", (route) => route.fulfill({ json: { workflows: [stored] } }));
  await page.route("**/api/workflows/review", (route) => {
    const { revision, source } = route.request().postDataJSON();
    revisions.push(revision);
    if (revision !== stored.revision)
      return route.fulfill({ status: 409, json: { error: "Changed", workflow: stored } });
    stored = { ...stored, revision: revision + 1, source };
    return reply === "lost" ? route.abort() : route.fulfill({ json: { workflow: stored } });
  });
  await page.goto("/workflows");
  await button(page, "Edit").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Plain text").check();
  const field = dialog.getByLabel("Workflow definition");
  await expect(field).toHaveValue(text);
  await expect(dialog.getByLabel("Workflow ID")).toHaveCount(0);
  await field.fill(text.replace("First", "Second"));
  await button(page, "Save changes").click();
  await expect(dialog.getByRole("alert")).toContainText("Could not confirm the save");

  // The first save arrived, and the person has changed the text again.
  reply = "ok";
  await field.fill(text.replace("First", "Third"));
  await button(page, "Save changes").click();
  await expect(dialog).toHaveCount(0);
  expect(revisions).toEqual([1, 1, 2]);
  expect(stored.source.text).toContain("Third");

  await button(page, "Edit").click();
  await dialog.getByLabel("Plain text").check();
  await field.fill(text.replace("First", "Mine"));
  stored = { ...stored, revision: 9, source: { text: "name: Theirs", format: "yaml" } };
  await button(page, "Save changes").click();
  await expect(dialog.getByRole("alert")).toContainText("Nothing was saved");
  expect(stored.source.text).toBe("name: Theirs");
  await dialog.getByRole("button", { name: "Edit as copy" }).click();
  await expect(dialog.getByLabel("Workflow ID")).toHaveValue("review-copy");
  await expect(field).toHaveValue(/Mine/);
  await expect(button(page, "Save as new copy")).toBeEnabled();
});

test("a run shows its own steps after an edit, and the code editor can load again", async ({
  page,
}) => {
  await fixturePage(page);
  const run = { id: "run-1", workflowId: "review", status: "completed", startedAt: createdAt };
  const definition = {
    ...saved.definition,
    steps: [{ name: "earlier", type: "log", message: "x" }],
  };
  await page.route("**/api/workflows/review/executions", (route) =>
    route.fulfill({ json: { executions: [run] } })
  );
  await page.route("**/api/workflows/review/executions/run-1", (route) =>
    route.fulfill({ json: { execution: { ...run, definition }, steps: [] } })
  );
  let online = false;
  await page.route(/\/monacoSetup[^/]*\.js$/, (route) =>
    online ? route.continue() : route.abort()
  );
  await page.goto("/workflows");
  await expect(page.getByRole("region", { name: "Steps when this run started" })).toContainText(
    "earlier"
  );
  await expect(page.getByRole("region", { name: "Planned steps" })).toContainText("check");
  await button(page, "Edit").click();
  await expect(button(page, "Try the editor again")).toBeVisible();
  online = true;
  await button(page, "Try the editor again").click();
  await expect(page.locator(".monaco-editor")).toBeVisible();
});

test("a paused workflow stays out of storage and is cleared on sign-out or reload", async ({
  page,
}) => {
  await fixturePage(page);
  await page.goto("/workflows");
  async function pause() {
    await button(page, "New workflow").click();
    await page.getByLabel("Plain text").check();
    await page.getByLabel("Workflow definition").fill(draft);
    await page.keyboard.press("Escape");
    await expect(button(page, "Resume draft")).toBeVisible();
    expect(
      await page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage]))
    ).not.toContain("Private sample");
  }
  await pause();
  await button(page, "Sign out").click();
  await page.getByLabel("Password").fill("fixture");
  await page.getByLabel("Authenticator Code").fill("123456");
  await button(page, "Sign in").click();
  await expect(button(page, "New workflow")).toBeVisible();
  await pause();
  await page.reload();
  await expect(button(page, "New workflow")).toBeVisible();
});

test("restoring converted text asks before overwriting edits on a phone", async ({ page }) => {
  await fixturePage(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route(/\/monacoSetup[^/]*\.js$/, (route) => route.abort());
  await page.goto("/workflows");
  await button(page, "New workflow").click();
  const dialog = page.getByRole("dialog");
  const source = dialog.locator('textarea[aria-label="Workflow definition"]');
  await source.fill(draft);
  await button(page, "Convert to JSON").click();
  const changed = (await source.inputValue()).replace("Billing", "Monthly");
  await source.fill(changed);
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(page, "Restore original YAML").click();
  await expect(source).toHaveValue(changed);
  page.once("dialog", (dialog) => dialog.accept());
  await button(page, "Restore original YAML").click();
  await expect(source).toHaveValue(draft);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await button(page, "Discard").click();
  await expect(button(page, "New workflow")).toBeVisible();
});

test("blocked editor still opens both snapshots and anchors old and new selections", async ({
  page,
}) => {
  const writes = await fixturePage(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.route(/\/ReviewEditor[^/]*\.js$/, (route) => route.abort());
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await button(page, "Open the diff editor").click();
  const textarea = page.getByLabel("New file contents");
  await expect(textarea).toHaveValue(current);
  await textarea.evaluate((element: HTMLTextAreaElement) =>
    element.setSelectionRange(0, element.value.indexOf("const value2"))
  );
  await button(page, "Note selection").click();
  await expect(page.getByLabel("Attach to")).toHaveValue("new");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("1");
  await expect(page.getByLabel("To", { exact: true })).toHaveValue("2");
  await page.getByLabel("Feedback for the agent").fill("Check these lines");
  await button(page, "Save note").click();
  await button(page, "Old file").click();
  const before = page.getByLabel("Old file contents");
  await expect(before).toHaveValue(old);
  await before.focus();
  await before.evaluate((element: HTMLTextAreaElement) =>
    element.setSelectionRange(element.value.indexOf("value6"), element.value.indexOf("value7"))
  );
  await before.press("Control+Enter");
  await expect(page.getByLabel("Attach to")).toHaveValue("old");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("7");
  expect(writes).toEqual([]);
});

test("moves between changes without touching either file", async ({ page }) => {
  const writes = await fixturePage(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await expect(page.getByText("2 changes", { exact: true })).toBeVisible();
  const line = page.locator(".monaco-diff-editor .modified .active-line-number");
  await button(page, "Next change").focus();
  await page.keyboard.press("Enter");
  await expect(line).toHaveText("7");
  await page.keyboard.press("Enter");
  await expect(line).toHaveText("71");
  await button(page, "Previous change").click();
  await expect(line).toHaveText("7");
  await button(page, "Show spaces and tabs").click();
  await expect(button(page, "Show spaces and tabs")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Unified").click();
  await expect(button(page, "Split")).toBeVisible();
  expect(writes).toEqual([]);
});
