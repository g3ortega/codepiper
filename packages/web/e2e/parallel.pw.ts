import type { ParallelComparison } from "@codepiper/core/src/parallel";
import { expect, type Page, test } from "@playwright/test";
import { getProviderInfo } from "../src/lib/providerCapabilities";

const id = "0bf7d53b-aa46-41af-b02f-abfe2eac5642";
const launchIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const base = "d".repeat(40);
const path = "src/total amount.ts";
const roster: ParallelComparison["providers"] = ["codex", "opencode", "claude-code", "codex"];

function comparison(slots = [0, 1, 2, 3]): ParallelComparison {
  return {
    id,
    label: "Rounding rules",
    repoRoot: "/projects/store",
    baseCommit: base,
    providers: roster,
    createdAt: new Date(0).toISOString(),
    capturedAt: new Date().toISOString(),
    members: slots.map((index) => ({
      index,
      id: `s${index}`,
      provider: roster[index],
      status: "RUNNING",
      cwd: `/projects/store-worktrees/s${index}`,
      branch: `rounding-${index}`,
      head: base,
      files: [{ path, additions: 12345, deletions: 12345, status: "M" }],
      untracked: [],
    })),
    overlaps: [{ path, indexes: slots }],
  };
}

async function setup(page: Page, run = comparison()) {
  const state = {
    run,
    launches: [] as unknown[],
    launchIds: [] as (string | undefined)[],
    otherRuns: [] as ParallelComparison[],
    groupFailure: false,
    comparisonFailure: false,
    expired: false,
    patches: [] as string[],
    updates: [] as string[],
    launchFailure: false,
    loseReply: false,
    reads: 0,
    detailReads: 0,
  };
  await page.routeWebSocket("**/ws", (socket) =>
    socket.onMessage((data) => {
      if (/pty_(input|paste|key)/.test(String(data))) state.updates.push("terminal");
    })
  );
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const req = route.request();
    const { pathname: target, searchParams } = new URL(req.url());
    const ok = (json: unknown, status = 200) => route.fulfill({ status, json });
    if (target === "/api/auth/status")
      return ok({ authenticated: true, setupRequired: false, mfaEnabled: true });
    if (target === "/api/settings/daemon") return ok({ settings: {} });
    if (target === "/api/notifications/counts")
      return ok({ counts: { totalUnread: 0, bySession: {} } });
    if (target === "/api/sessions") return ok({ sessions: [] });
    if (target === "/api/workspaces") return ok({ workspaces: [] });
    if (target === "/api/sessions/validate")
      return ok({
        valid: true,
        isGitRepo: true,
        errors: [],
        gitInfo: { repoRoot: "/projects/store", currentBranch: "main", branches: ["main", "test"] },
      });
    if (target === "/api/parallel") {
      if (req.method() === "POST") {
        state.launches.push(req.postDataJSON());
        state.launchIds.push(req.headers()["x-codepiper-launch-id"]);
        if (state.loseReply) return route.abort("failed");
        if (state.launchFailure) return ok({ error: "Insufficient room for this run." }, 409);
        const failures = roster.flatMap((_, index) =>
          state.run.members.some((m) => m.index === index)
            ? []
            : [{ index, branch: `branch-${index}`, cwd: `/failed/${index}` }]
        );
        return ok(
          { group: state.run, failures, dirtySource: true },
          !state.run.members.length ? 500 : failures.length ? 207 : 201
        );
      }
      state.reads++;
      return state.groupFailure
        ? ok({ error: "History unavailable." }, 500)
        : ok({ groups: [...state.otherRuns, state.run] });
    }
    if (target === `/api/parallel/${id}`) {
      state.detailReads++;
      if (state.expired) return ok({ error: "Run not found. Check session retention." }, 404);
      return state.comparisonFailure ? ok({ error: "Checkout unavailable." }, 422) : ok(state.run);
    }
    if (target.endsWith("/report.zip")) return ok({ ok: true });
    if (target.endsWith("/diff")) {
      const left = searchParams.get("left"),
        right = searchParams.get("right");
      state.patches.push(`${left}→${right}`);
      return ok({
        path,
        left,
        right,
        leftExists: true,
        rightExists: true,
        patch: `-before ${left}\n+after ${right}\n`,
      });
    }
    if (req.method() !== "GET") state.updates.push(target);
    return ok({ error: "No matching fixture" }, 404);
  });
  return state;
}

