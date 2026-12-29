import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { getProviderInfo } from "../src/lib/providerCapabilities";
import type { CreateSessionRequest, Session } from "../src/types/api";

const stamp = "2026-12-26T12:00:00Z";
const demo: Session = {
  id: "created-demo",
  provider: "codex",
  status: "RUNNING",
  cwd: "/projects/project one",
  createdAt: stamp,
  updatedAt: stamp,
};

function provider(id: string, onPath = true, tmuxOnPath = true) {
  return { ...getProviderInfo(id), availability: { command: id, onPath, tmuxOnPath } };
}

const defaults = [provider("claude-code", false), provider("codex"), provider("opencode")];

function releaseGate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

async function fixture(page: Page, setup = false) {
  const sockets: WebSocketRoute[] = [];
  let signedIn = !setup;
  let closed = 0;
  let subscribed = 0;
  let reads = 0;
  const posts: CreateSessionRequest[] = [];
  const dialog = page.getByRole("dialog", { name: "Create New Session" });
  const create = dialog.getByRole("button", { name: "Create Session", exact: true });
  const cwd = dialog.getByLabel("Working directory");
  const summary = dialog.getByRole("region", { name: "Launch summary" });
  const open = page.getByRole("main").getByRole("button", { name: "New Session", exact: true });
  await page.route("https://**", (route) => route.abort());
  await page.routeWebSocket("**/ws", (ws) => {
    sockets.push(ws);
    ws.onClose(() => {
      closed++;
    });
    ws.onMessage((value) => {
      const frame = JSON.parse(String(value));
      if (frame.op === "subscribe" && frame.topic === "sessions") subscribed++;
    });
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/mfa/verify" || path === "/api/auth/login") {
      signedIn = true;
      setup = false;
    }
    if (path === "/api/auth/logout") signedIn = false;
    if (path === "/api/sessions" && request.method() === "POST") {
      posts.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { session: demo } });
    }
    if (path === "/api/sessions") reads++;
    if (path === "/api/sessions/validate") {
      const { cwd } = request.postDataJSON();
      return route.fulfill({
        json: {
          valid: true,
          isGitRepo: cwd.startsWith("/git"),
          directoryExists: true,
          errors: [],
          warnings: [],
        },
      });
    }
    const responses: Record<string, unknown> = {
      "/api/auth/status": {
        authenticated: signedIn,
        setupRequired: false,
        mfaEnabled: !setup,
        mfaSetupRequired: setup,
      },
      "/api/auth/mfa/setup": { qrDataUrl: null, secret: "fixture" },
      "/api/auth/mfa/verify": { recoveryCodes: ["fixture"] },
      "/api/auth/login": { ok: true },
      "/api/auth/logout": { ok: true },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/settings/daemon": { settings: {} },
      "/api/providers": { providers: defaults },
      "/api/parallel": { groups: [] },
      "/api/workspaces": { workspaces: [] },
      "/api/env-sets": { envSets: [] },
      "/api/sessions": { sessions: [] },
      "/api/sessions/validate-git": { valid: true, errors: [], warnings: [] },
      "/api/sessions/created-demo": { session: demo },
      "/api/sessions/created-demo/git/status": { status: [], branch: "main" },
      "/api/sessions/created-demo/output": { output: "Fixture" },
    };
    return path in responses
      ? route.fulfill({ json: responses[path] })
      : route.fulfill({ status: 404, json: { error: "Unavailable in fixture" } });
  });
  return {
    sockets,
    posts,
    open,
    dialog,
    create,
    cwd,
    summary,
    closed: () => closed,
    subscribed: () => subscribed,
    reads: () => reads,
    async start() {
      await page.goto("/sessions");
      await open.click();
      await expect(dialog).toBeVisible();
    },
    send(payload: object) {
      sockets[sockets.length - 1].send(JSON.stringify({ topic: "sessions", ...payload }));
    },
  };
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

