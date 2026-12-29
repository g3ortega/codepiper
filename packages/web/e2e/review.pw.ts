import { createHash } from "node:crypto";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";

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

async function fixture(page: Page, live = false, auth = { signedIn: true }) {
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
    status: live ? "RUNNING" : "STOPPED",
    createdAt,
    updatedAt: createdAt,
  });
  const sessions = [session("fixture"), session("other")];
  let socket: WebSocketRoute;
  const reads: string[] = [];
  const writes: string[] = [];
  const comparisons: [string | null, string | null][] = [];
  const checks = { fail: false, count: 0 };
  const hash = (key: string) => {
    const text = files.get(key);
    return text === undefined ? undefined : createHash("sha256").update(text).digest("hex");
  };
  const listed = (paths: string[] = []) =>
    changes.map((change) => ({
      ...change,
      headHash: hash(`${head}/${change.path}`),
      indexHash: hash(`INDEX/${change.path}`),
      stamp: hash(`WORKING_TREE/${change.path}`),
      ...(paths.includes(change.path) && {
        workTreeHash: hash(`WORKING_TREE/${change.path}`) ?? null,
      }),
    }));
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.addInitScript(() => {
    const copies: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        // Monaco queues a promised clipboard item on WebKit and cancels it on the next gesture.
        write: async (items: ClipboardItem[]) => {
          for (const item of items) {
            const blob = await item.getType("text/plain");
            copies.push(await blob.text());
          }
        },
        writeText: async (text: string) => copies.push(text),
        readText: async () => copies.join("\n"),
      },
    });
  });
  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
  });
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() !== "GET" && !/\/notifications\/|\/git\/versions$/.test(pathname))
      writes.push(pathname);
    if (pathname === "/api/auth/logout") auth.signedIn = false;
    if (pathname === "/api/auth/login") auth.signedIn = true;
    const responses: Record<string, unknown> = {
      "/api/auth/login": { ok: true },
      "/api/auth/logout": { ok: true },
      "/api/auth/status": { authenticated: auth.signedIn, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions },
      "/api/sessions/fixture": { session: sessions[0] },
      "/api/sessions/fixture/policy-sets": { policySets: [] },
      "/api/sessions/fixture/effective-policies": { policies: [] },
      "/api/sessions/other": { session: sessions[1] },
      "/api/providers": { providers: [] },
      "/api/parallel": { groups: [] },
      "/api/analytics/overview": { totalMessages: 0, totalTokens: 0 },
      "/api/policy-sets": { policySets: [] },
      "/api/policies": { policies: [] },
    };
    if (pathname in responses) return route.fulfill({ json: responses[pathname] });
    const endpoint = pathname.split("/git/")[1];
    if (endpoint === "status")
      return route.fulfill({ json: { status: listed(), branch: "feature", head } });
    if (endpoint === "versions") {
      checks.count++;
      if (checks.fail)
        return route.fulfill({ status: 500, json: { error: "Fixture unavailable" } });
      const { paths } = request.postDataJSON();
      return route.fulfill({ json: { status: listed(paths), branch: "feature", head } });
    }
    if (endpoint === "diff")
      return route.fulfill({
        json: { diff: `--- a/x\n+++ b/x\n@@ -1 +1 @@\n-before\n+after ${searchParams}\n` },
      });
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
      if (files.has(key))
        return route.fulfill({ json: { content: files.get(key), hash: hash(key) } });
    }
    return route.fulfill({ status: 404, json: { error: "Fixture unavailable" } });
  });
  return {
    files,
    reads,
    writes,
    comparisons,
    changes,
    checks,
    errors,
    sessions,
    send: (event: object) => socket.send(JSON.stringify({ topic: "sessions", ...event })),
  };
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
      return route.fulfill({ json: { content: "DO_NOT_DISPLAY", hash: "late" } });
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
    await expect(page.getByText("const draftValue = 400;")).toBeVisible();
    await expect(review.locator(".monaco-diff-editor")).toHaveCount(0);
    await button(page, "Open the diff editor").tap();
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
    await interruptReview(page);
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
  await expect(page.getByText(/after staged=true/)).toBeVisible();
  await button(page, "Open the diff editor").click();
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
  data.checks.fail = true;
  await button(page, "Copy prompt").click();
  await expect(page.getByText(/Could not check the latest changes/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Feedback prompt" })).toHaveCount(0);
  await expect(button(page, "Preview prompt")).toBeDisabled();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  data.checks.fail = false;
  await button(page, "Try again").click();
  await button(page, "Preview prompt").click();
  await button(page, "Copy prompt").click();
  await expect(page.getByText("Prompt copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "Double-check this calculation."
  );
  expect(data.errors).toEqual([]);
});

async function switchReview(page: Page, session: string) {
  await button(page, "Switch sessions").click();
  await page.getByRole("link", { name: new RegExp(`Git review for ${session}`, "i") }).click();
  await expect(page).toHaveURL(`/sessions/${session}/git`);
  await expect(page.getByRole("region", { name: "Git review" })).toBeVisible();
}

async function interruptReview(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, "", "/sessions/other/git");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("heading", { name: "other", exact: true })).toBeVisible();
}

