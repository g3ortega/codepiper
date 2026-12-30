import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { capture, checkSavedReference } from "./parallel-smoke.mjs";

export async function checkSessionRecovery({ page, context, project, step }) {
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  const previous = await (await context.request.get("/api/sessions")).json();
  const original = previous.sessions.find((item) => item.cwd === project);
  assert(original && original.status === "STOPPED");
  step("confirm a second single launch after losing the response and reloading");
  await page.goto("/sessions");
  await main.getByRole("button", { name: "New Session", exact: true }).click();
  await dialog.getByRole("button", { name: "OpenCode", exact: true }).click();
  await dialog.getByLabel("Working directory").fill(project);
  await dialog.getByText("Directory valid").waitFor();
  let intercepted;
  let starts = 0;
  await page.route("**/api/sessions", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    starts++;
    const response = await route.fetch({ maxRetries: 0 });
    intercepted = {
      status: response.status(),
      session: (await response.json()).session,
      launchId: request.headers()["x-codepiper-launch-id"],
      input: request.postDataJSON(),
    };
    await route.abort("failed");
  });
  await dialog.getByRole("button", { name: "Create Session", exact: true }).click();
  await dialog.getByRole("button", { name: "Check Sessions" }).waitFor({ timeout: 30000 });
  assert.equal(intercepted.status, 201);
  const { session, launchId, input: body } = intercepted;
  assert(session.id !== original.id && launchId && session.cwd === project);
  assert(Number.isInteger(session.pid) && session.pid > 0);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("codepiper.pending-session.v1")),
    launchId
  );
  await page.reload();
  const recovery = main.getByRole("region", { name: "Session launch recovery" });
  await expect(recovery).toContainText(session.id.slice(0, 8));
  await expect(recovery).toContainText(launchId);
  await capture(page, "14-matched");
  await checkSavedReference(context, launchId, { sessionId: session.id });
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("codepiper.pending-session.v1")),
    launchId
  );
  await recovery.getByRole("button", { name: "Open matched session" }).click();
  await page.waitForURL(`**/sessions/${session.id}/terminal`);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("codepiper.pending-session.v1")),
    null
  );
  assert.equal(starts, 1);
  const duplicate = await context.request.post("/api/sessions", {
    headers: { "X-CodePiper-Launch-ID": launchId },
    data: body,
  });
  assert.equal(duplicate.status(), 409);
  assert.deepEqual((await duplicate.json()).launch, {
    launchId,
    state: "registered",
    sessionId: session.id,
  });
  assert.equal(
    (await (await context.request.get(`/api/sessions/${session.id}`)).json()).session.pid,
    session.pid
  );
  assert((await context.request.post(`/api/sessions/${session.id}/stop`)).ok());
  console.log(
    "[single-reference] pass: dropped HTTP 201, same project, exact match after reload, duplicate refused, unchanged PID"
  );
  await page.unroute("**/api/sessions");

  step("fork a provider fixture and refuse the parent ID on reopen");
  const parentId = "11111111-1111-4111-8111-111111111111";
  const childId = "22222222-2222-4222-8222-222222222222";
  const forkStart = await context.request.post("/api/sessions", {
    headers: { "X-CodePiper-Launch-ID": crypto.randomUUID() },
    data: {
      provider: "codex",
      cwd: project,
      providerResume: { providerSessionId: parentId, mode: "fork" },
    },
  });
  assert.equal(forkStart.status(), 201);
  const fork = (await forkStart.json()).session;
  const output = async (id) =>
    (await (await context.request.get(`/api/sessions/${id}/output`)).json()).output;
  await expect.poll(() => output(fork.id)).toContain("Fork fixture ready");
  assert((await context.request.post(`/api/sessions/${fork.id}/stop`)).ok());
  const refused = await context.request.post(`/api/sessions/${fork.id}/resume`);
  assert.equal(refused.status(), 400);
  assert.match((await refused.json()).error, /fork's conversation ID/);
  await page.goto(`/sessions/${fork.id}/terminal`);
  await expect(main.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await main.getByRole("button", { name: "Resume by ID", exact: true }).click();
  const target = dialog.getByLabel("Provider session ID");
  await expect(target).toHaveValue("");
  const submit = dialog.getByRole("button", { name: "Create Session", exact: true });
  await target.fill(parentId);
  await expect(dialog.getByRole("alert")).toContainText("original conversation");
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText("Directory valid")).toBeVisible();
  await capture(page, "16-fork");
  await target.fill(childId);
  await submit.click();
  await page.waitForURL(
    (url) =>
      url.pathname.startsWith("/sessions/") &&
      url.pathname.endsWith("/terminal") &&
      !url.pathname.includes(fork.id)
  );
  const selected = new URL(page.url()).pathname.split("/")[2];
  await expect.poll(() => output(selected)).toContain("Child fixture resumed");
  assert((await context.request.post(`/api/sessions/${selected}/stop`)).ok());
  console.log(
    "[fork-recovery] pass: refused parent in daemon and browser, resumed selected child in a new shell fixture"
  );
}
