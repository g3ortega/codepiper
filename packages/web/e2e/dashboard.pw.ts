import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";

const workflow = {
  id: "review",
  name: "Review changes",
  definition: {
    name: "Review changes",
    steps: [
      { name: "prepare", type: "log", message: "Starting review" },
      {
        name: "checks",
        type: "parallel",
        waitFor: "all",
        steps: [
          { name: "lint", type: "log", message: "Checking files" },
          { name: "test", type: "log", message: "Checking tests" },
        ],
      },
    ],
  },
  createdAt: "2026-01-10T12:00:00Z",
  updatedAt: "2026-01-10T12:00:00Z",
};

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [] },
      "/api/providers": { providers: [] },
      "/api/workflows": { workflows: [workflow] },
    };
    if (path.endsWith("/executions")) return route.fulfill({ json: { executions: [] } });
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: { error: "Unexpected API request" } });
  });
});

async function selectRange(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Time range" }).click();
  await page.getByRole("option", { name }).click();
}

test("exports only the selected dashboard snapshot and recovers from a failed chart", async ({
  page,
}) => {
  let releaseOverview!: () => void;
  const pendingOverview = new Promise<void>((resolve) => {
    releaseOverview = resolve;
  });
  let failOnce = true;
  await page.route("**/api/analytics/**", async (route) => {
    const url = new URL(route.request().url());
    const range = url.searchParams.get("range");
    if (range === "all" && url.pathname.endsWith("tool-usage") && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: "Chart unavailable" } });
    }
    const count = range === "30d" ? 30 : 7;
    if (url.pathname.endsWith("overview")) {
      if (range === "30d") await pendingOverview;
      return route.fulfill({
        json: {
          sessionsCount: count,
          activeSessions: 1,
          totalMessages: 3,
          totalTokens: 150,
          inputTokens: 100,
          outputTokens: 40,
          cacheReadTokens: 10,
          cacheCreationTokens: 0,
          cacheHitRate: 9.1,
          costEstimate: 0.02,
        },
      });
    }
    if (url.pathname.endsWith("tool-usage")) {
      return route.fulfill({ json: [{ tool: '=tool, "quoted"', count }] });
    }
    if (url.pathname.endsWith("token-usage")) {
      return route.fulfill({
        json: [
          { date: "2026-01-10", prompt: count, completion: 40, cacheRead: 10, cacheCreation: 0 },
        ],
      });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/analytics");
  const downloadButton = page.getByRole("button", { name: "Export CSV" });
  await expect(downloadButton).toBeEnabled();
  await selectRange(page, "Last 30 days");
  await expect(downloadButton).toBeDisabled();
  releaseOverview();
  await expect(downloadButton).toBeEnabled();
  const downloading = page.waitForEvent("download");
  await downloadButton.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("analytics-30d.csv");
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("30d,Overview,,,Sessions,30\r\n");
  expect(csv).toContain("30d,Token usage,2026-01-10,,Prompt tokens,30\r\n");
  expect(csv).toContain(`30d,Top tools,,"'=tool, ""quoted""",Calls,30\r\n`);
  expect(csv).not.toContain("7d,");

  await selectRange(page, "All time");
  await expect(page.getByRole("alert")).toContainText("Could not load analytics");
  await expect(downloadButton).toBeDisabled();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(downloadButton).toBeEnabled();
});

async function expectHighlighted(lines: Locator) {
  await expect
    .poll(() =>
      lines
        .locator('span[class^="mtk"]')
        .evaluateAll((spans) => new Set(spans.map((s) => s.className)).size)
    )
    .toBeGreaterThan(1);
}

