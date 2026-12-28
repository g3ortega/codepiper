import { expect, type Page, test } from "@playwright/test";

const head = "a".repeat(40);
const base = "b".repeat(40);
const parent = "c".repeat(40);
const path = "src/total amount.ts";
const nextPath = "src/mañana & después.ts";
const oldPath = "src/legacy → old.ts";
const createdAt = "2026-01-10T12:00:00Z";

function status(path: string, indexStatus = "", workTreeStatus = "M") {
  return {
    path,
    indexStatus,
    workTreeStatus,
    isRenamed: false,
    isUntracked: workTreeStatus === "?",
  };
}

async function fixture(page: Page) {
  const changes = [status(path, "M"), status(nextPath, "?", "?"), status("removed.ts", "D", "")];
  const files = new Map([
    [`${head}/${path}`, "const oldValue = 100;\n"],
    [`INDEX/${path}`, "const stagedValue = 200;\nconst label = 'example';\n"],
    [`WORKING_TREE/${path}`, "const currentValue = 300;\nconst label = 'example';\n"],
    [`WORKING_TREE/${nextPath}`, "const draftValue = 400;\n"],
    [`${head}/removed.ts`, "const originalValue = 500;\n"],
    [`${parent}/${oldPath}`, "const beforeRename = 600;\n"],
    [`${head}/${nextPath}`, "const afterRename = 700;\n"],
  ]);
  const session = (id: string) => ({
    id,
    cwd: `/tmp/${id}`,
    provider: "opencode",
    status: "STOPPED",
    createdAt,
    updatedAt: createdAt,
  });
  const reads: string[] = [];
  const writes: string[] = [];
  const comparisons: [string | null, string | null][] = [];
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.addInitScript(() => {
    const copies: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => copies.push(text),
        readText: async () => copies.join("\n"),
      },
    });
  });
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() !== "GET" && !pathname.includes("/notifications/")) writes.push(pathname);
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [session("fixture"), session("other")] },
      "/api/sessions/fixture": { session: session("fixture") },
      "/api/sessions/fixture/policy-sets": { policySets: [] },
      "/api/sessions/fixture/effective-policies": { policies: [] },
      "/api/sessions/other": { session: session("other") },
      "/api/providers": { providers: [] },
      "/api/policy-sets": { policySets: [] },
      "/api/policies": { policies: [] },
    };
    if (pathname in responses) return route.fulfill({ json: responses[pathname] });
    const endpoint = pathname.split("/git/")[1];
    if (endpoint === "status")
      return route.fulfill({ json: { status: changes, branch: "feature", head } });
    if (endpoint === "branches")
      return route.fulfill({ json: { branches: ["feature", "main"], currentBranch: "feature" } });
    if (endpoint === "log")
      return route.fulfill({
        json: {
          log: [
            {
              hash: head,
              shortHash: "aaaaaaa",
              author: "Reviewer",
              date: createdAt,
              message: "Rename totals",
            },
            {
              hash: parent,
              shortHash: "ccccccc",
              author: "Reviewer",
              date: createdAt,
              message: "Initial commit",
            },
          ],
        },
      });
    if (endpoint === "diff-stat") {
      comparisons.push([searchParams.get("ref"), searchParams.get("base")]);
      const root = searchParams.get("ref") === parent;
      return route.fulfill({
        json: {
          files: [
            root
              ? { path: oldPath, additions: 1, deletions: 0, status: "A" }
              : { path: nextPath, origPath: oldPath, status: "R", additions: 1, deletions: 1 },
          ],
          originalRef: root ? null : parent,
          modifiedRef: root ? parent : head,
        },
      });
    }
    if (endpoint === "file") {
      const key = `${searchParams.get("ref")}/${searchParams.get("path")}`;
      reads.push(key);
      if (files.has(key)) return route.fulfill({ json: { content: files.get(key) } });
    }
    return route.fulfill({ status: 404, json: { error: "Fixture unavailable" } });
  });
  return { files, reads, writes, comparisons, changes, errors };
}