test("pauses an unfinished range, switches sessions, and resumes without mixing reviews", async ({
  page,
}) => {
  const data = await fixture(page, true);
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await addNote(page, "Check the stage.");
  await button(page, "Mark reviewed").click();
  await button(page, `Unstaged ${path}`).click();
  await button(page, "Add note").click();
  await page.getByLabel("Attach to").selectOption("new");
  await page.getByLabel("To", { exact: true }).fill("2");
  const text = "Explain the fee.\nKeep the example.  ";
  await page.getByLabel("Feedback for the agent").fill(text);
  await button(page, "Pause").click();
  await page.getByRole("tab", { name: "Policies" }).click();
  await page.getByRole("tab", { name: "Git" }).click();
  await expect(button(page, "Resume draft")).toBeVisible();

  await switchReview(page, "other");
  await expect(button(page, "Notes (0)")).toBeVisible();
  await expect(button(page, "Resume draft")).toHaveCount(0);
  await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
  await button(page, `Staged ${path}`).click();
  await addNote(page, "Private to other.");
  await switchReview(page, "fixture");
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  await button(page, "Notes (1)").click();
  await expect(button(page, "Preview prompt")).toBeDisabled();
  await button(page, "Resume draft").click();
  await expect(page.getByLabel("Feedback for the agent")).toHaveValue(text);
  await expect(page.getByLabel("Attach to")).toHaveValue("new");
  await expect(page.getByLabel("To", { exact: true })).toHaveValue("2");
  await button(page, "Save note").click();
  await button(page, "Preview prompt").click();
  const prompt = await page.getByRole("textbox", { name: "Feedback prompt" }).inputValue();
  expect(prompt).toContain("New lines 1–2");
  expect(prompt).toContain("Check the stage.");
  expect(prompt).toContain("Explain the fee.");
  expect(prompt).not.toContain("Private to other.");
  await button(page, "Close").click();
  await switchReview(page, "other");
  await button(page, "Notes (1)").click();
  await expect(page.getByRole("dialog")).toContainText("Private to other.");
  await expect(page.getByRole("dialog")).not.toContainText("Check the stage.");
  expect(
    JSON.stringify(await page.evaluate(() => [localStorage, sessionStorage, history.state]))
  ).not.toMatch(/Private to other|Check the stage|Keep the example|stagedValue|currentValue/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  expect(data.writes).toEqual([]);
  expect(data.errors).toEqual([]);
});

test("an interrupted edit keeps invalid fields and rechecks both versions of a partially staged file", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await button(page, "Mark reviewed").click();
  await button(page, `Unstaged ${path}`).click();
  await button(page, "Mark reviewed").click();
  await addNote(page, "Keep me until the edit is saved.");
  await button(page, "Notes (1)").click();
  await button(page, "Edit").click();
  await page.getByLabel("Attach to").selectOption("new");
  await page.getByLabel("From", { exact: true }).fill("");
  await page.getByLabel("To", { exact: true }).fill("2");
  await page.getByLabel("Feedback for the agent").fill("An interrupted edit.");
  await interruptReview(page);
  data.files.set(`WORKING_TREE/${path}`, "const value = 3;\nconst label = 'changed';\n");
  const count = data.checks.count;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/git/versions", async (route) => {
    await hold;
    return route.fallback();
  });
  await page.goBack();
  await expect(page.getByText("Checking reviewed files…")).toBeVisible();
  await expect(page.getByText("2 of 4 reviewed")).toHaveCount(0);
  release();
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  await expect(button(page, `Staged ${path}, reviewed`)).toBeVisible();
  expect(data.checks.count).toBe(count + 1);
  await button(page, "Resume draft").click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("To", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("Feedback for the agent")).toHaveValue("An interrupted edit.");
  await expect(button(page, "Save note")).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText("This file changed");
  await page.getByLabel("From", { exact: true }).fill("1");
  await button(page, "Save note").click();
  await button(page, "Notes (1)").click();
  await expect(page.getByText("An interrupted edit.")).toBeVisible();
  await expect(page.getByText(/Outdated\./)).toBeVisible();
  await expect(button(page, "Preview prompt")).toBeDisabled();
  expect(data.errors).toEqual([]);
});

