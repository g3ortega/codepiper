import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function checkParallel({ page, context, home, step }) {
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
  const screenshot = async (name) => {
    const directory = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
  };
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
  await expect(page.getByLabel("Provider C")).toHaveValue("claude-code");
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

  step("compare two real worktrees, untracked paths and the base");
  await setText(first.cwd, "roundOnce(subtotal)");
  git(first.cwd, "commit", "-am", "Round the final value");
  await setText(second.cwd, "roundItems(subtotal)");
  await writeFile(join(second.cwd, "src/notes.md"), "private fixture text\n");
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
  await expect(page.getByText("1 outdated · 1 included")).toBeVisible();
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
  console.log(
    "[parallel-browser] pass: launch, live diff, ZIP, mobile width, committed and working review, switcher, stale copy guard, terminal typing, paste before Enter, retained edits"
  );
}
