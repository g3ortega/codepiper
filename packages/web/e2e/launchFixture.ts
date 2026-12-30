import { mkdir } from "node:fs/promises";
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { getProviderInfo } from "../src/lib/providerCapabilities";
import type { CreateSessionRequest, Session } from "../src/types/api";

export const stamp = "2026-12-26T12:00:00Z";
export const demo: Session = {
  id: "created-demo",
  provider: "codex",
  status: "RUNNING",
  cwd: "/projects/project one",
  createdAt: stamp,
  updatedAt: stamp,
};

export function provider(id: string, onPath = true, tmuxOnPath = true) {
  return { ...getProviderInfo(id), availability: { command: id, onPath, tmuxOnPath } };
}

const defaults = [provider("claude-code", false), provider("codex"), provider("opencode")];

export function releaseGate() {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  return { held, release };
}

/** Saves a screenshot when CODEPIPER_SMOKE_SCREENSHOTS names a folder. */
export async function capture(page: Page, name: string) {
  const directory = process.env.CODEPIPER_SMOKE_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

export async function fixture(page: Page, setup = false) {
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
