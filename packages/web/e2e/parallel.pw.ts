import type { ParallelComparison } from "@codepiper/core/src/parallel";
import { expect, type Page, test } from "@playwright/test";

const id = "0bf7d53b-aa46-41af-b02f-abfe2eac5642";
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
    groupFailure: false,
    comparisonFailure: false,
    patches: [] as string[],
    updates: [] as string[],
    launchFailure: false,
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
        if (state.launchFailure) return ok({ error: "Insufficient room for this run." }, 409);
        const failures = roster.flatMap((_, index) =>
          state.run.members.some((m) => m.index === index)
            ? []
            : [{ index, branch: `branch-${index}`, cwd: `/failed/${index}` }]
        );
        return ok({ group: state.run, failures, dirtySource: true }, failures.length ? 207 : 201);
      }
      return state.groupFailure
        ? ok({ error: "History unavailable." }, 500)
        : ok({ groups: [state.run] });
    }
    if (target === `/api/parallel/${id}`)
      return state.comparisonFailure ? ok({ error: "Checkout unavailable." }, 422) : ok(state.run);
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
  state.groupFailure = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByLabel("Run history").selectOption(id);
  await expect(page.getByRole("heading", { name: "Rounding rules" })).toBeVisible();
  expect(state.launches).toEqual([]);
  expect(state.updates).toEqual([]);
});
