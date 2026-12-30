import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import * as OTPAuth from "otpauth";
import { capture, checkParallel } from "./parallel-smoke.mjs";
import { checkSessionRecovery } from "./session-recovery-smoke.mjs";

// The parent owns the temporary account, server and home. Never include sign-in data in a trace.
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { baseUrl, home, password, slowCheckout } = JSON.parse(input);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl));
const project = join(home, "sample project");
await mkdir(project);
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
let step = "launch";
let parallelStarted = false;
try {
  const context = await browser.newContext({ baseURL: baseUrl, serviceWorkers: "block" });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort()
  );
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error.name));
  const clickButton = (name) => page.getByRole("button", { name, exact: true }).click();

  step = "bootstrap sign-in";
  await page.goto("/");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await clickButton("Sign in");

  step = "first-run MFA";
  await page.locator("details summary").filter({ hasText: "Enter setup key manually" }).click();
  const key = await page.locator("details[open] code").textContent();
  const verifier = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(key.trim()) });
  await page.getByLabel("Authenticator code").fill(verifier.generate());
  await clickButton("Verify MFA and continue");
  await clickButton("Enter dashboard");
  await page.getByRole("main").waitFor();

  step = "choose an installed command directly from the dashboard";
  const main = page.getByRole("main");
  const choose = main.getByRole("button", { name: "Start with OpenCode" });
  await choose.waitFor();
  await main.getByRole("heading", { name: "Compare approaches" }).waitFor();
  await expect(main.getByRole("button", { name: "Start with Claude Code" })).toHaveCount(0);
  await capture(page, "01-home");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(choose).toBeInViewport();
  await capture(page, "01-home-phone");
  await page.setViewportSize({ width: 1280, height: 800 });
  await choose.click();
  const dialog = page.getByRole("dialog");
  step = "load the three provider logos from the installed dashboard";
  for (const [name, asset] of [
    ["Claude Code", "claude"],
    ["Codex", "codex"],
    ["OpenCode", "opencode"],
  ]) {
    const logo = dialog.getByRole("button", { name, exact: true }).locator("img");
    await expect(logo).toBeVisible();
    await expect(logo).toHaveAttribute("src", new RegExp(`^/assets/${asset}-[\\w-]+\\.svg$`));
    await logo.evaluate((image) => image.decode());
    const response = await context.request.get(await logo.getAttribute("src"));
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-type"], /^image\/svg\+xml\b/);
  }
  await expect(dialog.getByRole("button", { name: "OpenCode" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await capture(page, "03-create");
  step = "select a directory on the CodePiper machine";
  await dialog.getByRole("button", { name: "Browse folders" }).click();
  const folders = page.getByRole("dialog", { name: "Choose a folder" });
  await folders.getByRole("option", { name: "sample project", exact: true }).click();
  await expect(folders.getByText("No subfolders here.")).toBeVisible();
  await folders.getByRole("button", { name: "Use folder" }).click();
  await expect(dialog.getByLabel("Working directory")).toHaveValue(project);
  step = "save only the validated folder and choose it again in a fresh form";
  await clickButton("Save workspace");
  const save = page.getByRole("dialog", { name: "Save workspace" });
  await expect(save.getByLabel("Name")).toHaveValue("sample project");
  await save.getByLabel("Name").fill("June reports");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect(save).toBeHidden();
  const selected = dialog.getByLabel("Saved workspace");
  await expect(selected.locator("option:checked")).toContainText("June reports");
  const savedId = await selected.inputValue();
  assert(savedId);
  await clickButton("Close session form");
  assert.equal((await (await context.request.get("/api/sessions")).json()).sessions.length, 0);
  await page.reload();
  await choose.click();
  await selected.selectOption(savedId);
  await expect(dialog.getByRole("region", { name: "Launch summary" })).toContainText(project);
  step = "launch a stand-in through the production session form";
  await dialog.getByText("Directory valid").waitFor();
  await expect(dialog.getByRole("button", { name: "Create Session" })).toBeEnabled();
  await capture(page, "04-ready");
  await page.setViewportSize({ width: 375, height: 812 });
  await capture(page, "04-ready-phone");
  await expect(dialog.getByRole("button", { name: "Create Session" })).toBeInViewport();
  await clickButton("Create Session");
  await page.waitForURL(/\/sessions\/[a-f0-9-]+/);
  const id = new URL(page.url()).pathname.split("/")[2];

  step = "confirm the live process";
  await expect
    .poll(async () => {
      const output = await context.request.get(`/api/sessions/${id}/output`);
      return output.ok() && (await output.json()).output.includes("Standalone fixture ready");
    })
    .toBe(true);

  step = "insert a file path from the active session without sending the draft";
  await mkdir(join(project, "reports"));
  await writeFile(
    join(project, "reports", "June totals.csv"),
    "Only the name belongs in the picker."
  );
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await page.getByTitle("Write a message, with images").click();
  await message.fill("Check the totals in ");
  await clickButton("Insert path");
  const paths = page.getByRole("dialog", { name: "Insert a path" });
  await paths.getByRole("option", { name: "Open reports/" }).click();
  const report = paths.getByRole("option", { name: "Insert reports/June totals.csv" });
  await expect(report).toBeVisible();
  await capture(page, "04-path-phone");
  await report.click();
  const draft = 'Check the totals in "./reports/June totals.csv"';
  await expect(message).toHaveValue(draft);
  await expect(message).toBeFocused();
  await page.reload();
  await expect(message).toHaveValue(draft);
  const screen = await context.request.get(`/api/sessions/${id}/output`);
  assert.equal(screen.status(), 200);
  assert(!(await screen.json()).output.includes("June totals"));
  await message.fill("");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await main.getByRole("list", { name: "Session overview" }).getByText("Terminal open").waitFor();
  await main.getByText(/No transcript usage recorded/).waitFor();
  await capture(page, "05-running");
  step = "edit session tags";
  await page.goto("/sessions");
  await page.getByRole("button", { name: /Edit tags for/ }).click();
  await page.getByLabel("Tags separated by commas").fill("Review, Fast, review");
  await clickButton("Save tags");
  const tag = page.getByRole("button", { name: "Filter by tag review" });
  await tag.waitFor();
  await page.reload();
  await tag.waitFor();
  step = "search after reloading saved tags";
  const search = page.getByRole("searchbox", { name: "Search sessions" });
  await search.fill("nonmatching-value");
  await page.getByText(/No sessions match/).waitFor();
  await search.fill("review");
  await tag.waitFor();

  step = "create a global policy and read it back";
  await page.goto("/policies");
  await clickButton("New Policy");
  await dialog.getByLabel("Name *").fill("Check the sample");
  await clickButton("Add rule");
  await clickButton("Read");
  await clickButton("Create Policy");
  const policy = page.getByRole("button", { name: "Edit policy Check the sample" });
  await policy.waitFor();
  await page.reload();
  await policy.waitFor();

  step = "stop and check aggregate metrics";
  const stopped = await context.request.post(`/api/sessions/${id}/stop`);
  assert(stopped.ok());
  const metrics = await context.request.get("/api/metrics");
  assert(metrics.ok());
  assert.match(await metrics.text(), /^codepiper_/m);
  parallelStarted = true;
  await checkParallel({
    page,
    context,
    home,
    slowCheckout,
    step: (name) => {
      step = name;
    },
  });
  await checkSessionRecovery({
    page,
    context,
    project,
    step: (name) => {
      step = name;
    },
  });
  assert.deepEqual(errors, []);
  console.log(
    "[dashboard-smoke] pass: sign-in, MFA, launch, tags, search, policy, stop and metrics"
  );
} catch (error) {
  console.error(`[dashboard-smoke] ${step} failed (${error.name})`);
  if (
    parallelStarted ||
    step.startsWith("launch") ||
    step.startsWith("choose") ||
    step.startsWith("confirm")
  ) {
    // Keep diagnostics limited to fixture line numbers and the failing interaction.
    const location = String(error.stack).match(
      /(?:session-recovery|parallel|dashboard)-smoke\.mjs:\d+:\d+/
    )?.[0];
    const method = String(error.message).match(/^(locator|page|expect)\.[a-zA-Z]+/i)?.[0];
    console.error("[dashboard-smoke]", location ?? "post-run assertions", method ?? "check");
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