test("New Session uses the selected project and provider without reusing a worktree or launching", async ({
  page,
}) => {
  const view = await fixture(page);
  const root = "/git/shop project";
  await page.goto("/sessions");
  await expect.poll(view.subscribed).toBe(1);
  view.send({ type: "session_created", session: demo });
  view.send({
    type: "session_created",
    session: {
      ...demo,
      id: "other",
      provider: "opencode",
      cwd: "/tmp/checkout",
      metadata: { worktree: { repoRoot: root, branch: "experiment" } },
    },
  });
  const main = page.getByRole("main");
  const project = main.getByRole("combobox", { name: "Project" });
  const provider = main.getByRole("combobox", { name: "Provider" });
  await project.selectOption(root);
  await provider.selectOption("opencode");
  await view.open.click();
  await expect(view.cwd).toHaveValue(root);
  await expect(view.dialog.getByRole("button", { name: "OpenCode", pressed: true })).toBeVisible();
  await expect(view.create).toBeEnabled();
  await expect(view.summary).not.toContainText("experiment");
  await view.cwd.fill("/git/my own folder");
  await expect(view.summary).toContainText("/git/my own folder");
  await page.keyboard.press("Escape");

  const sidebar = page.getByRole("complementary").getByRole("button", { name: "New Session" });
  await sidebar.click();
  await expect(view.cwd).toHaveValue(root);
  await expect(view.dialog.getByRole("button", { name: "OpenCode", pressed: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 390, height: 844 });
  const nav = page.getByRole("navigation", { name: "Primary" });
  const add = nav.getByRole("button", { name: "New Session" });
  await add.click();
  await expect(view.cwd).toHaveValue(root);
  await expect(view.dialog.getByRole("button", { name: "OpenCode", pressed: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await nav.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL("/");
  await add.click();
  await expect(view.cwd).toHaveValue("");
  await expect(view.dialog.getByRole("button", { name: "Codex", pressed: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goBack();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(project).toHaveValue(root);
  await expect(provider).toHaveValue("opencode");
  await project.selectOption("");
  await provider.selectOption("");
  await sidebar.click();
  await expect(view.cwd).toHaveValue("");
  await expect(view.dialog.getByRole("button", { name: "Codex", pressed: true })).toBeVisible();
  await expect(view.create).toBeDisabled();
  expect(view.posts).toHaveLength(0);
});

test("New parallel run uses the selected project and first provider without inheriting the worktree", async ({
  page,
}) => {
  const view = await fixture(page);
  const starts: string[] = [];
  await page.route("**/api/parallel", (route) => {
    if (route.request().method() !== "GET") starts.push(route.request().method());
    return route.fulfill({ json: { groups: [] } });
  });
  await page.goto("/sessions");
  await expect.poll(view.subscribed).toBe(1);
  view.send({ type: "session_created", session: demo });
  const root = "/git/Store front";
  const checkout = "/scratch/feature-b";
  view.send({
    type: "session_created",
    session: {
      ...demo,
      id: "slot-b",
      provider: "opencode",
      cwd: checkout,
      metadata: { worktree: { repoRoot: root, branch: "feature-b" } },
    },
  });
  await page.getByRole("combobox", { name: "Project" }).selectOption(root);
  await page.getByRole("combobox", { name: "Provider" }).selectOption("opencode");
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole("link", { name: "New parallel run" }).click();
  await expect(page).toHaveURL("/parallel?run=new");
  await expect(page.getByLabel("Repository directory")).toHaveValue(root);
  await expect(page.getByLabel("Provider A")).toHaveValue("opencode");
  await expect(page.getByLabel("Provider B")).toHaveValue("codex");
  await expect(page.getByLabel("Branch or commit")).toHaveValue("");
  const suggestions = page.locator("#parallel-paths option");
  expect(
    await suggestions.evaluateAll((rows) => rows.map((row) => row.getAttribute("value")))
  ).toEqual([demo.cwd, root]);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(root);
  await page.getByLabel("Repository directory").fill("/git/other");
  await page.getByLabel("Provider A").selectOption("codex");
  await page.goBack();
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue(root);
  await page.goto("/parallel?run=new");
  await expect(page.getByLabel("Repository directory")).toHaveValue("");
  await expect(page.getByLabel("Provider A")).toHaveValue("codex");
  expect(starts).toEqual([]);
  expect(view.posts).toHaveLength(0);
});

test("a long first MFA setup and a subsequent login each start a fresh live connection", async ({
  page,
}) => {
  await page.clock.install();
  const view = await fixture(page, true);
  await page.goto("/sessions");
  const code = page.getByLabel("Authenticator code");
  await expect(code).toBeVisible();
  await page.clock.fastForward("04:00");
  expect(view.sockets).toHaveLength(0);
  expect(view.reads()).toBe(0);
  await code.fill("123456");
  await page.getByRole("button", { name: "Verify MFA and continue" }).click();
  await page.getByRole("button", { name: "Enter dashboard" }).click();
  await expect.poll(view.subscribed).toBe(1);
  await expect(view.open).toBeVisible();
  view.send({ type: "session_created", session: demo });
  await expect(
    page.getByRole("main").getByRole("link", { name: /Open project one/ })
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect.poll(view.closed).toBe(1);
  await page.clock.fastForward("04:00");
  expect(view.sockets).toHaveLength(1);
  await page.getByLabel("Password").fill("fixture");
  await code.fill("123456");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect.poll(view.subscribed).toBe(2);
  expect(view.sockets).toHaveLength(2);
  await expect(page.getByRole("main").getByRole("link", { name: /Open project one/ })).toHaveCount(
    0
  );
  view.send({ type: "session_created", session: { ...demo, status: "NEEDS_PERMISSION" } });
  await expect(page.getByRole("banner").getByRole("link", { name: /next waiting/ })).toBeVisible();
});

test("the home choice and unfinished draft survive a reconnect and another device's launch", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Start with OpenCode" }).click();
  await view.cwd.fill("/my/draft");
  await expect(view.create).toBeEnabled();
  const requested = releaseGate();
  const refresh = releaseGate();
  await page.route(
    "**/api/sessions",
    async (route) => {
      requested.release();
      await refresh.held;
      return route.fulfill({ json: { sessions: [] } });
    },
    { times: 1 }
  );
  await view.sockets[0].close();
  await requested.held;
  await expect(view.cwd).toHaveValue("/my/draft");
  view.send({ type: "session_created", session: demo });
  refresh.release();
  await expect.poll(view.subscribed).toBe(2);
  await expect(view.summary).toContainText("OpenCode");
  await expect(view.cwd).toHaveValue("/my/draft");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("list", { name: "Session overview" })).toContainText("project one");
  expect(view.posts).toEqual([]);
});

test("an older daemon without provider discovery still accepts an unchecked launch", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.route("**/api/providers", (route) => route.fulfill({ status: 404, json: {} }));
  await view.start();
  await view.dialog.getByRole("button", { name: "Codex" }).click();
  await expect(view.dialog).toContainText("did not report installed tools");
  await view.cwd.fill(demo.cwd);
  await view.create.click();
  await expect(view.dialog).toBeHidden();
  expect(view.posts).toEqual([{ provider: "codex", cwd: demo.cwd, dangerousMode: false }]);
});

test("a delayed workspace list never replaces a typed project, and the choice is reversible", async ({
  page,
}) => {
  const view = await fixture(page);
  const workspace = releaseGate();
  await page.route("**/api/workspaces", async (route) => {
    await workspace.held;
    await route.fulfill({
      json: { workspaces: [{ id: "saved", name: "Saved folder", path: "/projects/two" }] },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await view.start();
  await expect(view.dialog.getByRole("button", { name: "Codex", pressed: true })).toBeVisible();
  await expect(view.dialog.getByLabel("Provider arguments")).toBeHidden();
  await expect(view.dialog.getByRole("checkbox", { name: "Dangerous Mode" })).toBeHidden();
  await expect(view.create).toBeInViewport({ ratio: 1 });
  await view.cwd.fill(demo.cwd);
  await expect(view.create).toBeEnabled();
  workspace.release();
  const saved = view.dialog.getByLabel("Saved workspace");
  await expect(saved).toHaveValue("");
  await expect(view.cwd).toHaveValue(demo.cwd);
  await saved.selectOption("saved");
  await expect(view.summary).toContainText("/projects/two");
  await view.dialog.getByRole("button", { name: "Use typed path" }).click();
  await expect(view.cwd).toHaveValue(demo.cwd);
  await expect(view.summary).toContainText(demo.cwd);
  await view.create.click();
  await expect(page).toHaveURL(/\/sessions\/created-demo\/terminal$/);
  expect(view.posts).toEqual([{ provider: "codex", cwd: demo.cwd, dangerousMode: false }]);
  await page.getByRole("button", { name: "Switch sessions", exact: true }).click();
  const switcher = page.getByRole("dialog", { name: "Switch sessions" });
  await expect(switcher.getByRole("listitem")).toHaveCount(1);
  await expect(switcher.getByRole("listitem")).toContainText("project one");
});

test("a provider choice survives a late readiness report and recovers when dependencies appear", async ({
  page,
}) => {
  const view = await fixture(page);
  const gate = releaseGate();
  let available = false;
  await page.route("**/api/providers", async (route) => {
    await gate.held;
    const openCode = provider("opencode", available, available);
    openCode.availability.command = "/private/bin/opencode";
    await route.fulfill({ json: { providers: [provider("codex"), openCode] } });
  });
  await view.start();
  const chosen = view.dialog.getByRole("button", { name: "OpenCode" });
  await chosen.click();
  await view.cwd.fill(demo.cwd);
  await expect(view.create).toBeDisabled();
  gate.release();
  await expect(view.dialog.getByRole("alert")).toContainText("OpenCode and tmux");
  await expect(view.dialog).not.toContainText("/private/bin");
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await expect(view.create).toBeDisabled();
  available = true;
  await view.dialog.getByRole("button", { name: "Check providers again" }).click();
  await expect(view.create).toBeEnabled();
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await expect(view.summary).toContainText("OpenCode");
});

test("directory and branch checks follow the latest values and never trap a plain directory", async ({
  page,
}) => {
  const view = await fixture(page);
  const pathGate = releaseGate();
  const branchGate = releaseGate();
  const revised = releaseGate();
  const pathRequested = releaseGate();
  const branchRequested = releaseGate();
  // Simulate a transport that still returns obsolete responses after cancellation.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    Object.defineProperty(window, "fetch", {
      value: (url: RequestInfo | URL, options: RequestInit) =>
        fetch(
          url,
          String(url).includes("/sessions/validate") ? { ...options, signal: undefined } : options
        ),
    });
  });
  await page.route("**/api/sessions/validate*", async (route) => {
    const body = route.request().postDataJSON();
    if (body.cwd === "/old") {
      pathRequested.release();
      await pathGate.held;
    } else if (body.branch === "old") {
      branchRequested.release();
      await branchGate.held;
    } else if (body.createBranch) {
      await revised.held;
      return route.fallback();
    } else {
      return route.fallback();
    }
    await route.fulfill({
      json: { valid: false, isGitRepo: false, errors: ["Obsolete check"], warnings: [] },
    });
  });
  await view.start();
  await view.cwd.fill("/old");
  await pathRequested.held;
  await view.cwd.fill("/git/new");
  const worktree = view.dialog.getByRole("checkbox", { name: "Use Git worktree" });
  await expect(worktree).toBeVisible();
  const oldPath = page.waitForResponse("**/api/sessions/validate");
  pathGate.release();
  await (await oldPath).finished();
  await worktree.check();
  await expect(view.create).toBeDisabled();
  const branch = view.dialog.getByLabel("Branch", { exact: true });
  await branch.fill("old");
  await branchRequested.held;
  await branch.fill("feature");
  await expect(view.dialog).toContainText("Branch ready");
  await expect(view.create).toBeEnabled();
  const oldBranch = page.waitForResponse("**/api/sessions/validate-git");
  branchGate.release();
  await (await oldBranch).finished();
  await view.dialog.getByLabel("Create a new branch").check();
  await expect(view.create).toBeDisabled();
  revised.release();
  await expect(view.create).toBeEnabled();
  await expect(view.dialog).not.toContainText("Obsolete check");
  await view.cwd.fill("/ordinary");
  await expect(worktree).toBeHidden();
  await expect(view.create).toBeEnabled();
  await view.create.click();
  await expect(view.dialog).toBeHidden();
  expect(view.posts).toEqual([{ provider: "codex", cwd: "/ordinary", dangerousMode: false }]);
});

async function resumeForm(page: Page, directory: string) {
  const view = await fixture(page);
  await page.route("**/api/env-sets", (route) =>
    route.fulfill({
      json: {
        envSets: [
          { id: "selected", name: "Demo env", varCount: 1, maskedVars: { DEMO: "hidden" } },
        ],
      },
    })
  );
  await view.start();
  await view.cwd.fill(directory);
  await expect(view.create).toBeEnabled();
  await view.dialog.getByRole("button", { name: "Resume by ID" }).click();
  await view.dialog.getByLabel("Provider session ID").fill("test-thread");
  return view;
}

test("changing the project or arguments requires fresh confirmation for this launch", async ({
  page,
}) => {
  const view = await resumeForm(page, demo.cwd);
  const args = view.dialog.getByLabel("Provider arguments");
  const [permissionFlag] = getProviderInfo("codex").launchHints?.dangerousModeFlags ?? [];
  await args.fill(permissionFlag);
  await expect(view.dialog.getByRole("alert")).toContainText("Dangerous Mode checkbox");
  await expect(view.create).toBeDisabled();
  await args.fill('--flag "sample"');
  await view.dialog.getByLabel("Dangerous Mode").check();
  const confirm = view.dialog.getByLabel(/I confirm/);
  await expect(view.create).toBeDisabled();
  await confirm.check();
  await expect(view.create).toBeEnabled();
  const advanced = view.dialog.getByRole("button", { name: /Advanced Options/ });
  await advanced.click();
  await expect(advanced).toContainText("Dangerous Mode on");
  await expect(view.dialog).toContainText("policy checks are off for this launch");
  await expect(view.dialog.getByText("Input checks", { exact: true })).toHaveCount(0);
  await advanced.click();
  await view.dialog.getByLabel("Provider arguments").fill("--changed");
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await view.cwd.fill("/different");
  await expect(confirm).not.toBeChecked();
  await expect(view.create).toBeDisabled();
  expect(view.posts).toEqual([]);
});

test("Cancel clears saved launch choices and confirmation before reopening", async ({ page }) => {
  const view = await resumeForm(page, "/different");
  await view.dialog.getByLabel("Provider arguments").fill("--changed");
  await view.dialog.getByText(/Environment sets ·/).click();
  await view.dialog.getByLabel(/Demo env/).check();
  await view.dialog.getByLabel("Dangerous Mode").check();
  await view.dialog.getByLabel(/I confirm/).check();
  await expect(view.create).toBeEnabled();
  await view.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(view.open).toBeFocused();
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(stored).not.toMatch(/test-thread|--changed|Demo env|\/different/);
  await view.open.click();
  await expect(view.cwd).toHaveValue("");
  await expect(view.dialog.getByText(/Environment sets · 0 selected/)).toBeVisible();
  await view.dialog.getByRole("button", { name: "Resume by ID" }).click();
  await expect(view.dialog.getByLabel("Provider session ID")).toHaveValue("");
  await expect(view.dialog.getByLabel("Provider arguments")).toHaveValue("");
  await expect(view.dialog.getByLabel("Dangerous Mode")).not.toBeChecked();
  await page.keyboard.press("Escape");
  expect(view.posts).toEqual([]);
});

test("one in-flight launch freezes inputs and a late response preserves a newer session event", async ({
  page,
}) => {
  const view = await fixture(page);
  const gate = releaseGate();
  const posted = releaseGate();
  let starts = 0;
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    starts++;
    posted.release();
    await gate.held;
    await route.fallback();
  });
  await view.start();
  await view.cwd.fill(demo.cwd);
  await expect(view.create).toBeEnabled();
  await view.create.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await posted.held;
  await expect(view.cwd).toBeDisabled();
  await expect(view.dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(view.dialog).toBeVisible();
  view.send({ type: "session_created", session: demo });
  view.send({ type: "session_updated", session: { ...demo, status: "NEEDS_INPUT" } });
  await expect(page.locator("header a[aria-label*='next waiting']")).toContainText("waiting");
  gate.release();
  await expect(page).toHaveURL(/\/sessions\/created-demo\/terminal$/);
  expect(starts).toBe(1);
  await page.getByRole("button", { name: "Switch sessions", exact: true }).click();
  const rows = page.getByRole("dialog", { name: "Switch sessions" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Needs input");
});

test("retrying checks preserves the project, and a lost launch response is never retried automatically", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.route(
    "**/api/sessions/validate",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 }
  );
  let launches = 0;
  await page.route("**/api/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    launches++;
    return route.fulfill({ status: 502, json: { error: "private command" } });
  });
  await view.start();
  await view.cwd.fill("relative");
  await expect(view.dialog.getByRole("alert")).toContainText("absolute path");
  await view.cwd.fill(demo.cwd);
  await expect(view.create).toBeDisabled();
  await view.dialog.getByRole("button", { name: "Retry directory check" }).click();
  await expect(view.cwd).toHaveValue(demo.cwd);
  await view.create.click();
  await expect(view.dialog.getByRole("alert")).toContainText("Check Sessions");
  await expect(view.dialog).not.toContainText("private command");
  await expect(view.cwd).toHaveValue(demo.cwd);
  const before = view.reads();
  await view.dialog.getByRole("button", { name: "Check Sessions" }).click();
  await expect.poll(view.reads).toBeGreaterThan(before);
  await expect(view.dialog).toBeHidden();
  expect(launches).toBe(1);
});

test("a rejected launch keeps the project and requires fresh confirmation for a manual retry", async ({
  page,
}) => {
  const view = await fixture(page);
  let attempts = 0;
  await page.route("**/api/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    attempts++;
    if (attempts === 1) {
      return route.fulfill({ status: 400, json: { error: "sensitive launch options" } });
    }
    return route.fallback();
  });
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.dialog.getByRole("button", { name: "Advanced Options" }).click();
  await view.dialog.getByLabel("Dangerous Mode").check();
  const confirm = view.dialog.getByLabel(/I confirm/);
  await confirm.check();
  await view.create.click();
  await expect(view.dialog.getByRole("alert")).toContainText("rejected");
  await expect(view.dialog).not.toContainText("sensitive launch options");
  await expect(view.cwd).toHaveValue(demo.cwd);
  await expect(confirm).not.toBeChecked();
  await expect(view.create).toBeDisabled();
  expect(attempts).toBe(1);
  await confirm.check();
  await view.create.click();
  await expect(view.dialog).toBeHidden();
  expect(attempts).toBe(2);
  expect(view.posts).toEqual([{ provider: "codex", cwd: demo.cwd, dangerousMode: true }]);
});

for (const condition of ["connection lost", "timeout"] as const) {
  test(`reconcile a launch after ${condition}`, async ({ page }) => {
    await page.clock.install();
    const view = await fixture(page);
    const sent = releaseGate();
    const response = releaseGate();
    let launches = 0;
    await page.route("**/api/sessions", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      launches++;
      sent.release();
      if (condition === "timeout") await response.held;
      await route.abort("connectionreset");
    });
    await view.start();
    await view.cwd.fill(demo.cwd);
    await view.create.click();
    await sent.held;
    if (condition === "timeout") {
      await page.clock.fastForward(46_000);
    }
    const reconcile = view.dialog.getByRole("button", { name: "Check Sessions" });
    await expect(reconcile).toBeVisible();
    response.release();
    await expect(view.create).toHaveCount(0);
    await expect(view.dialog.getByRole("alert")).toContainText("could not confirm");
    const before = view.reads();
    await reconcile.click();
    await expect.poll(view.reads).toBeGreaterThan(before);
    expect(launches).toBe(1);
  });
}

test.describe("phone launch", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });
  test("keeps the primary action visible on short screens and clears the draft on Escape", async ({
    page,
  }) => {
    const view = await fixture(page);
    await page.goto("/sessions");
    const trigger = page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("button", { name: "New Session" });
    await trigger.tap();
    await expect(view.create).toBeInViewport({ ratio: 1 });
    await expect(view.dialog.getByLabel("Dangerous Mode")).toBeHidden();
    await view.cwd.fill(`/git/${"long-directory-".repeat(8)}`);
    await expect(view.create).toBeEnabled();
    await page.setViewportSize({ width: 320, height: 340 });
    await expect(view.create).toBeInViewport({ ratio: 1 });
    expect((await view.create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await view.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(view.dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.tap();
    await expect(view.cwd).toHaveValue("");
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addStyleTag({ content: "html {font-size: 200% !important}" });
    await expect(view.create).toBeInViewport({ ratio: 1 });
    expect(await view.dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });
});

const pendingLaunchKey = "codepiper.pending-session.v1";
const lookupPanel = (page: Page) =>
  page.getByRole("main").getByRole("region", { name: "Session launch recovery" });

test("the exact single-session request survives a lost reply, mismatched lookup and empty list", async ({
  page,
}) => {
  const view = await fixture(page);
  const matched = crypto.randomUUID();
  let reference = "";
  let posts = 0;
  let state = "starting";
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    reference = route.request().headers()["x-codepiper-launch-id"];
    expect(route.request().postDataJSON().providerResume).toEqual({
      mode: "fork",
      providerSessionId: "sensitive-parent",
    });
    return route.abort("failed");
  });
  await page.route("**/api/session-launches/*", (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe(`/api/session-launches/${reference}`);
    if (state === "wrong")
      return route.fulfill({
        json: {
          launch: { launchId: crypto.randomUUID(), state: "registered", sessionId: matched },
        },
      });
    return route.fulfill({
      json: {
        launch: {
          launchId: reference,
          state,
          ...(state === "registered" ? { sessionId: matched } : {}),
        },
      },
    });
  });
  await page.route(`**/api/sessions/${matched}`, (route) =>
    route.fulfill({ json: { session: { ...demo, id: matched } } })
  );
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.dialog.getByRole("button", { name: "Resume by ID" }).click();
  await view.dialog.getByLabel("Provider session ID").fill("sensitive-parent");
  await view.dialog.getByLabel("Resume strategy").selectOption("fork");
  await view.dialog.getByLabel("Provider arguments").fill("--sensitive");
  await view.create.click();
  await view.dialog.getByRole("button", { name: "Check Sessions" }).click();
  const notice = lookupPanel(page);
  await expect(notice).toContainText("still starting");
  await expect(notice.getByRole("button", { name: "Set aside" })).toHaveCount(0);
  expect(reference).toMatch(/^[a-f0-9-]{36}$/);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), pendingLaunchKey)).toBe(
    reference
  );
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toMatch(/project one|sensitive/);
  state = "wrong";
  await page.reload();
  await expect(notice).toContainText("check failed");
  await expect(notice.getByRole("button", { name: "Open matched session" })).toHaveCount(0);
  await view.open.click();
  const blocked = page.getByRole("dialog", { name: "Previous launch" });
  await expect(blocked).toBeVisible();
  await expect(view.dialog).toHaveCount(0);
  await expect(blocked).toContainText("check failed");
  state = "registered";
  await blocked.getByRole("button", { name: "Check again" }).click();
  await blocked.getByRole("button", { name: "Open matched session" }).click();
  await expect(page).toHaveURL(`/sessions/${matched}/terminal`);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), pendingLaunchKey)).toBeNull();
  expect(posts).toBe(1);
});

