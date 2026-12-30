import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as crypto from "node:crypto";
import * as OTPAuth from "otpauth";
import { Database } from "../db/db";
import { AuthError, AuthService, hashToken, type LoginResult } from "./authService";

describe("AuthService", () => {
  let db: Database;
  let authService: AuthService;
  const encryptionKey = crypto.randomBytes(32);

  const login = (password: string, code?: string) =>
    authService.login(password, code, "127.0.0.1", "TestAgent");

  /** Turns on MFA. The returned app and recovery codes give valid codes. */
  async function enable() {
    const { secret } = await authService.generateTotpSetup();
    const totp = new OTPAuth.TOTP({ secret });
    const { recoveryCodes } = await authService.verifyAndEnableTotp(totp.generate());
    return { totp, recoveryCodes };
  }

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    authService = new AuthService(db, encryptionKey);
  });

  afterEach(async () => {
    db.close();
  });

  describe("Setup", () => {
    it("should report setup required when no password is set", () => {
      expect(authService.isSetupRequired()).toBe(true);
    });

    it("should set up password and return onboarding token", async () => {
      const result = await authService.setupPassword("test-password-123");
      expect(result.mfaSetupRequired).toBe(true);
      expect(result.onboardingToken).toBeDefined();
      expect(result.onboardingToken.length).toBe(64); // 32 bytes hex
      expect(authService.isSetupRequired()).toBe(false);
      expect(authService.isMfaSetupPending()).toBe(true);
    });

    it("requires MFA onboarding before regular login sessions are issued", async () => {
      await authService.setupPassword("test-password-123");
      expect(await login("test-password-123")).toHaveProperty("mfaSetupRequired");
    });

    it("completes onboarding MFA and issues a session token", async () => {
      const setupResult = await authService.setupPassword("test-password-123");
      expect(authService.validateOnboardingToken(hashToken(setupResult.onboardingToken))).toBe(
        true
      );

      const { secret } = await authService.generateTotpSetup();
      const verifyResult = await authService.completeOnboardingMfa(
        new OTPAuth.TOTP({ secret }).generate(),
        "127.0.0.1",
        "TestAgent"
      );
      expect(verifyResult.token.length).toBe(64);
      expect(verifyResult.recoveryCodes.length).toBe(8);
      expect(authService.isMfaSetupPending()).toBe(false);
      expect(authService.validateSession(hashToken(verifyResult.token))).toBe(true);
      expect(authService.validateOnboardingToken(hashToken(setupResult.onboardingToken))).toBe(
        false
      );
    });

    it("should reject setup if already configured", async () => {
      await authService.setupPassword("test-password-123");
      await expect(authService.setupPassword("another-password")).rejects.toThrow(
        "Password is already configured"
      );
    });

    it("should reject password shorter than 8 characters", async () => {
      await expect(authService.setupPassword("short")).rejects.toThrow("at least 8 characters");
    });

    it("initializes first-run bootstrap password with MFA onboarding pending", async () => {
      const bootstrap = await authService.initializeBootstrapPassword();
      expect(bootstrap.password.length).toBeGreaterThanOrEqual(8);
      expect(authService.isSetupRequired()).toBe(false);
      expect(authService.isMfaSetupPending()).toBe(true);

      expect(await login(bootstrap.password)).toHaveProperty("mfaSetupRequired");
    });

    it("generates secure passwords with mixed character classes", () => {
      const password = authService.generateSecurePassword();
      expect(password.length).toBe(24);
      expect(/[A-Z]/.test(password)).toBe(true);
      expect(/[a-z]/.test(password)).toBe(true);
      expect(/[0-9]/.test(password)).toBe(true);
      expect(/[!@#$%^&*_\-+=]/.test(password)).toBe(true);
    });
  });

  describe("Login", () => {
    beforeEach(async () => {
      await authService.resetPassword("correct-password");
    });

    it("should login with correct password", async () => {
      const { token } = (await login("correct-password")) as LoginResult;
      expect(token.length).toBe(64);
    });

    it("should reject wrong password with an AuthError and its code", async () => {
      const error = await login("wrong-password").catch((e) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect(error).toMatchObject({ code: "INVALID_CREDENTIALS", message: "Invalid password" });
    });
  });

  describe("Session Management", () => {
    let tokenHash: string;

    /** Signs in from a second browser and returns the hash of its session. */
    async function signInAgain() {
      const result = await authService.login("test-password", undefined, "127.0.0.1", "Agent2");
      return hashToken((result as LoginResult).token);
    }

    beforeEach(async () => {
      await authService.resetPassword("test-password");
      tokenHash = hashToken(((await login("test-password")) as LoginResult).token);
    });

    it("should validate a valid session", () => {
      expect(authService.validateSession(tokenHash)).toBe(true);
    });

    it("should reject an invalid token hash", () => {
      expect(authService.validateSession(hashToken("nonexistent-token"))).toBe(false);
    });

    it("should revoke a session", () => {
      authService.revokeSession(tokenHash);
      expect(authService.validateSession(tokenHash)).toBe(false);
    });

    it("should revoke all sessions", async () => {
      const second = await signInAgain();
      authService.revokeAllSessions();
      expect(authService.validateSession(tokenHash)).toBe(false);
      expect(authService.validateSession(second)).toBe(false);
    });

    it("should revoke all sessions except current", async () => {
      const current = await signInAgain();
      authService.revokeAllSessions(current);
      expect(authService.validateSession(tokenHash)).toBe(false);
      expect(authService.validateSession(current)).toBe(true);
    });

    it("should list sessions", async () => {
      await authService.login("test-password", undefined, "10.0.0.1", "Firefox");
      expect(authService.listSessions().length).toBe(2);
    });

    it("extends the expiry of a used session, with one write a minute", () => {
      const expiry = () => db.getAuthSession(tokenHash)?.expiresAt ?? 0;
      const fresh = expiry();
      const writes = db.query("SELECT total_changes()");

      authService.touchSession(tokenHash);
      expect(db.query("SELECT total_changes()")).toEqual(writes);

      db.touchAuthSession(tokenHash, fresh - 61_000);
      authService.touchSession(tokenHash);
      expect(expiry()).toBeGreaterThanOrEqual(fresh);
    });
  });

  describe("Password Change", () => {
    beforeEach(async () => {
      await authService.resetPassword("original-password");
    });

    it("should change password with correct current password", async () => {
      await authService.changePassword("original-password", "new-password-123");
      // Old password should no longer work
      await expect(login("original-password")).rejects.toThrow("Invalid password");
      // New password should work
      expect(await login("new-password-123")).toHaveProperty("token");
    });

    it("should reject change with wrong current password", async () => {
      await expect(
        authService.changePassword("wrong-password", "new-password-123")
      ).rejects.toThrow("Current password is incorrect");
    });

    it("should reject weak new password", async () => {
      await expect(authService.changePassword("original-password", "short")).rejects.toThrow(
        "at least 8 characters"
      );
    });

    it("should revoke all sessions after password change", async () => {
      const { token } = (await login("original-password")) as LoginResult;
      await authService.changePassword("original-password", "new-password-123");
      expect(authService.validateSession(hashToken(token))).toBe(false);
    });
  });

  describe("Password Reset (CLI)", () => {
    it("should reset password when none exists, and again when one exists", async () => {
      await authService.resetPassword("old-password");
      expect(authService.isSetupRequired()).toBe(false);
      await authService.resetPassword("reset-password-123");
      expect(await login("reset-password-123")).toHaveProperty("token");
    });
  });

  describe("MFA (TOTP)", () => {
    beforeEach(async () => {
      await authService.resetPassword("test-password");
    });

    it("should generate TOTP setup with QR code", async () => {
      const setup = await authService.generateTotpSetup();
      expect(setup.secret).toBeDefined();
      expect(setup.secret.length).toBeGreaterThan(0);
      expect(setup.otpauthUri).toContain("otpauth://totp/");
      expect(setup.qrDataUrl).toContain("data:image/png;base64,");
    });

    it("should reject verify without prior setup call", async () => {
      await expect(authService.verifyAndEnableTotp("123456")).rejects.toThrow(
        "No pending TOTP setup"
      );
    });

    it("should verify and enable TOTP with correct code", async () => {
      const { recoveryCodes } = await enable();
      expect(recoveryCodes.length).toBe(8);
      // Each code should be in xxxx-xxxx format
      for (const code of recoveryCodes) {
        expect(code).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}$/);
      }
    });

    it("should reject invalid TOTP code during verification", async () => {
      await authService.generateTotpSetup();
      await expect(authService.verifyAndEnableTotp("000000")).rejects.toThrow("Invalid TOTP code");
    });

    it("should require TOTP code during login when MFA is enabled", async () => {
      await enable();
      expect(await login("test-password")).toHaveProperty("mfaRequired");
    });

    it("should login successfully with correct TOTP code", async () => {
      const { totp } = await enable();
      expect(await login("test-password", totp.generate())).toHaveProperty("token");
    });

    it("should reject login with wrong TOTP code", async () => {
      await enable();
      await expect(login("test-password", "000000")).rejects.toThrow("Invalid TOTP code");
    });

    it("should login with a recovery code, but only once", async () => {
      const { recoveryCodes } = await enable();
      expect(await login("test-password", recoveryCodes[0])).toHaveProperty("token");
      await expect(login("test-password", recoveryCodes[0])).rejects.toThrow("Invalid TOTP code");
    });

    it("should reset MFA", async () => {
      await enable();
      authService.resetMfa();
      // Should be able to login without TOTP
      expect(await login("test-password")).toHaveProperty("token");
    });
  });

  describe("hashToken", () => {
    it("should produce consistent hashes", () => {
      const token = "abc123";
      expect(hashToken(token)).toBe(hashToken(token));
    });

    it("should produce different hashes for different tokens", () => {
      expect(hashToken("token1")).not.toBe(hashToken("token2"));
    });

    it("should produce 64-character hex string", () => {
      const hash = hashToken("test");
      expect(hash.length).toBe(64);
      expect(hash).toMatch(/^[0-9a-f]+$/);
    });
  });
});