function button(page: Page, name: string | RegExp) {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

async function addNote(page: Page, text: string) {
  await button(page, "Add note").click();
  await page.getByLabel("Feedback for the agent").fill(text);
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("dialog", { name: "Add review note" })).toBeHidden();
}

test("reviews both versions of one file, batches notes and copies exactly the preview", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  const staged = button(page, `Staged ${path}`);
  await staged.focus();
  await page.keyboard.press("Enter");
  const old = page.locator(".monaco-diff-editor .original .view-lines");
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await expect(old).toContainText("oldValue");
  await expect(modified).toContainText("stagedValue");
  await page.locator(".monaco-diff-editor .original .line-numbers").first().click();
  await expect(page.getByLabel("Attach to")).toHaveValue("old");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("1");
  await page.getByLabel("Feedback for the agent").fill("Please preserve the rounding rule.");
  await page.keyboard.press("Control+Enter");
  await button(page, "Mark reviewed").click();
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  await button(page, "Next file").click();
  await expect(old).toContainText("originalValue");
  await button(page, "Next file").click();
  await expect(old).toContainText("stagedValue");
  await expect(modified).toContainText("currentValue");
  await expect(button(page, "Mark reviewed")).toBeVisible();
  await button(page, "Add note").click();
  await page.getByLabel("Attach to").selectOption("new");
  await page.getByLabel("To", { exact: true }).fill("3");
  await expect(button(page, "Save note")).toBeDisabled();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("from 1 to 2");
  await page.getByLabel("To", { exact: true }).fill("2");
  await page.getByLabel("Feedback for the agent").fill("Test a negative amount.");
  await button(page, "Save note").click();
  await button(page, `Untracked ${nextPath}`).click();
  await expect(modified).toContainText("draftValue");
  await addNote(page, "Explain this helper.");
  await page.getByRole("tab", { name: "Policies" }).click();
  await page.getByRole("tab", { name: "Git" }).click();
  await button(page, "Notes (3)").click();
  await button(page, "Edit").last().click();
  await page.getByLabel("Feedback for the agent").fill("Document the new helper.");
  await button(page, "Save note").click();
  await button(page, "Preview prompt").click();
  const preview = await page.getByRole("textbox", { name: "Feedback prompt" }).inputValue();
  expect(preview).toContain(`"${path}" · Old line 1`);
  expect(preview).toContain("Staged on");
  expect(preview).toContain("Unstaged on");
  expect(preview).toContain(`"${path}" · New lines 1–2`);
  expect(preview).toContain(`"${nextPath}" · Whole file`);
  expect(preview).toContain("Document the new helper.");
  expect(preview).not.toContain("Explain this helper.");
  expect(preview).not.toMatch(/oldValue|currentValue|draftValue|stagedValue/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  await button(page, "Copy prompt").click();
  await expect(page.getByText("Prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(preview);
  expect(data.writes).toEqual([]);
  expect(data.reads).not.toContain("INDEX/removed.ts");
  expect(data.reads).not.toContain(`INDEX/${nextPath}`);
  expect(JSON.stringify(await page.evaluate(() => [localStorage, sessionStorage]))).not.toMatch(
    /rounding rule|negative amount|draftValue|helper/
  );
  expect(data.errors).toEqual([]);
});

test("a late file response and a missing side never become a different file's diff", async ({
  page,
}) => {
  const data = await fixture(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayed = false;
  await page.route("**/git/file?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("ref") === head) {
      delayed = true;
      await pending;
      return route.fulfill({ json: { content: "DO_NOT_DISPLAY" } });
    }
    return route.fallback();
  });
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await expect.poll(() => delayed).toBe(true);
  await button(page, `Untracked ${nextPath}`).click();
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await expect(modified).toContainText("draftValue");
  const complete = page.waitForResponse(
    (response) => new URL(response.url()).searchParams.get("ref") === head
  );
  release();
  await complete;
  await expect(modified).toContainText("draftValue");
  await expect(page.getByText("DO_NOT_DISPLAY")).toHaveCount(0);
  data.files.delete(`WORKING_TREE/${path}`);
  await button(page, `Unstaged ${path}`).click();
  await expect(page.getByRole("region", { name: "Git review" }).getByRole("alert")).toContainText(
    "Could not read this change"
  );
  await expect(button(page, "Add note")).toHaveCount(0);
  data.files.set(`WORKING_TREE/${path}`, "const restoredValue = 0;\n");
  await button(page, "Retry").click();
  await expect(modified).toContainText("restoredValue");
  expect(data.errors).toEqual([]);
});

test("rechecks content before copying, excludes stale and removed notes, and offers manual copy", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "An obsolete request.");
  await button(page, "Mark reviewed").click();
  await button(page, `Staged ${path}`).click();
  await addNote(page, "Keep this feedback.");
  await button(page, "Notes (2)").click();
  await button(page, "Preview prompt").click();
  await expect(button(page, "Copy prompt")).toBeEnabled();
  data.files.set(`WORKING_TREE/${nextPath}`, "const changedValue = 1;\n");
  await button(page, "Copy prompt").click();
  await expect(page.getByText(/The files changed/)).toBeVisible();
  await expect(page.getByText(/Outdated\./)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  await button(page, "Preview prompt").click();
  const prompt = page.getByRole("textbox", { name: "Feedback prompt" });
  await expect(prompt).toHaveValue(/Keep this feedback/);
  await expect(prompt).not.toHaveValue(/obsolete request/);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await button(page, "Copy prompt").click();
  await expect(page.getByText(/Clipboard unavailable/)).toBeVisible();
  expect(
    await prompt.evaluate(
      (el: HTMLTextAreaElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length
    )
  ).toBe(true);
  await button(page, "Close").click();
  await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
  await button(page, /Untracked .*mañana/).click();
  await expect(page.locator(".monaco-diff-editor .modified .view-lines")).toContainText(
    "changedValue"
  );
  await button(page, "Notes (2)").click();
  await button(page, "Attach to current file").click();
  await button(page, "Save note").click();
  await button(page, "Preview prompt").click();
  await expect(prompt).toHaveValue(/obsolete request/);
  await button(page, "Close").click();
  data.changes.splice(1, 1);
  await button(page, "Refresh changes").click();
  await expect(page.getByText(/no longer listed/)).toBeVisible();
  await expect(button(page, "Add note")).toHaveCount(0);
  await button(page, "Notes (2)").click();
  await expect(page.getByText(/Outdated\./)).toBeVisible();
  await button(page, "Remove").first().click();
  await button(page, "Keep").click();
  await button(page, "Remove").first().click();
  await button(page, "Remove note").click();
  await expect(page.getByText("An obsolete request.")).toHaveCount(0);
  await button(page, "Close").click();
  await expect(button(page, "Notes (1)")).toBeVisible();
  expect(data.errors).toEqual([]);
  expect(data.writes).toEqual([]);
});

test("a parallel session link compares its merge base to the exact head, then reviews the initial commit", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto(`/sessions/fixture/git?base=${base}`);
  await button(page, `Branch ${nextPath}`).click();
  const old = page.locator(".monaco-diff-editor .original .view-lines");
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await expect(old).toContainText("beforeRename");
  await expect(modified).toContainText("afterRename");
  expect(data.comparisons).toContainEqual(["HEAD", base]);
  expect(data.reads).toContain(`${parent}/${oldPath}`);
  expect(data.reads).toContain(`${head}/${nextPath}`);
  await addNote(page, "Confirm the migration.");
  await button(page, "Commits").click();
  await expect(page).toHaveURL(/\/sessions\/fixture\/git$/);
  await button(page, /Initial commit/).click();
  await button(page, `Commit ${oldPath}`).click();
  await expect(modified).toContainText("beforeRename");
  await button(page, "Add note").click();
  await expect(page.getByRole("option", { name: "Old lines" })).toHaveCount(0);
  await page.getByLabel("Feedback for the agent").fill("Check the starting value.");
  await button(page, "Save note").click();
  await button(page, "Notes (2)").click();
  await button(page, "Preview prompt").click();
  const prompt = await page.getByRole("textbox", { name: "Feedback prompt" }).inputValue();
  expect(prompt).toContain(`"${oldPath}" → "${nextPath}"`);
  expect(prompt).toContain(`Branch from "${base}" · cccccccccc → aaaaaaaaaa`);
  expect(prompt).toContain("Commit · Absent → cccccccccc");
  expect(data.errors).toEqual([]);
  await page.goto("/sessions/fixture/git?base=main");
  await expect(button(page, `Staged ${path}`)).toBeVisible();
  expect(data.comparisons.some(([, value]) => value === "main")).toBe(false);
});

