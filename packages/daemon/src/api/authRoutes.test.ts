import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as crypto from "node:crypto";
import * as OTPAuth from "otpauth";
import { AuthService, hashToken } from "../auth/authService";
import { Database } from "../db/db";
import {
  handleAuthSetup,
  handleAuthStatus,
  handleCliResetPassword,
  handleMfaVerify,
} from "./authRoutes";
import type { RouteContext } from "./routes";

const password = "test-password-123";

const post = (path: string, body: object, cookie?: string) =>
  new Request(new URL(path, "http://localhost"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(body),
  });

function readOnboardingToken(response: Response) {
  const cookies = response.headers.get("Set-Cookie") ?? "";
  const token = cookies.match(/codepiper_onboarding=([a-f0-9]{64})/)?.[1];
  if (!token) throw new Error("Expected onboarding token cookie");
  return token;
}

describe("authRoutes onboarding MFA hardening", () => {
  let db: Database;
  let authService: AuthService;
  let ctx: RouteContext;
  const encryptionKey = crypto.randomBytes(32);

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    authService = new AuthService(db, encryptionKey);
    ctx = { db, authService } as RouteContext;
  });

  afterEach(async () => {
    db.close();
  });

  it("auth setup returns onboarding requirement and onboarding cookie", async () => {
    const response = await handleAuthSetup(post("/auth/setup", { password }), ctx);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.mfaSetupRequired).toBe(true);

    const setCookie = response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("codepiper_onboarding=");
    expect(setCookie).toContain("codepiper_session=");
    expect(authService.isMfaSetupPending()).toBe(true);
  });

  it("adds Secure cookie attribute on HTTPS auth setup responses", async () => {
    const response = await handleAuthSetup(
      post("https://example.com/auth/setup", { password }),
      ctx
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie") ?? "").toContain("Secure");
  });

  it("auth status reports onboardingPending without mfaSetupRequired when onboarding cookie is absent", async () => {
    await authService.setupPassword(password);
    const req = new Request("http://localhost/auth/status");

    const response = await handleAuthStatus(req, ctx);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.setupRequired).toBe(false);
    expect(body.authenticated).toBe(false);
    expect(body.onboardingPending).toBe(true);
    expect(body.mfaSetupRequired).toBe(false);
  });

  it("auth status reports mfaSetupRequired when onboarding cookie is valid", async () => {
    const setup = await handleAuthSetup(post("/auth/setup", { password }), ctx);
    const req = new Request("http://localhost/auth/status", {
      headers: { Cookie: `codepiper_onboarding=${readOnboardingToken(setup)}` },
    });

    const response = await handleAuthStatus(req, ctx);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.setupRequired).toBe(false);
    expect(body.onboardingPending).toBe(true);
    expect(body.mfaSetupRequired).toBe(true);
  });

  it("mfa verify with onboarding cookie issues session and clears onboarding state", async () => {
    const setup = await handleAuthSetup(post("/auth/setup", { password }), ctx);
    const cookie = `codepiper_onboarding=${readOnboardingToken(setup)}`;
    const { secret } = await authService.generateTotpSetup();
    const totpCode = new OTPAuth.TOTP({ secret }).generate();

    const response = await handleMfaVerify(post("/auth/mfa/verify", { totpCode }, cookie), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.recoveryCodes)).toBe(true);
    expect(typeof body.token).toBe("string");

    expect(authService.isMfaSetupPending()).toBe(false);
    expect(authService.validateSession(hashToken(body.token))).toBe(true);

    const setCookie = response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("codepiper_session=");
    expect(setCookie).toContain("codepiper_onboarding=;");
  });

  it("cli reset-password can generate and return a secure password", async () => {
    await authService.resetPassword("initial-password-123");
    const response = await handleCliResetPassword(
      post("/auth/cli/reset-password", { generate: true }),
      ctx
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.generated).toBe(true);
    expect(typeof body.password).toBe("string");
    expect(body.password.length).toBeGreaterThanOrEqual(8);
    expect(authService.isMfaSetupPending()).toBe(true);
  });
});