test.afterEach(async ({ page }) =>
  expect((await page.pageErrors()).map((err) => err.name)).toEqual([])
);

test("a shared task fills only empty composers and reaches the terminal as an unsent draft", async ({
  page,
}) => {
  const state = await setup(page);
  const sessions = state.run.members.map((member) => ({
    ...member,
    createdAt: state.run.createdAt,
    updatedAt: state.run.createdAt,
  }));
  await page.route("**/api/sessions", (route) => route.fulfill({ json: { sessions } }));
  await page.route("**/api/sessions/s0", (route) =>
    route.fulfill({ json: { session: sessions[0] } })
  );
  await page.route("**/api/sessions/s0/output", (route) =>
    route.fulfill({ json: { output: "Ready" } })
  );
  await page.addInitScript(() => {
    sessionStorage.setItem("codepiper:input:s0:history", "{broken");
    sessionStorage.setItem("codepiper:input:s1", "Keep this separate");
    sessionStorage.setItem("codepiper:input:s3:check", "1");
  });
  const task = "Check the rounding rule.\nUse the café receipt.";
  await page.goto(`/parallel?run=${id}`);
  await page.getByRole("button", { name: "Draft task" }).click();
  const dialog = page.getByRole("dialog", { name: "Draft a shared task" });
  await expect(dialog.getByRole("checkbox", { name: /^B / })).toBeDisabled();
  await expect(dialog.getByRole("checkbox", { name: /^D .*Check previous send/ })).toBeDisabled();
  const save = dialog.getByRole("button", { name: "Save 2 drafts" });
  await expect(save).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Task", exact: true }).fill(task);
  await save.click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(() =>
      [0, 1, 2, 3].map((n) => sessionStorage.getItem(`codepiper:input:s${n}`))
    )
  ).toEqual([task, "Keep this separate", task, null]);
  expect(await page.evaluate(() => sessionStorage.getItem("codepiper:input:s3:check"))).toBe("1");
  await page
    .getByRole("article", { name: "Terminal A" })
    .getByRole("link", { name: "Terminal", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(task);
  expect(state.launches).toEqual([]);
  expect(state.updates).toEqual([]);
});

test("a phone can choose drafts individually and skip stopped or waiting terminals", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const run = comparison();
  run.members[1].status = "STOPPED";
  run.members[2].status = "NEEDS_PERMISSION";
  const state = await setup(page, run);
  await page.goto(`/parallel?run=${id}`);
  await page.getByRole("button", { name: "Draft task" }).click();
  const dialog = page.getByRole("dialog", { name: "Draft a shared task" });
  await expect(dialog.getByRole("checkbox", { name: /Stopped/ })).toBeDisabled();
  await expect(dialog.getByRole("checkbox", { name: /Needs permission/ })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /^A / }).uncheck();
  const text = dialog.getByRole("textbox", { name: "Task", exact: true });
  await text.fill("   ");
  const save = dialog.getByRole("button", { name: "Save 1 draft" });
  await expect(save).toBeDisabled();
  await text.fill("Only the fourth");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => sessionStorage.getItem("codepiper:input:s3"))).toBeNull();
  await page.getByRole("button", { name: "Draft task" }).click();
  await expect(text).toHaveValue("Only the fourth");
  await expect(dialog.getByRole("checkbox", { name: /^A / })).not.toBeChecked();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await save.click();
  expect(
    await page.evaluate(() =>
      [0, 1, 2, 3].map((n) => sessionStorage.getItem(`codepiper:input:s${n}`))
    )
  ).toEqual([null, null, null, "Only the fourth"]);
  expect(state.updates).toEqual([]);
});