test.describe("phone review", () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true });

  test("switches files, protects a draft, and clears private notes on another session", async ({
    page,
  }) => {
    const data = await fixture(page);
    await page.goto("/sessions/fixture/git");
    const review = page.getByRole("region", { name: "Git review" });
    const fits = () => review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(await fits()).toBe(true);
    await page.getByLabel("Filter changed files").fill("mañana");
    await button(page, `Untracked ${nextPath}`).tap();
    await expect(button(page, "Split")).toBeVisible();
    await expect(button(page, "Add note")).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => review.locator(".monaco-diff-editor").evaluate((el) => el.clientHeight))
      .toBeGreaterThan(100);
    await button(page, "Add note").tap();
    const dialog = page.getByRole("dialog", { name: "Add review note" });
    await dialog.getByLabel("Attach to").selectOption("new");
    await dialog.getByLabel("Feedback for the agent").fill("Private fixture feedback.");
    await page.keyboard.press("Escape");
    await button(page, "Keep editing").tap();
    await expect(dialog.getByLabel("Feedback for the agent")).toHaveValue(
      "Private fixture feedback."
    );
    await button(page, "Save note").tap();
    await button(page, "Back to files").tap();
    await page.getByLabel("Filter changed files").fill("");
    await button(page, "Staged removed.ts").tap();
    await button(page, "Add note").tap();
    await expect(dialog.getByRole("option", { name: "New lines" })).toHaveCount(0);
    await dialog.getByLabel("Attach to").selectOption("old");
    await dialog.getByLabel("Feedback for the agent").fill("Check why this was removed.");
    await button(page, "Save note").tap();
    expect(await fits()).toBe(true);
    await button(page, "Notes (2)").tap();
    await button(page, "Preview prompt").tap();
    await expect(button(page, "Copy prompt")).toBeInViewport({ ratio: 1 });
    await button(page, "Close").tap();
    await page.evaluate(() => {
      history.pushState(null, "", "/sessions/other/git");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(button(page, "Notes (0)")).toBeVisible();
    await expect(page.getByText(/Private fixture feedback/)).toHaveCount(0);
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
    expect(data.errors).toEqual([]);
  });
});