test("unknown requests require an explicit choice before a fresh launch, including without randomUUID", async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(crypto, "randomUUID", { value: undefined }));
  const view = await fixture(page);
  const ids: string[] = [];
  await page.route("**/api/sessions", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    ids.push(request.headers()["x-codepiper-launch-id"]);
    if (ids.length === 1)
      return route.fulfill({
        status: 409,
        json: { error: "unknown details", launch: { state: "interrupted", launchId: ids[0] } },
      });
    return route.fallback();
  });
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.create.click();
  await view.dialog.getByRole("button", { name: "Check Sessions" }).click();
  const panel = lookupPanel(page);
  await expect(panel).toContainText("No matching record yet");
  await panel.getByRole("button", { name: "Set aside" }).click();
  await panel.getByRole("button", { name: "Keep checking" }).click();
  await expect(panel).toContainText(ids[0]);
  await panel.getByRole("button", { name: "Set aside" }).click();
  await panel.getByRole("button", { name: "Forget reference" }).click();
  await expect(panel).toHaveCount(0);
  expect(ids).toHaveLength(1);
  await view.open.click();
  await expect(view.cwd).toHaveValue("");
  await view.cwd.fill(demo.cwd);
  await view.create.click();
  await expect(view.dialog).toHaveCount(0);
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toEqual(ids[1]);
  for (const id of ids)
    expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
});