test("recovers from a full daemon and keeps original letters for a partial launch", async ({
  page,
}) => {
  const state = await setup(page, comparison([0, 2, 3]));
  state.launchFailure = true;
  await page.goto("/parallel?run=new");
  const submit = page.getByRole("button", { name: "Start 4 terminals" });
  await page.getByLabel("Repository directory").fill("/projects/store");
  await page.getByLabel("Run name").fill("Rounding rules");
  await page.getByLabel("Branch or commit").fill("main");
  const add = page.getByRole("button", { name: "Add terminal" });
  await add.click();
  await add.click();
  await expect(add).toHaveCount(0);
  await submit.click();
  await expect(page.getByRole("alert")).toHaveText("Insufficient room for this run.");
  await expect(page.getByLabel("Run name")).toHaveValue("Rounding rules");
  state.launchFailure = false;
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Terminal B did not start.");
  await expect(page.getByText(/Showing 3 of 4 terminals/)).toBeVisible();
  await expect(page.getByRole("article", { name: "Terminal D" })).toBeVisible();
  const expected = {
    cwd: "/projects/store",
    label: "Rounding rules",
    base: "main",
    providers: roster,
  };
  expect(state.launches).toEqual([expected, expected]);
  await page.getByRole("button", { name: `Compare ${path}` }).click();
  await expect(page.getByRole("region", { name: "Unified diff" })).toContainText("after s2");
  expect(state.updates).toEqual([]);
});