test("long reviews keep the file list scrollable and release the editor between files", async ({
  page,
}) => {
  const data = await fixture(page);
  data.changes.push(...Array.from({ length: 60 }, (_, i) => status(`parts/file-${i}.ts`)));
  await page.goto("/sessions/fixture/git");
  const review = page.getByRole("region", { name: "Git review" });
  await button(page, "Unstaged parts/file-59.ts").scrollIntoViewIfNeeded();
  await expect(button(page, "Refresh changes")).toBeInViewport();
  expect(await review.evaluate((el) => el.clientHeight <= window.innerHeight)).toBe(true);
  for (let n = 0; n < 3; n++) {
    await button(page, `Untracked ${nextPath}`).click();
    await expect(review.locator(".modified .view-lines")).toContainText("draftValue");
    await button(page, `Staged ${path}`).click();
    await expect(review.locator(".modified .view-lines")).toContainText("stagedValue");
  }
  await page.setViewportSize({ width: 360, height: 640 });
  await button(page, "Back to files").click();
  await button(page, "Unstaged parts/file-59.ts").scrollIntoViewIfNeeded();
  await expect(button(page, "Refresh changes")).toBeInViewport();
  expect(await review.evaluate((el) => el.clientHeight <= window.innerHeight)).toBe(true);
  expect(data.errors).toEqual([]);
});

