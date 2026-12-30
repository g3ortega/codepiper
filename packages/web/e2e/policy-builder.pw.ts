import { expect, type Page, test } from "@playwright/test";

const policy = {
  id: "notes",
  name: "Project notes",
  sessionId: "review-notes",
  enabled: false,
  priority: 17,
  description: "Demo review",
  createdAt: "2026-01-10T12:00:00Z",
  updatedAt: "2026-01-10T12:00:00Z",
  rules: [
    {
      id: "manual",
      action: "ask",
      tool: ["Read", "{Glob,Grep}", "!ReadDraft"],
      cwd: ["/examples/notes", "/examples/archive"],
      session: "review-*",
      args: { file_path: ["*.md", "*.txt"], format: "plain" },
      reason: "Ask the author",
    },
    { id: "other", action: "deny", reason: "Other requests" },
  ],
};

async function openPolicies(page: Page, baseURL?: string, failFirstSave = false) {
  const origin = new URL(baseURL ?? "").origin;
  const writes: { path: string; method: string; body: unknown }[] = [];
  const responses: Record<string, unknown> = {
    "/api/auth/status": { authenticated: true, setupRequired: false, mfaEnabled: true },
    "/api/settings/daemon": { settings: {} },
    "/api/notifications/counts": { counts: { totalUnread: 0, bySession: {} } },
    "/api/sessions": { sessions: [] },
    "/api/providers": { providers: [] },
    "/api/policies": { policies: [policy] },
    "/api/policy-sets": { policySets: [] },
  };
  await page.routeWebSocket("**/*", () => undefined);
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();
    const method = req.method();
    if (method !== "GET") {
      writes.push({ path, method, body: req.postDataJSON() });
      if (failFirstSave && writes.length === 1) {
        return route.fulfill({ status: 503, json: { error: "Save unavailable" } });
      }
      return route.fulfill({ json: { policy } });
    }
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/policies");
  await expect(page.getByRole("button", { name: "New Policy" })).toBeVisible();
  return writes;
}

test("compose, preview and reorder a global policy before an explicit save", async ({
  page,
  baseURL,
}) => {
  const writes = await openPolicies(page, baseURL);
  await page.getByRole("button", { name: "New Policy" }).click();
  const dialog = page.getByRole("dialog", { name: "Create Policy" });
  await dialog.getByLabel("Name *").fill("Review documents");
  const add = dialog.getByRole("button", { name: "Add rule" });
  await add.click();
  const allow = dialog.getByRole("radio", { name: "Allow" });
  await expect(allow).toBeChecked();
  await expect(dialog.getByRole("status", { name: "Rule 1 preview" })).toContainText(
    "Choose a tool"
  );
  await dialog.getByRole("button", { name: "Read", exact: true }).click();
  await dialog.getByRole("button", { name: "Glob", exact: true }).click();
  await expect(dialog.getByLabel("Tool patterns")).toHaveValue("Read\nGlob");
  await allow.focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: "Ask" })).toBeChecked();
  await expect(dialog.getByText(/an Ask rule blocks/)).toBeVisible();
  await dialog.getByLabel("Reason").fill("Check review scope");
  await add.click();
  await dialog.getByText("Deny", { exact: true }).click();
  await dialog.getByLabel("Tool patterns").fill("Write*");
  await dialog.getByRole("button", { name: "Move rule 2 up" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Rule 1", exact: true })).toBeFocused();
  await expect(dialog.getByRole("status", { name: "Rule 1 preview" })).toHaveText(
    "Deny tools matching “Write*”."
  );
  await expect(dialog.getByRole("status", { name: "Rule 2 preview" })).toContainText(
    "Require approval for tools matching “Read” or “Glob”"
  );
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "Create Policy" }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/policies",
      body: {
        id: expect.any(String),
        name: "Review documents",
        sessionId: null,
        priority: 0,
        enabled: true,
        rules: [
          { id: expect.any(String), action: "deny", tool: "Write*", reason: "" },
          {
            id: expect.any(String),
            action: "ask",
            tool: ["Read", "Glob"],
            reason: "Check review scope",
          },
        ],
      },
    },
  ]);
});

test("a retry preserves the scoped policy, filters, arrays and omitted tool", async ({
  page,
  baseURL,
}) => {
  const writes = await openPolicies(page, baseURL, true);
  await page.getByRole("button", { name: "Edit policy Project notes" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Policy" });
  await expect(dialog.getByText("review-notes")).toBeVisible();
  await expect(dialog.getByText("Argument “file_path”")).toBeVisible();
  await expect(dialog.getByText("Working directory")).toBeVisible();
  await expect(dialog.getByLabel("Tool patterns")).toHaveValue("Read\n{Glob,Grep}\n!ReadDraft");
  await expect(dialog.getByRole("status", { name: "Rule 2 preview" })).toHaveText("Deny any tool.");
  await dialog.getByRole("button", { name: "Grep", exact: true }).click();
  await dialog.getByLabel("Reason").fill("Review notes together");
  const save = dialog.getByRole("button", { name: "Save Changes" });
  await save.click();
  await expect(page.getByText("Save unavailable")).toBeVisible();
  await expect(dialog.getByLabel("Reason")).toHaveValue("Review notes together");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[1]).toEqual({
    path: "/api/policies/notes",
    method: "PUT",
    body: {
      name: policy.name,
      description: policy.description,
      priority: 17,
      enabled: false,
      rules: [
        {
          ...policy.rules[0],
          tool: ["Read", "{Glob,Grep}", "!ReadDraft", "Grep"],
          reason: "Review notes together",
        },
        policy.rules[1],
      ],
    },
  });
});

test("drag moves a complete draft and cancel discards the edit", async ({ page, baseURL }) => {
  const writes = await openPolicies(page, baseURL);
  const edit = page.getByRole("button", { name: "Edit policy Project notes" });
  await edit.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Rule 1", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Rule 2", exact: true })
    .dragTo(dialog.getByRole("button", { name: "Rule 1", exact: true }));
  await expect(dialog.getByRole("status", { name: "Rule 1 preview" })).toHaveText("Deny any tool.");
  await dialog.getByRole("button", { name: "Remove rule 1" }).click();
  await expect(dialog.getByLabel("Reason")).toHaveValue("Ask the author");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await edit.click();
  await expect(dialog.getByRole("status", { name: "Rule 2 preview" })).toHaveText("Deny any tool.");
  expect(writes).toEqual([]);
});

test("the editor wraps long patterns on a narrow phone and keeps controls reachable", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const writes = await openPolicies(page, baseURL);
  await page.getByRole("button", { name: "Edit policy Project notes" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Tool patterns")
    .fill("ReadProjectDocumentationWithAVeryLongCustomToolName\nGlob");
  await dialog.getByLabel("Reason").fill("Dokumentationsüberprüfung · مصادقة المراجعة");
  for (const size of ["100%", "200%"]) {
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value;
    }, size);
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await dialog.getByRole("button", { name: "Remove rule 1" }).click();
  await dialog.getByRole("button", { name: "Remove rule 1" }).click();
  await expect(dialog.getByRole("button", { name: "Add rule" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(writes).toEqual([]);
});