test("refresh removes an unreadable comparison side and never downloads a JSON error", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/parallel?run=${id}`);
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await page.getByRole("button", { name: `Compare ${path}` }).click();
  const diff = page.getByRole("region", { name: "Unified diff" });
  await expect(diff).toContainText("after s1");
  await page.getByLabel("Compare from").selectOption("s1");
  await expect(diff).toContainText("after s0");
  state.comparisonFailure = true;
  await refresh.click();
  await expect(page.getByRole("alert")).toContainText("Showing the previous comparison.");
  state.run = comparison([1, 2, 3]);
  state.comparisonFailure = false;
  await refresh.click();
  await expect(diff).toContainText("after s2");
  expect(state.patches).toEqual(["s0→s1", "s1→s0", "s1→s2"]);
  const downloads: string[] = [];
  page.on("download", (item) => downloads.push(item.suggestedFilename()));
  await page.getByRole("button", { name: "Report ZIP" }).click();
  await expect(page.getByRole("alert")).toContainText("Report unavailable.");
  expect(downloads).toEqual([]);
  expect(state.updates).toEqual([]);
});

test("four candidates stay readable at phone width with binary and untracked files", async ({
  page,
}) => {
  const group = comparison();
  group.members[0].files.push({
    path: "image.jpg",
    binary: true,
    status: "M",
    additions: 0,
    deletions: 0,
  });
  group.members[1].untracked.push("notes.txt");
  group.members[3].error = "Checkout no longer available";
  group.members[3].files = [];
  const state = await setup(page, group);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/parallel");
  await expect(page.getByText("Checkout no longer available")).toBeVisible();
  await expect(page.getByRole("button", { name: "image.jpg" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "notes.txt" })).toBeDisabled();
  const filter = page.getByLabel("Filter changed files");
  await filter.fill("missing");
  await expect(page.getByText("No matching files.")).toBeVisible();
  await filter.clear();
  const button = page.getByRole("button", { name: `Compare ${path}` });
  await button.click();
  await expect(page.getByRole("region", { name: "Unified diff" })).toBeVisible();
  await expect(page.getByLabel("Compare to").locator('option[value="s3"]')).toBeDisabled();
  for (const block of [
    button,
    page.getByRole("main"),
    page.getByRole("region", { name: "Changed paths" }),
  ]) {
    expect(await block.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(state.updates).toEqual([]);
});

test("a missing run cannot redirect requests away from the parallel API", async ({ page }) => {
  const state = await setup(page);
  state.groupFailure = true;
  await page.goto("/parallel?run=unavailable");
  await expect(page.getByText("Choose a run from your history.")).toBeVisible();
  await expect(page.getByText(/History unavailable/)).toBeVisible();
  state.groupFailure = false;
  await page.getByRole("button", { name: "Retry" }).click();
  const history = page.getByLabel("Run history");
  await expect(history.locator("option:checked")).toHaveText("Choose another run");
  await history.selectOption(id);
  await expect(page.getByRole("heading", { name: "Rounding rules" })).toBeVisible();
  expect(state.launches).toEqual([]);
  expect(state.updates).toEqual([]);
});

test("a lost launch reply is never retried on the user's behalf", async ({ page }) => {
  const state = await setup(page);
  state.loseReply = true;
  await page.goto("/parallel?run=new");
  await page.getByLabel("Repository directory").fill("/projects/store");
  await page.getByLabel("Run name").fill("Keep this setup");
  const start = page.getByRole("button", { name: "Start 2 terminals" });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await expect(start).toBeDisabled();
  await page.getByLabel("Run name").press("Enter");
  const reads = state.reads;
  await page.getByRole("button", { name: "Check run history" }).click();
  await expect(page.getByText("Most recent runs on this host")).toBeVisible();
  expect(state.reads).toBeGreaterThan(reads);
  await expect(page.getByLabel("Run name")).toHaveValue("Keep this setup");
  await page.getByRole("button", { name: /Rounding rules ·/ }).click();
  await expect(page.getByRole("heading", { name: "Rounding rules" })).toBeVisible();
  expect(state.launches).toHaveLength(1);
  expect(state.updates).toEqual([]);
});

test("a lost receipt survives a reload and finds an older run with the exact launch reference", async ({
  page,
}) => {
  const state = await setup(page);
  state.loseReply = true;
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/parallel?run=new");
  await page.getByLabel("Repository directory").fill("/projects/store");
  await page.getByLabel("Run name").fill("Rounding rules");
  await page.getByRole("button", { name: "Start 2 terminals" }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  const reference = state.launchIds[0];
  expect(reference).toMatch(launchIdPattern);
  expect(new URL(page.url()).searchParams.get("launch")).toBe(reference);
  expect(page.url()).not.toContain("store");
  state.otherRuns = Array.from({ length: 6 }, () => ({
    ...state.run,
    id: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
  }));
  state.run.launchId = reference;
  await page.reload();
  const open = page.getByRole("button", { name: "Open recovered run" });
  await expect(open).toBeVisible();
  await expect(page.getByText("I checked history.", { exact: false })).toHaveCount(0);
  await expect(
    page.locator("button:enabled").filter({ hasText: /Start [234] terminals/ })
  ).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await open.click();
  await expect(page).toHaveURL(`/parallel?run=${id}`);
  expect(state.launches).toHaveLength(1);
  expect(state.updates).toEqual([]);
});

test("a failed lookup cannot enable resubmission and a deliberate fresh start uses a new reference", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/parallel?run=new");
  const start = page.getByRole("button", { name: "Start 2 terminals" });
  await page.getByLabel("Repository directory").fill("/projects/store");
  state.loseReply = true;
  await start.click();
  state.groupFailure = true;
  const lookup = page.getByRole("button", { name: "Check run history" });
  await lookup.click();
  await expect(page.getByText(/History unavailable/)).toBeVisible();
  await expect(start).toBeDisabled();
  const enable = page.getByRole("button", { name: /Enable a new launch/ });
  await expect(enable).toHaveCount(0);
  state.groupFailure = false;
  await lookup.click();
  await enable.click();
  await expect(page).toHaveURL("/parallel?run=new");
  await start.click();
  await expect(start).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  for (const value of state.launchIds) expect(value).toMatch(launchIdPattern);
  expect(new Set(state.launchIds).size).toBe(2);
});

test("all-failed HTTP 500 keeps the run link and allows a retained checkout diff across reload", async ({
  page,
}) => {
  const run = comparison([]);
  const retained = comparison([0]).members[0];
  run.slots = roster.map((provider, index) => ({
    provider,
    index,
    branch: `branch-${index}`,
    cwd: `/failed/${index}`,
    state: "failed",
    checkout: index === 0 ? "available" : index === 1 ? "missing" : "unverified",
    id: `s${index}`,
  }));
  run.retained = [{ ...retained, cwd: "/failed/0", branch: "branch-0" }];
  const state = await setup(page, run);
  await page.goto("/parallel?run=new");
  await page.getByLabel("Repository directory").fill("/projects/store");
  const add = page.getByRole("button", { name: "Add terminal" });
  await add.click();
  await add.click();
  await page.getByRole("button", { name: "Start 4 terminals" }).click();
  await expect(page).toHaveURL(`/parallel?run=${id}`);
  await expect(page.getByRole("article")).toHaveCount(4);
  await page.reload();
  const main = page.getByRole("main");
  await expect(main.getByRole("article").getByRole("link")).toHaveCount(0);
  await expect(main.getByRole("article", { name: "Terminal C" })).toContainText(
    "Git couldn’t verify"
  );
  const card = main.getByRole("article", { name: "Terminal A" });
  await expect(card).toContainText("Checkout retained");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("No permission");
        },
      },
    });
  });
  await card.getByText("Checkout path").click();
  await card.getByRole("button", { name: "Copy path" }).click();
  await expect(card.getByText(/copy it manually/)).toBeVisible();
  await expect(card.getByText("/failed/0")).toBeVisible();
  await main.getByRole("button", { name: `Compare ${path}` }).click();
  await expect(main.getByRole("region", { name: "Unified diff" })).toContainText("after s0");
  expect(state.patches).toEqual(["base→s0"]);
  expect(state.launches).toHaveLength(1);
  expect(state.updates).toEqual([]);
});

test("reuse setup is editable, restores the exact commit, and never launches on page load", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/parallel?run=${id}`);
  await page.getByRole("button", { name: "Reuse setup" }).click();
  await expect(page.getByText(/Reusing settings from/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Repository directory")).toHaveValue("/projects/store");
  await expect(page.getByLabel("Branch or commit")).toHaveValue(base);
  await expect(page.getByLabel("Run name")).toHaveValue("Rounding rules");
  await expect(page.getByLabel("Provider C")).toHaveValue("claude-code");
  await page.getByLabel("Run name").fill("Different name");
  await page.getByRole("button", { name: "Back to run" }).click();
  await expect(page.getByRole("heading", { name: "Rounding rules" })).toBeVisible();
  expect(state.launches).toHaveLength(0);
  expect(state.updates).toEqual([]);
});