test("clear, reload and sign-out erase private notes, drafts and progress", async ({ page }) => {
  const data = await fixture(page, true);
  await page.goto("/sessions/fixture/git");
  async function prepare() {
    await button(page, `Staged ${path}`).click();
    await addNote(page, "Local feedback.");
    await button(page, "Mark reviewed").click();
    await button(page, "Add note").click();
    await page.getByLabel("Feedback for the agent").fill("An unfinished thought.");
    await button(page, "Pause").click();
  }
  async function expectEmpty() {
    await expect(button(page, "Notes (0)")).toBeVisible();
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
    await expect(button(page, "Resume draft")).toHaveCount(0);
  }
  await prepare();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Dashboard" })
    .click();
  const progress = page.getByRole("link", { name: /Continue review/ });
  await expect(progress).toHaveAttribute("href", "/sessions/fixture/git");
  await expect(progress).toContainText("Unfinished note");
  await expect(progress).toContainText("1 saved note");
  await expect(progress).toContainText("1 mark to recheck");
  await expect(page.getByRole("main")).not.toContainText(
    /Local feedback|unfinished thought|total amount|stagedValue/
  );
  await progress.click();
  await expect(button(page, "Resume draft")).toBeVisible();
  await button(page, "Notes (1)").click();
  await button(page, "Clear review").click();
  await button(page, "Keep review").click();
  await expect(page.getByRole("dialog")).toContainText("Local feedback.");
  await button(page, "Clear review").click();
  await button(page, "Discard review").click();
  await expectEmpty();
  await prepare();
  await page.reload();
  await expectEmpty();
  await prepare();
  await switchReview(page, "other");
  await button(page, "Sign out").click();
  await page.getByLabel("Password").fill("isolated fixture");
  await page.getByLabel("Authenticator Code").fill("123456");
  await button(page, "Sign in").click();
  await switchReview(page, "fixture");
  await expectEmpty();
  expect(data.errors).toEqual([]);
});