test("highlights read-only Git diffs without loading editing services", async ({ page }) => {
  const files: Record<string, string> = {
    "example.ts": "const result: number = 42;",
    "example.html": "<h1>43</h1>",
    "example.css": "h1 { width: 44px; }",
  };
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.route(/\/api\/sessions\/fixture(?:\/|$)/, (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const responses: Record<string, unknown> = {
      "/api/sessions/fixture": {
        session: {
          id: "fixture",
          provider: "opencode",
          status: "STOPPED",
          cwd: "/demo",
          createdAt: workflow.createdAt,
          updatedAt: workflow.updatedAt,
        },
      },
      "/api/sessions/fixture/git/status": {
        branch: "main",
        status: Object.keys(files).map((path) => ({ path, workTreeStatus: "M" })),
      },
      "/api/sessions/fixture/git/branches": { branches: ["main"], currentBranch: "main" },
      "/api/sessions/fixture/git/log": { log: [] },
      "/api/sessions/fixture/git/file": {
        content:
          searchParams.get("ref") === "WORKING_TREE" ? files[searchParams.get("path") ?? ""] : "",
      },
    };
    if (pathname in responses) return route.fulfill({ json: responses[pathname] });
    return route.fallback();
  });

  await page.goto("/sessions/fixture/git");
  for (const [path, content] of Object.entries(files)) {
    await page.getByTitle(path).click();
    const modified = page.locator('.monaco-diff-editor .modified .view-lines[role="presentation"]');
    await expect(modified).toContainText(content);
    await expectHighlighted(modified);
  }
  expect(workers.some((url) => /(?:ts|html|css)\.worker/.test(url))).toBe(false);
});

test("edits in bundled Monaco, validates duplicate IDs and saves only a new copy", async ({
  page,
}) => {
  const posts: unknown[] = [];
  const externalScripts: string[] = [];
  const editorAssets: string[] = [];
  // Firefox can load the worker script before Playwright lists the worker.
  const workerResponses: string[] = [];
  page.on("response", (response) => {
    if (response.ok() && response.url().includes("/assets/json.worker-"))
      workerResponses.push(response.url());
  });
  page.on("request", (request) => {
    if (/\/assets\/(?:monaco|editor[.-])/.test(request.url())) editorAssets.push(request.url());
    if (request.resourceType() === "script" && request.url().startsWith("https://")) {
      externalScripts.push(request.url());
    }
  });
  await page.route("**/api/workflows", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    posts.push(body);
    return route.fulfill({ status: 201, json: { workflow: { ...workflow, ...body } } });
  });

  await page.goto("/workflows");
  await expect(page.getByText("Parallel · wait for all")).toBeVisible();
  expect(editorAssets).toEqual([]);
  await page.getByRole("button", { name: "Edit as copy" }).click();
  const dialog = page.getByRole("dialog");
  const editor = dialog.locator(".monaco-editor .view-lines");
  await expect(editor).toBeVisible();
  await expectHighlighted(editor);
  expect(editorAssets.length).toBeGreaterThan(0);
  const workerPrefix = new URL("/assets/json.worker-", page.url()).href;
  const jsonWorkerStarted = () =>
    workerResponses.some((url) => url.startsWith(workerPrefix)) ||
    page.workers().some((worker) => worker.url().startsWith(workerPrefix));
  expect(jsonWorkerStarted()).toBe(false);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("name: Review copy");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("steps: [{name: report, type: log, message: Done}]");
  await dialog.getByRole("button", { name: "Convert to JSON" }).click();
  await expect(dialog.getByRole("button", { name: "Convert to YAML" })).toBeVisible();
  await expect.poll(jsonWorkerStarted).toBe(true);
  const id = dialog.getByLabel("Workflow ID");
  const save = dialog.getByRole("button", { name: "Save as new copy" });
  await id.fill("review");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("already in use");
  expect(posts).toHaveLength(0);
  await id.fill("review-copy");
  await save.click();
  await expect(page.getByRole("heading", { name: "Review copy" })).toBeVisible();
  expect(posts).toEqual([
    {
      id: "review-copy",
      name: "Review copy",
      definition: {
        name: "Review copy",
        steps: [{ name: "report", type: "log", message: "Done" }],
      },
    },
  ]);
  expect(externalScripts).toEqual([]);
});