test("forgetting an unknown request in the dialog keeps the new launch form mounted", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.goto("/sessions");
  await page.evaluate((key) => sessionStorage.setItem(key, crypto.randomUUID()), pendingLaunchKey);
  await page.reload();
  const previous = page.getByRole("dialog", { name: "Previous launch" });
  await view.open.click();
  await previous.getByRole("button", { name: "Set aside" }).click();
  await previous.getByRole("button", { name: "Forget reference" }).click();
  await view.cwd.fill(demo.cwd);
  const posted = releaseGate();
  const reply = releaseGate();
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() === "POST") {
      posted.release();
      await reply.held;
    }
    return route.fallback();
  });
  await view.create.click();
  await posted.held;
  try {
    await expect(view.dialog).toBeVisible();
    await expect(view.cwd).toBeDisabled();
    await expect(previous).toHaveCount(0);
  } finally {
    reply.release();
  }
  await expect(page).toHaveURL("/sessions/created-demo/terminal");
  await expect(view.dialog).toHaveCount(0);
  expect(view.posts).toHaveLength(1);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), pendingLaunchKey)).toBeNull();
});

test("an interrupted request stays separate from an ordinary failure and sign-out clears it", async ({
  page,
}) => {
  const view = await fixture(page);
  let state = "interrupted";
  await page.route("**/api/session-launches/*", (route) =>
    route.fulfill({
      json: { launch: { launchId: route.request().url().split("/").at(-1), state } },
    })
  );
  await page.route("**/api/sessions", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 500, json: {} })
      : route.fallback()
  );
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.create.click();
  await view.dialog.getByRole("button", { name: "Check Sessions" }).click();
  const panel = lookupPanel(page);
  await expect(panel).toContainText("daemon restarted");
  state = "failed";
  await panel.getByRole("button", { name: "Check again" }).click();
  await expect(panel).toContainText("launch failed");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Password")).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), pendingLaunchKey)).toBeNull();
});

