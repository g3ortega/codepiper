import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function capture(page, name) {
  const directory = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

export async function checkSavedReference(context, launchId, target) {
  const tab = await context.newPage();
  const requests = [];
  const isSession = !!target.sessionId;
  tab.setDefaultTimeout(15000);
  tab.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (
      request.method() === "POST" &&
      (pathname === "/api/sessions" || pathname === "/api/parallel")
    )
      requests.push(pathname);
  });
  try {
    if (isSession) await tab.setViewportSize({ width: 375, height: 812 });
    await tab.goto("/sessions");
    await tab.getByRole("button", { name: "Find launch", exact: true }).click();
    const dialog = tab.getByRole("dialog", { name: "Find a launch" });
    const saved = () => tab.evaluate(() => sessionStorage.getItem("codepiper.pending-session.v1"));
    assert.equal(await saved(), null);
    await dialog.getByLabel("Launch reference").fill(launchId.toUpperCase());
    await dialog.getByRole("button", { name: "Check reference" }).click();
    const link = dialog.getByRole("link", {
      name: isSession ? "Open session" : "Review run",
      exact: true,
    });
    const path = isSession
      ? `/sessions/${target.sessionId}/terminal`
      : `/parallel?run=${target.runId}`;
    await expect(link).toHaveAttribute("href", path);
    await expect(dialog.getByRole("button", { name: "Check reference" })).toBeEnabled();
    await expect(dialog.getByRole("link")).toHaveCount(1);
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await capture(tab, isSession ? "17-find-phone" : "18-find-run");
    await link.click();
    await tab.waitForURL(`**${path}`);
    const main = tab.getByRole("main");
    if (isSession) {
      await expect(main.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    } else {
      await expect(main.getByRole("article", { name: "Terminal B" })).toContainText(
        "Checkout retained"
      );
    }
    assert.equal(await saved(), null);
    assert.deepEqual(requests, []);
    console.log(
      `[find-launch] pass: ${isSession ? "session" : "parallel run"} found in a separate tab, no launch or stored reminder`
    );
  } finally {
    await tab.close();
  }
}