test("keeps the draft available on a phone when the editor bundle or validation fails", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.route(/\/monacoSetup[^/]*\.js$/, (route) => route.abort());
  await page.route("**/api/workflows", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: 422,
      json: {
        error: "Workflow definition validation failed",
        validationErrors: [{ path: "steps.check.provider", message: "Unknown provider" }],
      },
    });
  });
  await page.goto("/workflows");
  const planned = page.getByRole("button", { name: "Planned steps (2)" });
  await expect(planned).toHaveAttribute("aria-expanded", "false");
  await planned.click();
  await expect(page.getByText("Parallel · wait for all")).toBeVisible();
  expect(await page.getByRole("main").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true
  );
  await page.getByRole("button", { name: "New workflow" }).click();
  const dialog = page.getByRole("dialog");
  const definition = dialog.locator('textarea[aria-label="Workflow definition"]');
  await expect(definition).toBeVisible();
  await dialog.getByLabel("Workflow ID").fill("check");
  const source = "name: Check\nsteps:\n  - name: check\n    type: session\n    provider: example";
  await definition.fill(source);
  await dialog.getByRole("button", { name: "Create workflow" }).click();
  await expect(dialog.getByRole("alert")).toContainText("steps.check.provider");
  await expect(definition).toHaveValue(source);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("follows a selected run, refreshes active steps and cancels only after confirmation", async ({
  page,
}) => {
  const run = { id: "run-1", workflowId: workflow.id, startedAt: workflow.createdAt };
  let started = false;
  let polls = 0;
  let cancelled = false;
  await page.route("**/api/workflows/review/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/execute")) {
      expect(request.postDataJSON()).toEqual({ variables: { ready: true } });
      started = true;
      return route.fulfill({ status: 202, json: { executionId: run.id, status: "pending" } });
    }
    if (path.endsWith("/cancel")) {
      expect(path).toBe("/api/workflows/review/executions/run-1/cancel");
      cancelled = true;
      return route.fulfill({ json: { success: true } });
    }
    const status = cancelled ? "cancelled" : polls > 0 ? "running" : "pending";
    const execution = { ...run, status };
    if (path.endsWith("/executions")) {
      return route.fulfill({ json: { executions: started ? [execution] : [] } });
    }
    polls += 1;
    const steps =
      status === "pending"
        ? []
        : [{ id: 1, stepName: "recorded-step", status: "completed", sessionId: "session-1" }];
    return route.fulfill({ json: { execution, steps } });
  });

  await page.goto("/workflows");
  await page.getByRole("button", { name: "Run workflow" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Run variables/).fill("[]");
  await dialog.getByRole("button", { name: "Start run" }).click();
  await expect(dialog.getByRole("alert")).toContainText("JSON object");
  expect(started).toBe(false);
  await dialog.getByLabel(/Run variables/).fill('{"ready":true}');
  await dialog.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByText("Waiting for the first step…")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open session for recorded-step" })).toHaveAttribute(
    "href",
    "/sessions/session-1"
  );
  const cancel = page.getByRole("button", { name: "Cancel run" });
  page.once("dialog", (prompt) => prompt.dismiss());
  await cancel.click();
  expect(cancelled).toBe(false);
  page.once("dialog", (prompt) => prompt.accept());
  await cancel.click();
  await expect(page.getByRole("status").filter({ hasText: "cancelled" })).toBeVisible();
  await expect(cancel).toHaveCount(0);
});

test("keeps the selected run when a previous request finishes late or history refreshes", async ({
  page,
}) => {
  const base = { workflowId: workflow.id, startedAt: workflow.createdAt };
  const active = { ...base, id: "newest", status: "running" };
  const previous = { ...base, id: "previous", status: "failed", errorMessage: "Timed out" };
  let complete!: () => void;
  const delayed = new Promise<void>((resolve) => {
    complete = resolve;
  });
  await page.route("**/api/workflows/review/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/executions")) {
      return route.fulfill({ json: { executions: [active, previous] } });
    }
    if (path.endsWith("/newest")) {
      await delayed;
      return route.fulfill({ json: { execution: active, steps: [] } });
    }
    return route.fulfill({ json: { execution: previous, steps: [] } });
  });

  const initial = page.waitForRequest("**/executions/newest");
  await page.goto("/workflows");
  await initial;
  const selected = page.getByRole("combobox", { name: "Selected run" });
  await selected.selectOption(previous.id);
  const error = page.getByText("Timed out");
  await expect(error).toBeVisible();
  const stale = page.waitForResponse("**/executions/newest");
  complete();
  await stale;
  await expect(error).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel run" })).toHaveCount(0);
  const refreshed = page.waitForResponse("**/executions/previous");
  await page.getByRole("button", { name: "Refresh" }).click();
  await refreshed;
  await expect(selected).toHaveValue(previous.id);
  await expect(error).toBeVisible();
});
