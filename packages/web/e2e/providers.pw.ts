import { expect, test } from "@playwright/test";

test("switching to OpenCode never forwards another provider's launch options", async ({ page }) => {
  const sessions: unknown[] = [];
  await page.routeWebSocket("**/ws", () => undefined);
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/sessions" && request.method() === "POST") {
      sessions.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { session: { id: "fixture" } } });
    }
    const responses: Record<string, unknown> = {
      "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
      "/api/settings/daemon": { settings: {} },
      "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
      "/api/sessions": { sessions: [] },
      "/api/sessions/fixture": {
        session: {
          id: "fixture",
          provider: "opencode",
          status: "STOPPED",
          cwd: "/tmp/demo project",
          createdAt: "2026-01-10T12:00:00Z",
          updatedAt: "2026-01-10T12:00:00Z",
        },
      },
      "/api/workspaces": { workspaces: [] },
      "/api/env-sets": { envSets: [] },
      "/api/providers": { providers: [] },
      "/api/sessions/validate": { valid: true, errors: [], warnings: [], isGitRepo: false },
    };
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: { error: "Unexpected API request" } });
  });

  await page.goto("/sessions");
  await page.getByRole("main").getByRole("button", { name: "New Session" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Codex" }).click();
  await dialog.getByRole("button", { name: "Resume by ID" }).click();
  await dialog.getByLabel("Provider session ID").fill("previous-thread");
  await dialog.getByLabel("Provider arguments").fill("previous-argument");
  await dialog.getByRole("checkbox", { name: "Dangerous Mode" }).check();

  await dialog.getByRole("button", { name: "OpenCode" }).click();
  await page.setViewportSize({ width: 375, height: 710 });
  await expect(dialog.getByRole("button", { name: "OpenCode", pressed: true })).toBeVisible();
  await expect(dialog.getByText("Input checks")).toBeVisible();
  await expect(dialog.getByText("No metrics")).toBeVisible();
  await expect(dialog.getByText("Resume by ID")).toBeHidden();
  await expect(dialog.getByText("Advanced Options")).toBeHidden();
  await expect(dialog.getByRole("checkbox", { name: "Dangerous Mode" })).toBeHidden();
  const cwd = "/tmp/demo project";
  await dialog.getByLabel("Working directory").fill(cwd);
  await expect(dialog.getByText("Directory valid")).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.getByRole("button", { name: "Create Session" }).click();
  await expect(dialog).toBeHidden();
  expect(sessions).toEqual([{ provider: "opencode", cwd, dangerousMode: false }]);

  await expect(page.getByText("Session has ended")).toBeVisible();
  await expect(page.getByText(/Recover reconnects/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Recover", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Events|Logs/ })).toHaveCount(0);
});