export async function checkParallel({ page, context, home, step, slowCheckout }) {
  const root = await realpath(home);
  const repo = join(root, "receipt-parser");
  const file = "src/total amount.ts";
  const action = (name) => page.getByRole("button", { name, exact: true });
  const panel = (name) => page.getByRole("article", { name: `Terminal ${name}` });
  const git = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, ...args], {
      env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
      encoding: "utf8",
      timeout: 12000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const screenshot = (name) => capture(page, name);
  const fits = async () => {
    expect(
      await page.getByRole("main").evaluate((node) => node.scrollWidth <= node.clientWidth + 1)
    ).toBe(true);
  };
  const setText = (dir, name) => writeFile(join(dir, file), `export const total = ${name};\n`);
  const read = (id) =>
    context.request.get(`/api/sessions/${id}/output`).then((response) => response.json());
  page.setDefaultTimeout(15000);
  step("new Git repository in disposable home");
  await mkdir(join(repo, "src"), { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Test operator");
  git(repo, "config", "user.email", "test@example.invalid");
  await setText(repo, "subtotal");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "Initial calculation");
  await setText(repo, "unsavedChanges");
  const startingCommit = git(repo, "rev-parse", "HEAD");
  await page.goto("/");
  await page.getByRole("link", { name: "Parallel sessions", exact: true }).click();

  step("preflight and launch independent terminals from the dashboard");
  await page.getByLabel("Repository directory").fill(repo);
  await page.getByLabel("Run name").fill("Rounding rules");
  await page.getByText("Local edits will stay in your original checkout.").waitFor();
  await action("Add terminal").click();
  await expect(page.getByLabel("Provider C")).toHaveValue("codex");
  await expect(page.getByLabel("Provider C").locator('option[value="claude-code"]')).toBeDisabled();
  await action("Remove terminal C").click();
  await expect(page.getByLabel("Provider A")).toHaveValue("codex");
  await expect(page.getByLabel("Provider B")).toHaveValue("opencode");
  await screenshot("launch");
  await fits();
  await page.setViewportSize({ width: 360, height: 740 });
  await fits();
  await screenshot("launch-mobile");
  await page.setViewportSize({ width: 1360, height: 900 });
  const submitted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/parallel"
  );
  await action("Start 2 terminals").click();
  const result = await submitted;
  assert.equal(result.status(), 201);
  const { group } = await result.json();
  const [first, second] = group.members;
  const comparison = `/parallel?run=${group.id}`;
  assert.equal(group.baseCommit, startingCommit);
  await page.waitForURL(`**${comparison}`);
  await page.getByText("No file changes yet").waitFor();
  await panel("B").getByText("OpenCode", { exact: true }).waitFor();
  for (const member of group.members) {
    assert.equal(member.cwd, join(`${repo}-worktrees`, member.id));
    assert.equal(git(member.cwd, "rev-parse", "HEAD"), startingCommit);
    await expect
      .poll(async () => (await read(member.id)).output, { timeout: 15000 })
      .toContain("fixture ready");
    assert.equal(
      await readFile(join(member.cwd, file), "utf8"),
      "export const total = subtotal;\n"
    );
  }

  step("keep a shared task in the two composers without typing into either pane");
  const sharedTask = "Compare rounding rules for café receipts.";
  // A terminal shows its first text a moment before the dashboard hears that it runs.
  for (const name of ["A", "B"]) await expect(panel(name)).not.toContainText("Starting");
  await action("Draft task").click();
  const draft = page.getByRole("dialog", { name: "Draft a shared task" });
  await draft.getByRole("textbox", { name: "Task", exact: true }).fill(sharedTask);
  await screenshot("parallel-draft");
  await action("Save 2 drafts").click();
  await expect(draft).toBeHidden();
  await writeFile(join(second.cwd, "src/notes.md"), "private fixture text\n");
  step("insert a path from the right worktree without writing to either terminal");
  for (const [name, member] of [
    ["A", first],
    ["B", second],
  ]) {
    await panel(name).getByRole("link", { name: "Terminal", exact: true }).click();
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(message).toHaveValue(sharedTask);
    await action("Session folder and ID").click();
    const details = page.getByRole("dialog", { name: "Session folder and ID" });
    for (const value of [member.cwd, group.repoRoot, member.id]) {
      await expect(details.getByText(value, { exact: true })).toBeVisible();
    }
    await action("Close session details").click();
    await expect(message).toHaveValue(sharedTask);
    await message.fill(`${sharedTask} @src/`);
    await message.press("Tab");
    const paths = page.getByRole("dialog", { name: "Insert a path" });
    const source = paths.getByRole("option", { name: `Insert ${file}` });
    await expect(source).toBeVisible();
    await expect(paths.getByRole("option", { name: "Insert src/notes.md" })).toHaveCount(
      member === second ? 1 : 0
    );
    if (member === second) await screenshot("parallel-insert-path");
    await source.click();
    await expect(message).toHaveValue(`${sharedTask} "./${file}"`);
    await message.fill("");
    await page.goBack();
    await page.waitForURL(`**${comparison}`);
    await panel(name).waitFor();
    const { output } = await read(member.id);
    assert(!(output.includes("Compare rounding") || output.includes("Receipt:")));
  }

  step("compare two real worktrees, untracked paths and the base");
  await setText(first.cwd, "roundOnce(subtotal)");
  git(first.cwd, "commit", "-am", "Round the final value");
  await setText(second.cwd, "roundItems(subtotal)");
  await action("Refresh").click();
  await action("1 shared").waitFor();
  await expect(action("src/notes.md")).toBeDisabled();
  await action("1 shared").click();
  await expect(action("src/notes.md")).toHaveCount(0);
  await action(`Compare ${file}`).click();
  const diff = page.getByRole("region", { name: "Unified diff" });
  await expect(diff).toContainText("-export const total = roundOnce(subtotal);");
  await expect(diff).toContainText("+export const total = roundItems(subtotal);");
  await fits();
  await screenshot("comparison");
  await page.getByLabel("Compare from").selectOption("base");
  await expect(diff).toContainText("-export const total = subtotal;");
  await setText(second.cwd, "roundAtEnd(subtotal)");
  await action("Refresh").click();
  await expect(diff).toContainText("+export const total = roundAtEnd(subtotal);");
  await expect(diff).toContainText("-export const total = subtotal;");
  await page.setViewportSize({ width: 360, height: 740 });
  await diff.scrollIntoViewIfNeeded();
  await fits();
  await screenshot("comparison-mobile");
  await page.setViewportSize({ width: 1360, height: 900 });
  const download = page.waitForEvent("download");
  await action("Report ZIP").click();
  const report = await download;
  assert.equal(report.suggestedFilename(), `codepiper-${group.id.slice(0, 12)}.zip`);
  const bytes = await readFile(await report.path());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  await report.delete();

  step("open committed review and return through the live switcher");
  await panel("A").getByRole("link", { name: "Review commits" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${first.id}/git\\?base=${startingCommit}$`));
  await action(`Branch ${file}`).click();
  const modified = page.locator(".monaco-diff-editor .modified .view-lines");
  await expect(modified).toContainText("roundOnce", { timeout: 15000 });
  await action("Switch sessions").click();
  const chooser = page.getByRole("dialog");
  await page.getByLabel("Search live sessions").fill("rounding opencode");
  await chooser.getByText("Rounding rules · B", { exact: true }).waitFor();
  await chooser.getByRole("button", { name: /^Pin / }).click();
  await screenshot("switcher");
  await chooser.getByRole("link", { name: /Parallel run Rounding rules/ }).click();
  await panel("B").getByRole("link", { name: "Working changes" }).click();
  await action(`Unstaged ${file}`).click();
  await expect(modified).toContainText("roundAtEnd", { timeout: 15000 });

  step("review drafts survive tab switches and reject stale file anchors");
  await page.locator(".monaco-diff-editor .modified .line-numbers").first().click();
  await page.getByLabel("Feedback for the agent").fill("What happens for a refund?");
  await action("Save note").click();
  await action("Mark reviewed").click();
  await action("Untracked src/notes.md").click();
  await expect(modified).toContainText("private");
  await action("Add note").click();
  await page.getByLabel("Feedback for the agent").fill("Document the rounding mode.");
  await action("Save note").click();
  await page.getByRole("tab", { name: "Policies" }).click();
  await page.getByRole("tab", { name: "Git" }).click();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Dashboard" })
    .click();
  const resume = page.getByRole("link", { name: /Continue review/ });
  await expect(resume).toHaveAttribute("href", `/sessions/${second.id}/git`);
  await expect(resume).toContainText("2 saved notes");
  await expect(page.getByRole("main")).not.toContainText(
    /What happens for a refund|Document the rounding mode/
  );
  await page.getByRole("list", { name: "Recent parallel runs" }).waitFor();
  await page.mouse.move(1, 1);
  await screenshot("06-continue-review");
  await resume.click();
  await action("Notes (2)").click();
  await action("Preview prompt").click();
  const prompt = page.getByRole("textbox", { name: "Feedback prompt" });
  await expect(prompt).toHaveValue(/What happens for a refund/);
  await expect(prompt).toHaveValue(/Document the rounding mode/);
  await screenshot("review-notes");
  // Hold test text in the isolated page. Leave the host clipboard untouched.
  await page.evaluate(() => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value) => {
          copied = value;
        },
        readText: async () => copied,
      },
    });
  });
  await setText(second.cwd, "roundDifferently(subtotal)");
  await action("Copy prompt").click();
  await page.getByText(/The files changed/).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "");
  await action("Preview prompt").click();
  await expect(prompt).toHaveValue(/Document the rounding mode/);
  await expect(prompt).not.toHaveValue(/refund/);
  await action("Copy prompt").click();
  await expect(page.getByText("Prompt copied.")).toBeVisible();
  await expect(page.getByText("1 outdated · 0 sent · 1 included", { exact: true })).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await prompt.inputValue()
  );

  step("type into one terminal without sending input to its sibling");
  const receipts = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || !payload.includes("_ack")) return;
      const { op, sessionId } = JSON.parse(payload);
      if (sessionId === first.id && /^pty_(key|paste|input)_ack$/.test(op)) receipts.push(op);
    });
  });
  await page.goto(comparison);
  await panel("B").waitFor();
  for (const member of group.members) {
    assert(!(await read(member.id)).output.includes("Receipt:"));
  }
  await panel("A").getByRole("link", { name: "Terminal", exact: true }).click();
  const terminal = page.locator(".xterm-helper-textarea");
  await terminal.focus();
  await page.keyboard.type("subtotal");
  await page.keyboard.press("Enter");
  const currentOutput = async () => (await read(first.id)).output;
  await expect.poll(currentOutput, { timeout: 15000 }).toContain("Receipt: subtotal");
  await expect.poll(() => receipts.filter((op) => op === "pty_input_ack").length).toBe(8);
  assert.equal(receipts.at(-1), "pty_key_ack");

  step("paste and press Enter in one browser event turn after reconnecting");
  await page.reload();
  await terminal.focus();
  await terminal.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "round 12.50");
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })
    );
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
    );
  });
  await expect.poll(currentOutput, { timeout: 15000 }).toContain("Receipt: round 12.50");
  await expect.poll(() => receipts.slice(-2)).toEqual(["pty_paste_ack", "pty_key_ack"]);
  assert.equal(((await currentOutput()).match(/Receipt:/g) ?? []).length, 2);
  assert(!(await read(second.id)).output.includes("Receipt:"));

  step("reactivate run by URL and stop without losing either checkout");
  await page.goto(comparison);
  await panel("B").waitFor();
  for (const member of group.members) {
    const ended = await context.request.post(`/api/sessions/${member.id}/stop`);
    assert(ended.ok());
  }
  await page.reload();
  await panel("A").getByText("Stopped").waitFor();
  await action(`Compare ${file}`).click();
  await expect(diff).toContainText("roundDifferently");
  assert.equal(await readFile(join(repo, file), "utf8"), "export const total = unsavedChanges;\n");
  await screenshot("08-stopped");

  step("inspect the two registered checkouts without touching their files");
  const beforeInspection = [repo, first.cwd, second.cwd].map((dir) =>
    git(dir, "status", "--porcelain")
  );
  await action("Find checkouts").click();
  const inspector = page.getByRole("dialog", { name: "Find checkouts" });
  await expect(inspector.getByLabel("Source repository")).toHaveValue(repo);
  await action("Inspect worktrees").click();
  const registered = inspector.getByRole("list", { name: "Matching worktrees" });
  await expect(registered.getByRole("listitem")).toHaveCount(2);
  for (const member of group.members) {
    const entry = registered.getByRole("listitem").filter({ hasText: member.cwd });
    await expect(entry).toContainText("Verified");
    await expect(entry).toContainText(member.branch);
    await expect(entry).toContainText(git(member.cwd, "rev-parse", "HEAD").slice(0, 10));
  }
  await expect(registered).toContainText("1 untracked");
  await expect(registered).not.toContainText("notes.md");
  await expect(registered).not.toContainText("private fixture text");
  await screenshot("15-checkouts");
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  assert(await inspector.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await screenshot("15-checkouts-phone");
  await action("Close checkout inspector").click();
  await page.setViewportSize(desktop);
  assert.deepEqual(
    [repo, first.cwd, second.cwd].map((dir) => git(dir, "status", "--porcelain")),
    beforeInspection
  );
  console.log(
    "[checkout-inspector] pass: two Git registrations, verified branch and commit, untracked counts, mobile, no changes"
  );
  step("return to a stopped comparison from the dashboard");
  await page.goto("/");
  const recent = page.getByRole("list", { name: "Recent parallel runs" });
  const original = recent.getByRole("link", { name: /Rounding rules/ });
  await expect(original).toContainText("Stopped");
  await expect(original).toHaveAttribute("href", comparison);
  await screenshot("09-return");
  await original.click();
  await panel("A").getByRole("link", { name: "History" }).waitFor();
  await action("Reuse setup").click();
  await expect(page.getByLabel("Repository directory")).toHaveValue(repo);
  await expect(page.getByLabel("Branch or commit")).toHaveValue(startingCommit);
  await expect(page.getByLabel("Run name")).toHaveValue("Rounding rules");
  await expect(page.getByLabel("Provider B")).toHaveValue("opencode");
  await page.getByText("Local edits will stay in your original checkout.").waitFor();
  await screenshot("10-reuse");
  const history = async () => (await (await context.request.get("/api/parallel")).json()).groups;
  assert.equal((await history()).length, 1);
  step("lose a checkout before and after worktree creation in the same run");
  await rename(join(root, "bin", "git-on-failure"), join(root, "bin", "git"));
  const launch = async (n, status) => {
    const reply = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/parallel" && r.request().method() === "POST",
      { timeout: 45_000 }
    );
    await action(`Start ${n} terminals`).click();
    const response = await reply;
    assert.equal(response.status(), status);
    const { group } = await response.json();
    await page.waitForURL(`**/parallel?run=${group.id}`);
    return group;
  };
  await page.getByLabel("Run name").fill("Recover rounding work");
  await action("Add terminal").click();
  const mixedStarted = performance.now();
  const mixed = await launch(3, 207);
  if (slowCheckout) {
    assert(performance.now() - mixedStarted >= 14_900, "Slow checkout was not exercised");
    console.log("[slow-checkout] browser received the receipt after a 15-second Git delay");
  }
  assert.deepEqual(
    mixed.members.map((m) => m.index),
    [0]
  );
  await expect(panel("B")).toContainText("Checkout retained");
  await expect(panel("C")).toContainText("No checkout was found");
  await expect(panel("C").getByRole("link")).toHaveCount(0);
  const retained = mixed.slots[1];
  assert.equal(git(retained.cwd, "rev-parse", "HEAD"), startingCommit);
  await setText(retained.cwd, "recoverTotal(subtotal)");
  await page.reload();
  await expect(panel("B")).toContainText("1 tracked");
  await action(`Compare ${file}`).click();
  await expect(diff).toContainText("recoverTotal");
  await screenshot("11-partial");
  await page.setViewportSize({ width: 375, height: 812 });
  await fits();
  await panel("B").evaluate((node) => node.scrollIntoView({ block: "center" }));
  await screenshot("11-partial-phone");
  await page.setViewportSize({ width: 1360, height: 900 });
  assert((await context.request.post(`/api/sessions/${mixed.members[0].id}/stop`)).ok());
  step("reopen an all-failed run after leaving the page");
  await action("Reuse setup").click();
  await page.getByLabel("Run name").fill("Check failed launch");
  await action("Remove terminal C").click();
  await page.getByLabel("Provider A").selectOption("opencode");
  const failed = await launch(2, 500);
  assert.equal(failed.members.length, 0);
  await expect(panel("B")).toContainText("Checkout retained");
  await page.goto("/");
  await recent.getByRole("link", { name: /Check failed launch/ }).click();
  await expect(panel("A")).toContainText("No checkout was found");
  await expect(panel("B").getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("Open a terminal to start work");
  await screenshot("12-failed");
  assert.equal((await history()).length, 3);
  step("lose an actual response, identify the right run after reload and refuse a duplicate");
  await action("Reuse setup").click();
  await expect(page.getByLabel("Run name")).toHaveValue("Check failed launch");
  await page.getByLabel("Provider A").selectOption("codex");
  await page.getByLabel("Run name").fill(mixed.label);
  let intercepted;
  let posts = 0;
  await page.route("**/api/parallel", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    posts++;
    const response = await route.fetch({ maxRetries: 0 });
    intercepted = {
      status: response.status(),
      body: await response.json(),
      launchId: req.headers()["x-codepiper-launch-id"],
      input: req.postDataJSON(),
    };
    await route.abort("failed");
  });
  await action("Start 2 terminals").click();
  await expect(page.getByRole("alert").filter({ hasText: "couldn’t confirm" })).toBeVisible({
    timeout: 30000,
  });
  assert.equal(intercepted.status, 207);
  const { launchId, body, input } = intercepted;
  assert(launchId && launchId === body.group.launchId);
  assert.notEqual(body.group.id, mixed.id);
  assert.equal(body.group.label, mixed.label);
  assert.equal(body.group.members.length, 1);
  const liveId = body.group.members[0].id;
  const liveSession = async () =>
    (await (await context.request.get(`/api/sessions/${liveId}`)).json()).session;
  const originalPid = (await liveSession()).pid;
  assert(Number.isInteger(originalPid) && originalPid > 0);
  assert.equal(new URL(page.url()).searchParams.get("launch"), launchId);
  await page.reload();
  await expect(action("Open recovered run")).toBeVisible();
  await expect(page.getByLabel("Repository directory")).toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "Recorded terminals" }).getByRole("listitem")
  ).toHaveCount(2);
  await expect(page.getByText("1 of 2 didn’t start", { exact: true })).toBeVisible();
  await screenshot("13-recovered");
  await checkSavedReference(context, launchId, { runId: body.group.id });
  assert.equal(new URL(page.url()).searchParams.get("launch"), launchId);
  await action("Open recovered run").click();
  await page.waitForURL(`**/parallel?run=${body.group.id}`);
  await expect(panel("B")).toContainText("Checkout retained");
  assert.equal(posts, 1);
  const conflict = await context.request.post("/api/parallel", {
    headers: { "X-CodePiper-Launch-ID": launchId },
    data: input,
  });
  assert.equal(conflict.status(), 409);
  assert.equal((await conflict.json()).runId, body.group.id);
  assert.equal((await history()).length, 4);
  assert.equal((await liveSession()).pid, originalPid);
  assert((await context.request.post(`/api/sessions/${liveId}/stop`)).ok());
  console.log(
    "[launch-reference] pass: dropped HTTP reply, matching run after reload, duplicate refused"
  );
  assert.equal(await readFile(join(repo, file), "utf8"), "export const total = unsavedChanges;\n");
  assert.equal(
    await readFile(join(retained.cwd, file), "utf8"),
    "export const total = recoverTotal(subtotal);\n"
  );
  console.log(
    "[recovery-browser] pass: resume saved notes, stopped run, reuse original commit, partial and all-failed recovery, retained checkout diff"
  );
  console.log(
    "[parallel-browser] pass: launch, live diff, ZIP, mobile width, committed and working review, switcher, stale copy guard, terminal typing, paste before Enter, retained edits"
  );
}