test("blocked tab storage still offers an in-memory launch check on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "sessionStorage", {
      get: () => {
        throw new Error("unavailable");
      },
    })
  );
  await page.addInitScript(() => {
    let copied = "";
    let blocked = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => copied,
        writeText: async (text: string) => {
          if (blocked) {
            blocked = false;
            throw new Error("Clipboard denied");
          }
          copied = text;
        },
      },
    });
  });
  const view = await fixture(page);
  const launches: string[] = [];
  await page.route("**/api/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    launches.push(route.request().headers()["x-codepiper-launch-id"]);
    return route.abort("failed");
  });
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.create.click();
  await view.dialog.getByRole("button", { name: "Check Sessions" }).click();
  const panel = lookupPanel(page);
  await expect(panel).toContainText("Tab storage is unavailable");
  await expect(panel).toContainText("Sessions → Find launch");
  const copy = panel.getByRole("button", { name: "Copy reference" });
  const manual = panel.getByText(/copy it manually/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");
  await copy.click();
  await expect(manual).toBeVisible();
  await expect(panel.locator("code")).toHaveText(launches[0]);
  await copy.click();
  await expect(panel.getByText("Reference copied.")).toBeVisible();
  await expect(manual).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(launches[0]);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await copy.click();
  await expect(manual).toBeVisible();
  await expect(panel.getByText("Reference copied.")).toHaveCount(0);
  expect(launches).toHaveLength(1);
  await expect(panel.getByRole("button", { name: "Check again" })).toBeEnabled();
  expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

for (const legacy of [true, false]) {
  test(`a ${legacy ? "legacy" : "new"} fork requires a distinct ID before starting a new conversation`, async ({
    page,
  }) => {
    const view = await fixture(page);
    const parent = crypto.randomUUID();
    const child = crypto.randomUUID();
    const session = {
      ...demo,
      status: "STOPPED",
      metadata: {
        providerSession: { mode: "fork", ...(legacy ? { id: parent } : { parentId: parent }) },
        ...(legacy ? {} : { worktree: { repoRoot: "/src" } }),
        security: { dangerousMode: true },
        launch: { args: ["--private"], envSetIds: ["hidden"] },
      },
    };
    const automatic: string[] = [];
    await page.route("**/api/sessions/created-demo", (route) =>
      route.fulfill({ json: { session } })
    );
    await page.route("**/api/sessions/created-demo/resume", (route) => {
      automatic.push("resume");
      return route.fulfill({ status: 400, json: {} });
    });
    await page.goto("/sessions/created-demo/terminal");
    await expect(page.getByText("Session has ended")).toBeVisible();
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Resume by ID", exact: true }).click();
    await expect(view.cwd).toHaveValue(legacy ? demo.cwd : "");
    if (!legacy) await view.cwd.fill(demo.cwd);
    const input = view.dialog.getByLabel("Provider session ID");
    await expect(input).toHaveValue("");
    await expect(view.dialog.getByLabel("Provider arguments")).toHaveValue("");
    await expect(view.dialog.getByLabel("Dangerous Mode")).not.toBeChecked();
    await input.fill(parent.toUpperCase());
    await expect(view.dialog.getByRole("alert")).toContainText("original conversation");
    await expect(view.create).toBeDisabled();
    await input.fill(child);
    await view.create.click();
    await expect.poll(() => view.posts.length).toBe(1);
    expect(view.posts[0]).toEqual({
      provider: demo.provider,
      cwd: demo.cwd,
      dangerousMode: false,
      providerResume: { mode: "resume", providerSessionId: child },
    });
    expect(automatic).toEqual([]);
  });
}

test("Recover on the ended terminal restores the page in place and reports a failed check", async ({
  page,
}) => {
  await fixture(page);
  let attempts = 0;
  let ended = true;
  const item = () => ({ ...demo, status: ended ? "STOPPED" : "RUNNING" });
  await page.route("**/api/sessions/created-demo", (route) =>
    route.fulfill({ json: { session: item() } })
  );
  await page.route("**/api/sessions/created-demo/recover", (route) => {
    attempts++;
    if (attempts === 1)
      return route.fulfill({ status: 503, json: { error: "Fixture is offline" } });
    ended = false;
    return route.fulfill({ json: { session: item() } });
  });
  await page.goto("/sessions/created-demo/terminal");
  const token = await page.evaluate(() => {
    document.body.dataset.nonce = crypto.randomUUID();
    return document.body.dataset.nonce;
  });
  const recover = page.getByRole("button", { name: "Recover", exact: true }).last();
  await expect(page.getByText("Session has ended")).toBeVisible();
  await recover.click();
  await expect(page.getByText("Fixture is offline")).toBeVisible();
  await recover.click();
  await expect(page.getByText("Session has ended")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.dataset.nonce)).toBe(token);
  expect(attempts).toBe(2);
});