test("a changing catalog gates launch, keeps deliberate choices and never offers a missing default", async ({
  page,
}) => {
  const state = await setup(page);
  let error = false;
  let present = ["opencode"];
  const options = () =>
    ["opencode", "codex", "claude-code"].map((id) => ({
      ...getProviderInfo(id),
      availability: { command: id, onPath: present.includes(id), tmuxOnPath: true },
    }));
  await page.route("**/api/providers", (route) =>
    route.fulfill({ json: { providers: options() }, status: error ? 503 : 200 })
  );
  await page.goto("/parallel?run=new");
  await page.getByLabel("Repository directory").fill("/projects/store");
  const start = page.getByRole("button", { name: "Start 2 terminals" });
  const recheck = page.getByRole("button", { name: "Recheck tools" });
  await expect(page.getByLabel("Provider A")).toHaveValue("opencode");
  await expect(page.getByLabel("Provider B")).toHaveValue("opencode");
  await expect(start).toBeEnabled();
  error = true;
  await recheck.click();
  await expect(page.getByText(/provider check failed/)).toBeVisible();
  await expect(start).toBeDisabled();
  error = false;
  present = ["codex", "opencode"];
  await recheck.click();
  await expect(page.getByLabel("Provider A")).toHaveValue("opencode");
  await page.getByLabel("Provider B").selectOption("codex");
  present = ["opencode"];
  await recheck.click();
  await expect(page.getByText(/codex is missing/)).toBeVisible();
  await expect(page.getByLabel("Provider B")).toHaveValue("codex");
  await expect(start).toBeDisabled();
  await page.getByLabel("Provider B").selectOption("opencode");
  await expect(start).toBeEnabled();
  expect(state.launches).toHaveLength(0);
});

test("pending reservations settle without a reload and distinguish interrupted, expired and older history", async ({
  page,
}) => {
  const run = comparison([]);
  run.slots = roster.map((provider, index) => ({ provider, index, state: "starting" }));
  const state = await setup(page, run);
  await page.goto(`/parallel?run=${id}`);
  await expect(page.getByText(/Checking startup progress/)).toBeVisible();
  const reads = state.detailReads;
  await expect(page.getByRole("button", { name: "Reuse setup" })).toBeDisabled();
  run.slots[0].state = "interrupted";
  run.slots[1].state = "expired";
  run.slots[2].state = "unknown";
  run.slots[3].state = "failed";
  await expect(page.getByRole("article", { name: "Terminal A" })).toContainText("Interrupted", {
    timeout: 8000,
  });
  await expect(page.getByRole("article", { name: "Terminal B" })).toContainText("History expired");
  await expect(page.getByRole("article", { name: "Terminal C" })).toContainText("No record");
  await expect(page.getByRole("article", { name: "Terminal D" })).toContainText(
    "Terminal D did not start"
  );
  await expect(page.getByLabel("Run history").locator("option:checked")).toContainText(
    "interrupted"
  );
  await expect(page.getByRole("button", { name: "Reuse setup" })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "No readable checkouts" })).toBeVisible();
  expect(state.detailReads).toBeGreaterThan(reads);
  expect(state.launches).toHaveLength(0);
});