test("a magnified small phone can scroll to the review and reach the editor", async ({ page }) => {
  const data = await fixture(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  const editor = page.locator(".monaco-diff-editor");
  await expect(editor).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await editor.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(editor).toBeInViewport({ ratio: 0.8 });
  expect(await editor.evaluate((el) => el.clientHeight)).toBeGreaterThan(100);
  await button(page, "Add note").click();
  await page.getByLabel("Feedback for the agent").fill("Remember the high-contrast case.");
  await button(page, "Save note").click();
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  await button(page, "Copy prompt").click();
  await expect(page.getByText("Prompt copied.")).toBeVisible();
  expect(data.errors).toEqual([]);
});

test("rapid comparison switches keep the latest commit and a keyboard selection's side", async ({
  page,
}) => {
  const data = await fixture(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayed = false;
  await page.route("**/git/diff-stat?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("ref") === head) {
      delayed = true;
      await pending;
    }
    return route.fallback();
  });
  await page.goto("/sessions/fixture/git");
  await button(page, "Commits").click();
  await button(page, /Rename totals/).click();
  await expect.poll(() => delayed).toBe(true);
  await button(page, /Initial commit/).click();
  await button(page, `Commit ${oldPath}`).click();
  const complete = page.waitForResponse((response) =>
    response.url().includes(`diff-stat?ref=${head}`)
  );
  release();
  await complete;
  await expect(button(page, `Commit ${nextPath}`)).toHaveCount(0);
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await expect(modified).toContainText("beforeRename");
  await modified.locator(".view-line").first().click();
  await page.keyboard.press("Control+Enter");
  await expect(page.getByLabel("Attach to")).toHaveValue("new");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("1");
  await button(page, "Cancel").click();
  await expect(button(page, "Notes (0)")).toBeVisible();
  expect(data.errors).toEqual([]);
});

test("a failed recheck never copies unverified text and recovers without losing the review", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "Double-check this calculation.");
  await button(page, "Notes (1)").click();
  await expect(button(page, "Preview prompt")).toBeEnabled();
  data.files.set(`WORKING_TREE/${nextPath}`, "Updated after opening the notes.");
  await button(page, "Preview prompt").click();
  await expect(page.getByText(/The files changed/)).toBeVisible();
  await expect(button(page, "Preview prompt")).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "Feedback prompt" })).toHaveCount(0);
  await button(page, "Close").click();
  data.files.set(`WORKING_TREE/${nextPath}`, "const draftValue = 400;\n");
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  await expect(button(page, "Copy prompt")).toBeEnabled();
  data.files.delete(`WORKING_TREE/${nextPath}`);
  await button(page, "Copy prompt").click();
  await expect(page.getByText(/Could not check the latest changes/)).toBeVisible();
  await expect(button(page, "Copy prompt")).toBeDisabled();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  data.files.set(`WORKING_TREE/${nextPath}`, "const draftValue = 400;\n");
  await button(page, "Try again").click();
  await button(page, "Preview prompt").click();
  await button(page, "Copy prompt").click();
  await expect(page.getByText("Prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "Double-check this calculation."
  );
  expect(data.errors).toEqual([]);
});