for (const status of ["NEEDS_PERMISSION", "NEEDS_INPUT"] as const) {
  test(`Stop stays available for ${status} and a failed stop leaves the waiting session active`, async ({
    page,
  }) => {
    await fixture(page);
    let stops = 0;
    let terminated = false;
    const current = () => ({ ...demo, status: terminated ? "STOPPED" : status });
    await page.route("**/api/sessions", (route) =>
      route.fulfill({ json: { sessions: [current()] } })
    );
    await page.route("**/api/sessions/created-demo", (route) =>
      route.fulfill({ json: { session: current() } })
    );
    await page.route("**/api/sessions/created-demo/stop", (route) => {
      stops++;
      if (stops === 1)
        return route.fulfill({ status: 503, json: { error: "Terminal could not be verified." } });
      terminated = true;
      return route.fulfill({ json: { success: true } });
    });
    await page.goto("/sessions");
    await page.getByRole("button", { name: /More actions for session/ }).click();
    await expect(page.getByRole("menuitem", { name: "Stop", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await page.goto("/sessions/created-demo/terminal");
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await stop.click();
    await expect(page.getByText("Terminal could not be verified.")).toBeVisible();
    await expect(stop).toBeEnabled();
    await expect(page.getByText("Session has ended")).toHaveCount(0);
    await stop.click();
    await expect(page.getByText("Session has ended")).toBeVisible();
    expect(stops).toBe(2);
  });
}

test("slow session details survive polling and recover in place after a failed read", async ({
  page,
}) => {
  await page.clock.install();
  const view = await fixture(page);
  const requested = releaseGate();
  const first = releaseGate();
  let reads = 0;
  await page.route("**/api/sessions/created-demo", async (route) => {
    reads++;
    if (reads === 1) {
      requested.release();
      await first.held;
      return route.fulfill({ status: 503, json: {} });
    }
    if (reads === 2) return route.fulfill({ json: { session: { ...demo, id: "another" } } });
    if (reads === 4) return route.abort("failed");
    return route.fulfill({ json: { session: demo } });
  });
  await page.goto("/sessions/created-demo/terminal");
  await requested.held;
  await page.clock.fastForward(7_000);
  expect(reads).toBe(1);
  await expect(page.getByText("Loading session...")).toBeVisible();
  first.release();
  const retry = page.getByRole("button", { name: "Retry session" });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL("/sessions/created-demo/terminal");
  await retry.click();
  await expect.poll(() => reads).toBe(2);
  await expect(retry).toBeVisible();
  await retry.click();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  await page.clock.fastForward(5_500);
  const stale = page.getByText(/Last known status/);
  await expect(stale).toBeVisible();
  await expect(stop).toBeEnabled();
  await page.clock.fastForward(5_500);
  await expect(stale).toHaveCount(0);
  await expect(stop).toBeEnabled();
  expect(view.posts).toHaveLength(0);
});

const modelProvider = {
  ...provider("codex"),
  launchHints: {
    dangerousModeFlags: [],
    model: { efforts: ["low", "medium", "high"], bundled: true },
  },
};

test("model selection reads the installed list on demand and separates a request from a reply", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.setViewportSize({ width: 375, height: 770 });
  let reads = 0;
  await page.route("**/api/providers", (route) =>
    route.fulfill({ json: { providers: [modelProvider] } })
  );
  await page.route("**/api/providers/codex/models", (route) => {
    reads++;
    return route.fulfill({
      json: { models: [{ id: "example-v2", efforts: ["medium", "high"], defaultEffort: "high" }] },
    });
  });
  const choice = { model: "example-v2", effort: "medium" };
  await page.route("**/api/sessions/created-demo/model", (route) =>
    route.fulfill({
      json: {
        launch: choice,
        model: "example-v3",
        source: "transcript",
        observedAt: stamp,
        previous: [{ eventId: 42, model: "first-reply", observedAt: stamp }],
      },
    })
  );
  await view.start();
  await view.cwd.fill(demo.cwd);
  await expect(view.create).toBeEnabled();
  expect(reads).toBe(0);
  await view.dialog.getByLabel(/Model and effort/).click();
  await view.dialog.getByLabel("Model", { exact: true }).selectOption("example-v2");
  const levels = view.dialog.getByLabel("Reasoning effort", { exact: true });
  await expect(levels.locator("option")).toHaveText(["Default (high)", "medium", "high"]);
  await levels.selectOption("medium");
  await expect(view.summary).toContainText("example-v2 · medium effort");
  await view.dialog.getByRole("button", { name: /Advanced Options/ }).click();
  const args = view.dialog.getByLabel("Provider arguments");
  await args.fill("-m other");
  await expect(view.create).toBeDisabled();
  await expect(view.dialog.getByText(/Remove model and effort overrides/)).toBeVisible();
  await args.clear();
  await view.create.click();
  await expect(page).toHaveURL(/created-demo\/terminal$/);
  expect(view.posts).toEqual([
    { ...choice, provider: "codex", cwd: demo.cwd, dangerousMode: false },
  ]);
  expect(reads).toBe(1);
  await page.getByRole("button", { name: "Codex model details" }).click();
  const details = page.getByRole("dialog", { name: "Codex model" });
  await expect(details).toContainText("example-v2 · medium effort");
  await expect(details).toContainText("example-v3");
  await details.getByText("Earlier replies").click();
  await expect(details.getByText("first-reply")).toBeVisible();
  await expect(details).toContainText("empty prompt");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a missing catalog keeps custom IDs usable and switching provider drops the selection", async ({
  page,
}) => {
  const view = await fixture(page);
  await page.route("**/api/providers", (route) =>
    route.fulfill({ json: { providers: [modelProvider, provider("opencode")] } })
  );
  await page.route("**/api/providers/codex/models", (route) =>
    route.fulfill({ status: 503, json: { error: "Older CLI" } })
  );
  await view.start();
  await view.cwd.fill(demo.cwd);
  await view.dialog.getByLabel(/Model and effort/).click();
  await expect(view.dialog.getByText(/Couldn't read the local list/)).toBeVisible();
  await view.dialog.getByLabel("Model", { exact: true }).selectOption({ label: "Enter model ID…" });
  const id = view.dialog.getByLabel("Model ID", { exact: true });
  await id.fill("not a model");
  await expect(view.create).toBeDisabled();
  await id.fill("lab/future-42");
  await expect(view.create).toBeEnabled();
  await view.dialog.getByRole("button", { name: "OpenCode" }).click();
  await expect(view.dialog.getByLabel(/Model and effort/)).toHaveCount(0);
  await view.create.click();
  await expect.poll(() => view.posts.length).toBe(1);
  expect(view.posts[0]).toEqual({ provider: "opencode", cwd: demo.cwd, dangerousMode: false });
});

test("kept history can be found by model, survives live updates, and needs confirmation to release", async ({
  page,
}) => {
  const view = await fixture(page);
  const current = { ...demo, metadata: { launch: { model: "example-next", effort: "high" } } };
  const writes: boolean[] = [];
  await page.route("**/api/sessions", (route) =>
    route.fulfill({
      json: {
        sessions: [
          current,
          { ...demo, id: "older-02", provider: "opencode", status: "NEEDS_INPUT" },
        ],
      },
    })
  );
  await page.route("**/api/sessions/created-demo/keep", (route) => {
    expect(route.request().method()).toBe("PUT");
    const { kept } = route.request().postDataJSON();
    writes.push(kept);
    return route.fulfill({ json: { kept } });
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/sessions");
  const main = page.getByRole("main");
  const rows = main.getByRole("link", { name: /^Open / });
  await expect(rows.first()).toHaveAccessibleName(/older-02/);
  await main.getByRole("searchbox").fill("EXAMPLE-next");
  await expect(rows).toHaveCount(1);
  const more = main.getByRole("button", { name: /More actions/ });
  await more.click();
  await page.getByRole("menuitem", { name: "Keep history", exact: true }).click();
  await expect(main.getByText("Kept", { exact: true })).toBeVisible();
  await main.getByRole("searchbox").clear();
  await main.getByRole("button", { name: "Filters", exact: true }).click();
  await main.getByLabel("Kept only").check();
  view.send({ type: "session_updated", session: { ...current, status: "STOPPED" } });
  await expect(
    main.getByRole("list", { name: "Sessions" }).getByText("Stopped", { exact: true })
  ).toBeVisible();
  await expect(rows).toHaveCount(1);
  await more.click();
  await page.getByRole("menuitem", { name: /Stop keeping/ }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(writes).toEqual([true]);
  await more.click();
  await page.getByRole("menuitem", { name: /Stop keeping/ }).click();
  await page.getByRole("button", { name: "Allow cleanup" }).click();
  await expect(rows).toHaveCount(0);
  expect(writes).toEqual([true, false]);
  view.send({ type: "session_keep_updated", sessionId: "older-02", kept: true });
  await expect(rows.first()).toHaveAccessibleName(/older-02/);
});