test("changing directory discards an older validation and blocks invalid submissions", async ({
  page,
}) => {
  const state = await setup(page);
  await page.route("**/api/sessions/validate", (route) => {
    const { cwd } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        valid: cwd === "/ok",
        isGitRepo: true,
        errors: ["Invalid folder"],
        gitInfo: cwd === "/ok" ? { repoRoot: cwd, currentBranch: "main", branches: [] } : undefined,
      },
    });
  });
  await page.goto("/parallel?run=new");
  const field = page.getByLabel("Repository directory");
  const submit = page.getByRole("button", { name: "Start 2 terminals" });
  await field.fill("/ok");
  await expect(submit).toBeEnabled();
  await field.fill("/wrong");
  await expect(submit).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("Invalid folder");
  await field.fill("relative");
  await expect(page.getByText(/Use an absolute path/)).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(state.launches).toEqual([]);
});

test("authoritative expiry clears private paths, patches and old run actions", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/parallel?run=${id}`);
  await page.getByRole("button", { name: `Compare ${path}` }).click();
  await expect(page.getByRole("region", { name: "Unified diff" })).toBeVisible();
  state.expired = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Check session retention");
  await expect(page.getByRole("region", { name: "Unified diff" })).toHaveCount(0);
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reuse setup" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Report ZIP" })).toBeDisabled();
  expect(state.launches).toEqual([]);
});

test("finds checkouts after history expires without launching a run or copying unknown paths", async ({
  page,
}) => {
  const state = await setup(page);
  state.expired = true;
  let inspections = 0;
  const dir = "/projects/store";
  const branch = "working/copied-on-purpose";
  const cwd = `${dir}-worktrees/${crypto.randomUUID()}`;
  await page.route("**/api/git/retained-worktrees", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ cwd: dir });
    inspections++;
    if (inspections === 1)
      return route.fulfill({ status: 422, json: { error: "internal provider message" } });
    if (inspections === 3)
      return route.fulfill({ json: { repoRoot: dir, worktrees: [], truncated: false } });
    return route.fulfill({
      json: {
        repoRoot: dir,
        truncated: true,
        worktrees: [
          {
            cwd,
            state: "verified",
            branch,
            head: base,
            counts: { tracked: 2, untracked: 1, ignored: 4 },
          },
          { cwd: `${dir}-worktrees/nested`, state: "unverified" },
          { cwd: `${dir}-worktrees/unreachable`, state: "unknown" },
          { cwd: `${dir}-worktrees/removed`, state: "missing" },
          { cwd: `${dir}-worktrees/detached`, state: "verified", head: base, branch: "HEAD" },
        ],
      },
    });
  });
  await page.route("**/api/parallel", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { groups: [] } }) : route.fallback()
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/parallel?run=${id}`);
  const open = page.getByRole("button", { name: "Find checkouts" });
  await open.click();
  const inspector = page.getByRole("dialog", { name: "Find checkouts" });
  const source = inspector.getByLabel("Source repository");
  await expect(source).toHaveValue("");
  await source.fill("../repo");
  await expect(inspector.getByRole("alert")).toContainText("absolute path");
  await source.fill(dir);
  expect(inspections).toBe(0);
  await inspector.getByRole("button", { name: "Inspect worktrees" }).click();
  await expect(inspector.getByRole("alert")).toContainText("Couldn’t read");
  await expect(inspector).not.toContainText("internal provider message");
  await inspector.getByRole("button", { name: "Check again" }).click();
  await expect(inspector).toContainText("5 matching paths");
  await expect(inspector).toContainText("Partial results");
  await expect(inspector).toContainText("Directory missing");
  await expect(inspector).toContainText("Couldn’t verify");
  await expect(inspector).toContainText("Check incomplete");
  await expect(inspector).toContainText("Detached HEAD");
  await expect(inspector).toContainText("Change counts unavailable");
  const row = inspector.getByRole("listitem").filter({ hasText: branch });
  await expect(row).toContainText("4 ignored");
  await expect(inspector.getByRole("button", { name: "Copy path" })).toHaveCount(2);
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("unavailable");
        },
      },
    })
  );
  await row.getByRole("button", { name: "Copy path" }).click();
  await expect(row).toContainText("copy it manually");
  expect(await inspector.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await source.fill("/projects/other");
  await expect(inspector.getByRole("list")).toHaveCount(0);
  await source.fill(dir);
  await expect(inspector.getByRole("list")).toHaveCount(0);
  await inspector.getByRole("button", { name: "Inspect worktrees" }).click();
  await expect(inspector).toContainText("No matching worktrees found");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(inspections).toBe(3);
  expect(state.launches).toEqual([]);
  expect(state.updates).toEqual([]);
});