test("signing out in another tab closes the review even when an older auth check finishes late", async ({
  page,
  context,
}) => {
  const auth = { signedIn: true };
  const data = await fixture(page, true, auth);
  const sibling = await context.newPage();
  const other = await fixture(sibling, true, auth);
  await sibling.goto("/");
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await addNote(page, "Only in this review.");
  await button(page, "Add note").click();
  await page.getByLabel("Feedback for the agent").fill("Draft in the first tab");
  await page.evaluate(() => {
    sessionStorage.setItem("codepiper.pending-session.v1", crypto.randomUUID());
    sessionStorage.setItem("codepiper:input:fixture", "Unsent terminal input");
    sessionStorage.setItem("codepiper:input:other", "Other terminal input");
    sessionStorage.setItem("unrelated", "preserve");
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/auth/status",
    async (route) => {
      await held;
      return route.fulfill({
        json: { authenticated: true, setupRequired: false, mfaEnabled: true },
      });
    },
    { times: 1 }
  );
  const checking = page.waitForRequest("**/api/auth/status");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const request = await checking;
  await button(sibling, "Sign out").click();
  await expect(sibling.getByLabel("Password")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.getByLabel("Feedback for the agent")).toHaveCount(0);
  const response = page.waitForResponse((reply) => reply.request() === request);
  release();
  await (await response).finished();
  expect(await page.evaluate(() => ({ ...sessionStorage }))).toEqual({ unrelated: "preserve" });
  await page.getByLabel("Password").fill("isolated fixture");
  await page.getByLabel("Authenticator Code").fill("123456");
  await button(page, "Sign in").click();
  await expect(button(page, "Notes (0)")).toBeVisible();
  await expect(button(page, "Resume draft")).toHaveCount(0);
  expect([...data.errors, ...other.errors]).toEqual([]);
});

test("an unavailable auth check preserves the draft until a return confirms sign-out", async ({
  page,
}) => {
  const auth = { signedIn: true };
  const data = await fixture(page, true, auth);
  await page.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", {
      value: class {
        constructor() {
          throw new DOMException("Channel blocked", "SecurityError");
        }
      },
    });
  });
  await page.goto("/sessions/fixture/git");
  await button(page, `Staged ${path}`).click();
  await button(page, "Add note").click();
  const draft = page.getByLabel("Feedback for the agent");
  await draft.fill("Keep this after an outage");
  await page.route("**/api/auth/status", (route) => route.fulfill({ status: 503, json: {} }), {
    times: 1,
  });
  const unavailable = page.waitForResponse("**/api/auth/status");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect((await unavailable).status()).toBe(503);
  await expect(draft).toHaveValue("Keep this after an outage");
  auth.signedIn = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(draft).toHaveCount(0);
  expect(data.errors).toEqual([]);
});

test("a failed logout keeps local input and a blocked broadcast cannot undo a confirmed logout", async ({
  page,
}) => {
  const data = await fixture(page);
  const launch = "4c9a2dcb-d6ac-41c4-a6f8-2117daa58ee2";
  await page.addInitScript(() => {
    BroadcastChannel.prototype.postMessage = () => {
      throw new DOMException("Send blocked", "InvalidStateError");
    };
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ status: 503, json: {} }), {
    times: 1,
  });
  await page.goto(`/parallel?run=new&launch=${launch}`);
  const key = "codepiper:input:fixture";
  await page.evaluate((key) => sessionStorage.setItem(key, "Keep this input"), key);
  await button(page, "Sign out").click();
  await expect(page.getByText(/Couldn’t confirm sign-out/)).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe("Keep this input");
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.getByLabel("Authenticator Code")).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
  expect(new URL(page.url()).searchParams.get("launch")).toBe(launch);
  expect(data.errors).toEqual([]);
});

test("a session expiring without a removal event closes its commit preview and keeps other reviews", async ({
  page,
}) => {
  await page.clock.install();
  const data = await fixture(page, true);
  await page.goto("/sessions/other/git");
  await button(page, `Staged ${path}`).click();
  await addNote(page, "Keep this unrelated note.");
  await switchReview(page, "fixture");
  await button(page, "Commits").click();
  await button(page, /Initial commit/).click();
  await button(page, `Commit ${oldPath}`).click();
  await addNote(page, "Private commit note.");
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  const prompt = page.getByRole("textbox", { name: "Feedback prompt" });
  await expect(prompt).toHaveValue(/Private commit note/);
  let failure = 503;
  await page.route("**/api/sessions/fixture", (route) =>
    failure ? route.fulfill({ status: failure, json: { error: "Unavailable" } }) : route.fallback()
  );
  const unavailable = page.waitForResponse("**/api/sessions/fixture");
  await page.clock.fastForward(5_500);
  expect((await unavailable).status()).toBe(503);
  await expect(page.getByText(/Last known status/)).toBeAttached();
  await expect(prompt).toHaveValue(/Private commit note/);
  failure = 404;
  await page.route("**/api/sessions", (route) =>
    route.fulfill({ json: { sessions: data.sessions.slice(1) } })
  );
  const list = page.waitForResponse("**/api/sessions");
  await page.clock.fastForward(5_500);
  await expect(page.getByText(/Session not found/)).toBeVisible();
  await list;
  await expect(prompt).toHaveCount(0);
  await expect(button(page, "Copy prompt")).toHaveCount(0);
  failure = 0;
  await button(page, "Retry session").click();
  await expect(button(page, "Notes (0)")).toBeVisible();
  await switchReview(page, "other");
  await button(page, "Notes (1)").click();
  await expect(page.getByRole("dialog")).toContainText("Keep this unrelated note.");
  expect(data.errors).toEqual([]);
});

test("a session removal clears its paused review even if the old ID reappears", async ({
  page,
}) => {
  const data = await fixture(page, true);
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "Remove this with my session.");
  await switchReview(page, "other");
  await button(page, "Switch sessions").click();
  const entry = page.getByRole("link", { name: /Git review for fixture/i });
  await expect(entry).toBeVisible();
  data.send({ type: "session_deleted", sessionId: "fixture" });
  await expect(entry).toHaveCount(0);
  data.send({ type: "session_created", session: data.sessions[0] });
  await entry.click();
  await expect(button(page, "Notes (0)")).toBeVisible();
  expect(data.errors).toEqual([]);
});

test("leaving during a copy check drops the preview and cancels the clipboard write", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "Retain the note only.");
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  const prompt = page.getByRole("textbox", { name: "Feedback prompt" });
  await expect(prompt).toHaveValue(/Retain the note only/);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/git/versions",
    async (route) => {
      await pending;
      return route.fallback();
    },
    { times: 1 }
  );
  const copying = page.waitForRequest("**/git/versions");
  await button(page, "Copy prompt").click();
  await copying;
  await expect(prompt).toHaveValue("");
  await interruptReview(page);
  const complete = page.waitForResponse("**/git/versions");
  release();
  await complete;
  await page.goBack();
  await expect(button(page, "Notes (1)")).toBeVisible();
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  expect(data.errors).toEqual([]);
});

test("an unavailable file hides review progress on return and retry recovers the same marks", async ({
  page,
}) => {
  const data = await fixture(page);
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "Read this again.");
  await button(page, "Mark reviewed").click();
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  await button(page, "Add note").click();
  const feedback = page.getByLabel("Feedback for the agent");
  await feedback.fill("A private thought.");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(feedback).toHaveCount(0);
  data.checks.fail = true;
  data.files.set(`WORKING_TREE/${nextPath}`, "const movedValue = 401;\n");
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.getByText(/Couldn't verify the review/)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Review progress" })).toHaveCount(0);
  await expect(button(page, "Next to review")).toHaveCount(0);
  await expect(button(page, "Notes (1)")).toBeVisible();
  data.checks.fail = false;
  data.files.set(`WORKING_TREE/${nextPath}`, "const draftValue = 400;\n");
  await button(page, "Check again").click();
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  await button(page, "Resume draft").click();
  await expect(feedback).toHaveValue("A private thought.");
  await button(page, "Cancel").click();
  await button(page, "Discard changes").click();
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  const prompt = page.getByRole("textbox", { name: "Feedback prompt" });
  await expect(prompt).toHaveValue(/Read this again/);
  await expect(prompt).not.toHaveValue(/private thought/);
  expect(data.errors).toEqual([]);
});

test("an open file that changes stays on screen, cannot be staged unread, and loads on request", async ({
  page,
}) => {
  const data = await fixture(page);
  const bodies: { paths: string[]; expected: Record<string, string | null> }[] = [];
  await page.route("**/git/stage", (route) => {
    const body = route.request().postDataJSON();
    bodies.push(body);
    const now = createHash("sha256").update(data.files.get(`WORKING_TREE/${path}`) ?? "");
    return body.expected[path] === now.digest("hex")
      ? route.fulfill({ json: { success: true } })
      : route.fulfill({
          status: 409,
          json: { error: "Some files changed after you read them.", changed: [path] },
        });
  });
  await page.goto("/sessions/fixture/git");
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await button(page, `Unstaged ${path}`).click();
  await expect(modified).toContainText("currentValue");
  await button(page, "Mark reviewed").click();
  await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  const reads = data.reads.length;
  data.files.set(`WORKING_TREE/${path}`, "const unreadValue = 301;\n");
  await button(page, `Stage ${path}`).click();
  await expect(page.getByText(`Some files changed after you read them. ${path}`)).toBeVisible();
  await expect(page.getByText("This file changed after you opened it.")).toBeVisible();
  await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
  await expect(modified).toContainText("currentValue");
  await expect(button(page, "Mark reviewed")).toHaveCount(0);
  expect(data.reads.length).toBe(reads);
  await button(page, "Load the new version").click();
  await expect(modified).toContainText("unreadValue");
  await button(page, `Stage ${path}`).click();
  await expect(page.getByText("Changes staged", { exact: true })).toBeVisible();
  expect(bodies.map((body) => body.paths)).toEqual([[path], [path]]);
  expect(data.errors).toEqual([]);
});