test("checkout inspection ignores an obsolete response when the source changes", async ({
  page,
}) => {
  const state = await setup(page);
  let finish!: () => void;
  const held = new Promise<void>((r) => {
    finish = r;
  });
  await page.route("**/api/git/retained-worktrees", async (route) => {
    const { cwd } = route.request().postDataJSON();
    if (cwd === state.run.repoRoot) await held;
    return route.fulfill({
      json: {
        repoRoot: cwd,
        truncated: false,
        worktrees: [{ state: "missing", cwd: `${cwd}/expired` }],
      },
    });
  });
  await page.goto(`/parallel?run=${id}`);
  await expect(page.getByRole("heading", { name: state.run.label })).toBeVisible();
  await page.getByRole("button", { name: "Find checkouts" }).click();
  const inspector = page.getByRole("dialog", { name: "Find checkouts" });
  const source = inspector.getByLabel("Source repository");
  await expect(source).toHaveValue(state.run.repoRoot);
  const first = page.waitForRequest("**/api/git/retained-worktrees");
  const inspect = inspector.getByRole("button", { name: "Inspect worktrees" });
  await inspect.click();
  await first;
  await source.fill("/other/repo");
  await inspect.click();
  await expect(inspector).toContainText("/other/repo/expired");
  finish();
  await expect(inspector).not.toContainText(`${state.run.repoRoot}/expired`);
  expect(state.launches).toEqual([]);
});

test("model requests follow their terminal when another slot is removed", async ({ page }) => {
  const state = await setup(page);
  const providers = ["codex", "opencode", "claude-code"].map((id) => ({
    ...getProviderInfo(id),
    availability: { command: id, onPath: true, tmuxOnPath: true },
    ...(id !== "opencode" && {
      launchHints: {
        dangerousModeFlags: [],
        model: { efforts: ["medium", "high"], bundled: id === "codex" },
      },
    }),
  }));
  await page.route("**/api/providers", (route) => route.fulfill({ json: { providers } }));
  let catalogs = 0;
  await page.route("**/api/providers/codex/models", (route) => {
    catalogs++;
    return route.fulfill({ json: { models: [{ id: "codex-example", efforts: ["high"] }] } });
  });
  await page.goto("/parallel?run=new");
  await page.getByLabel("Repository directory").fill("/projects/store");
  await page.getByRole("button", { name: "Add terminal" }).click();
  for (const [letter, provider] of [
    ["A", "codex"],
    ["B", "claude-code"],
    ["C", "codex"],
  ]) {
    await page.getByLabel(`Provider ${letter}`).selectOption(provider);
    await page.getByLabel(new RegExp(`Model and effort ${letter}`)).click();
  }
  await page.getByLabel("Reasoning effort A").selectOption("medium");
  await page.getByLabel("Model B", { exact: true }).selectOption("opus");
  await page.getByLabel("Model C", { exact: true }).selectOption("codex-example");
  await page.getByLabel("Reasoning effort C").selectOption("high");
  await page.getByRole("button", { name: "Remove terminal B" }).click();
  await page.getByRole("button", { name: "Start 2 terminals" }).click();
  await expect.poll(() => state.launches.length).toBe(1);
  expect(catalogs).toBe(1);
  expect(state.launches[0]).toMatchObject({
    providers: ["codex", "codex"],
    models: [{ effort: "medium" }, { model: "codex-example", effort: "high" }],
  });
});