test("sends the notes once, and asks before a second copy when the answer is lost", async ({
  page,
}) => {
  const data = await fixture(page, true);
  const sent: { text: string; newline: boolean }[] = [];
  let answer: "refuse" | "lose" | "accept" = "refuse";
  await page.route("**/api/sessions/fixture/send", (route) => {
    sent.push(route.request().postDataJSON());
    if (answer === "lose") return route.abort();
    return answer === "accept"
      ? route.fulfill({ json: { success: true } })
      : route.fulfill({ status: 403, json: { error: "Input blocked by policy" } });
  });
  await page.goto("/sessions/fixture/git");
  await button(page, `Untracked ${nextPath}`).click();
  await addNote(page, "Round to two digits.");
  await button(page, "Notes (1)").click();
  await button(page, "Preview prompt").click();
  await button(page, "Send to this session").click();
  await expect(page.getByText("Input blocked by policy")).toBeVisible();
  await expect(page.getByText(/may have arrived/)).toHaveCount(0);
  answer = "lose";
  await button(page, "Send to this session").click();
  await expect(page.getByText(/These notes may have arrived/)).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(page, "Send to this session").click();
  expect(sent).toHaveLength(2);
  answer = "accept";
  page.once("dialog", (dialog) => dialog.accept());
  await button(page, "Send to this session").click();
  await expect(page.getByText("Sent. The next prompt skips this note.")).toBeVisible();
  await expect(button(page, "Preview prompt")).toBeDisabled();
  expect(sent).toHaveLength(3);
  expect(sent[2]).toMatchObject({ newline: true });
  expect(sent[2].text).toContain("Round to two digits.");
  await button(page, "Include again").click();
  await expect(button(page, "Preview prompt")).toBeEnabled();
  expect(data.errors).toEqual([]);
});

test("a failed editor download is tried again without losing the draft", async ({ page }) => {
  const data = await fixture(page);
  await page.route("**/assets/ReviewEditor-*.js", (route) => route.abort());
  await page.goto("/sessions/fixture/git");
  await button(page, `Unstaged ${path}`).click();
  await expect(page.getByLabel("New file contents")).toHaveValue(/currentValue/);
  await addNote(page, "Keep me.");
  await page.unroute("**/assets/ReviewEditor-*.js");
  await button(page, "Try the editor again").click();
  await expect(page.locator(".monaco-diff-editor .modified .view-lines")).toContainText(
    "currentValue"
  );
  await expect(button(page, "Notes (1)")).toBeVisible();
  expect(data.errors).toEqual([]);
});

test("a file over the limit says so and offers its patch instead of a retry", async ({ page }) => {
  const data = await fixture(page);
  await page.route("**/git/file?**", (route) =>
    route.fulfill({
      status: 413,
      json: { error: "This file is larger than the limit of 2 MiB." },
    })
  );
  await page.goto("/sessions/fixture/git");
  await button(page, `Unstaged ${path}`).click();
  await expect(page.getByText("This file is larger than the limit of 2 MiB.")).toBeVisible();
  await expect(button(page, "Retry")).toHaveCount(0);
  await button(page, "Show patch").click();
  await expect(page.getByText(/after staged=false/)).toBeVisible();
  await button(page, `Untracked ${nextPath}`).click();
  await expect(button(page, "Show patch")).toHaveCount(0);
  expect(data.errors).toEqual([]);
});
