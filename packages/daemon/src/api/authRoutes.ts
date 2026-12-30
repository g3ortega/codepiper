/**
 * Authentication API route handlers.
 */

import {
  buildClearOnboardingCookie,
  buildClearSessionCookie,
  buildOnboardingCookie,
  buildSessionCookie,
  extractAndHashOnboardingToken,
  extractAndHashToken,
  getClientIp,
  shouldUseSecureCookies,
} from "../auth/authMiddleware";
import {
  AuthError,
  type AuthService,
  ONBOARDING_TOKEN_EXPIRY_MS,
  SESSION_EXPIRY_MS,
} from "../auth/authService";
import type { RouteContext } from "./routes";

const SESSION_MAX_AGE_SECONDS = SESSION_EXPIRY_MS / 1000;
const ONBOARDING_MAX_AGE_SECONDS = ONBOARDING_TOKEN_EXPIRY_MS / 1000;

function getStringField(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  return typeof value === "string" ? value : undefined;
}

function jsonWithCookies(
  payload: Record<string, unknown>,
  status: number,
  cookies: string[]
): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
  });
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

/** Answers when sign-in is off, and turns an AuthError into a 400 reply. */
function withAuth(
  handler: (req: Request, auth: AuthService, ctx: RouteContext) => Promise<Response>
) {
  return async (req: Request, ctx: RouteContext): Promise<Response> => {
    if (!ctx.authService) {
      return Response.json({ error: "Auth not configured" }, { status: 500 });
    }
    try {
      return await handler(req, ctx.authService, ctx);
    } catch (error) {
      if (error instanceof AuthError) {
        return Response.json({ error: error.message, code: error.code }, { status: 400 });
      }
      throw error;
    }
  };
}

// ─── Public Routes ──────────────────────────────────────────────────

export async function handleAuthStatus(req: Request, ctx: RouteContext): Promise<Response> {
  const authService = ctx.authService;
  if (!authService) {
    // Auth not configured — report disabled, NOT authenticated
    return Response.json({
      setupRequired: false,
      mfaEnabled: false,
      onboardingPending: false,
      authenticated: false,
      authEnabled: false,
    });
  }

  const setupRequired = authService.isSetupRequired();
  const onboardingPending = authService.isMfaSetupPending();
  let mfaSetupRequired = false;
  if (onboardingPending) {
    const onboardingTokenHash = extractAndHashOnboardingToken(req);
    mfaSetupRequired =
      onboardingTokenHash !== null && authService.validateOnboardingToken(onboardingTokenHash);
  }
  const tokenHash = extractAndHashToken(req);
  const authenticated = tokenHash ? authService.validateSession(tokenHash) : false;

  return Response.json({
    setupRequired,
    mfaEnabled: ctx.db.getAuthConfig()?.totpEnabled ?? false,
    mfaSetupRequired,
    onboardingPending,
    authenticated,
  });
}

export const handleAuthSetup = withAuth(async (req, authService) => {
  if (!authService.isSetupRequired()) {
    return Response.json({ error: "Password is already configured" }, { status: 400 });
  }

  const body = (await req.json()) as Record<string, unknown>;
  const password = getStringField(body, "password");
  if (!password) {
    return Response.json({ error: "Password is required" }, { status: 400 });
  }

  const result = await authService.setupPassword(password);
  const secureCookie = shouldUseSecureCookies(req);

  return jsonWithCookies({ ok: true, mfaSetupRequired: true }, 200, [
    buildOnboardingCookie(result.onboardingToken, ONBOARDING_MAX_AGE_SECONDS, secureCookie),
    buildClearSessionCookie(secureCookie),
  ]);
});

export const handleAuthLogin = withAuth(async (req, authService, ctx) => {
  const { rateLimiter } = ctx;
  const ip = getClientIp(req);
  const secureCookie = shouldUseSecureCookies(req);

  // Rate limit check
  if (rateLimiter) {
    const check = rateLimiter.check(ip);
    if (!check.allowed) {
      const retryAfter = Math.ceil((check.retryAfterMs || 0) / 1000);
      return new Response(JSON.stringify({ error: "Too many login attempts", retryAfter }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
        },
      });
    }
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const password = getStringField(body, "password");
    const totpCode = getStringField(body, "totpCode");
    if (!password) {
      return Response.json({ error: "Password is required" }, { status: 400 });
    }

    const ua = req.headers.get("User-Agent");
    const result = await authService.login(password, totpCode, ip, ua);

    if ("mfaSetupRequired" in result) {
      rateLimiter?.recordSuccess(ip);
      return jsonWithCookies({ mfaSetupRequired: true }, 401, [
        buildOnboardingCookie(result.onboardingToken, ONBOARDING_MAX_AGE_SECONDS, secureCookie),
        buildClearSessionCookie(secureCookie),
      ]);
    }

    if ("mfaRequired" in result) {
      return Response.json({ mfaRequired: true }, { status: 401 });
    }

    // Success — reset rate limiter
    rateLimiter?.recordSuccess(ip);

    return jsonWithCookies({ ok: true, token: result.token }, 200, [
      buildSessionCookie(result.token, SESSION_MAX_AGE_SECONDS, secureCookie),
    ]);
  } catch (error) {
    if (error instanceof AuthError) {
      rateLimiter?.recordFailure(ip);
      // Return generic message — don't reveal whether password or TOTP failed
      if (error.code === "INVALID_CREDENTIALS" || error.code === "INVALID_TOTP") {
        return Response.json(
          { error: "Invalid credentials", code: "INVALID_CREDENTIALS" },
          { status: 401 }
        );
      }
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    throw error;
  }
});

// ─── Authenticated Routes ───────────────────────────────────────────

export const handleAuthLogout = withAuth(async (req, authService) => {
  const tokenHash = extractAndHashToken(req);
  if (tokenHash) {
    authService.revokeSession(tokenHash);
  }
  const secureCookie = shouldUseSecureCookies(req);

  return jsonWithCookies({ ok: true }, 200, [
    buildClearSessionCookie(secureCookie),
    buildClearOnboardingCookie(secureCookie),
  ]);
});

export const handleAuthChangePassword = withAuth(async (req, authService) => {
  const body = (await req.json()) as Record<string, unknown>;
  const currentPassword = getStringField(body, "currentPassword");
  const newPassword = getStringField(body, "newPassword");
  if (!(currentPassword && newPassword)) {
    return Response.json(
      { error: "Both currentPassword and newPassword are required" },
      { status: 400 }
    );
  }

  await authService.changePassword(currentPassword, newPassword);
  const secureCookie = shouldUseSecureCookies(req);

  return jsonWithCookies({ ok: true }, 200, [
    buildClearSessionCookie(secureCookie),
    buildClearOnboardingCookie(secureCookie),
  ]);
});

// ─── MFA Routes ─────────────────────────────────────────────────────

export const handleMfaSetup = withAuth(async (_req, authService) => {
  try {
    const result = await authService.generateTotpSetup();
    return Response.json(result);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return Response.json({ error: "Failed to generate MFA setup data" }, { status: 500 });
  }
});

export const handleMfaVerify = withAuth(async (req, authService) => {
  const body = (await req.json()) as Record<string, unknown>;
  const totpCode = getStringField(body, "totpCode");
  if (!totpCode) {
    return Response.json({ error: "TOTP code is required" }, { status: 400 });
  }

  const onboardingTokenHash = extractAndHashOnboardingToken(req);
  const isOnboardingRequest =
    onboardingTokenHash !== null && authService.validateOnboardingToken(onboardingTokenHash);

  if (isOnboardingRequest) {
    const ip = getClientIp(req);
    const ua = req.headers.get("User-Agent");
    const result = await authService.completeOnboardingMfa(totpCode, ip, ua);
    const secureCookie = shouldUseSecureCookies(req);
    return jsonWithCookies({ recoveryCodes: result.recoveryCodes, token: result.token }, 200, [
      buildSessionCookie(result.token, SESSION_MAX_AGE_SECONDS, secureCookie),
      buildClearOnboardingCookie(secureCookie),
    ]);
  }

  const result = await authService.verifyAndEnableTotp(totpCode);
  return Response.json(result);
});

// ─── Session Management Routes ──────────────────────────────────────

export const handleAuthSessions = withAuth(async (_req, authService) => {
  const sessions = authService.listSessions();
  // Redact token hashes — only show metadata
  const redacted = sessions.map((s) => ({
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    lastUsedAt: s.lastUsedAt,
    ipAddress: s.ipAddress,
    userAgent: s.userAgent,
  }));

  return Response.json({ sessions: redacted });
});

export const handleAuthRevokeAll = withAuth(async (req, authService) => {
  const currentTokenHash = extractAndHashToken(req);
  authService.revokeAllSessions(currentTokenHash ?? undefined);

  return Response.json({ ok: true });
});

// ─── CLI-Only Routes (Unix socket access only) ──────────────────────

export const handleCliResetPassword = withAuth(async (req, authService, ctx) => {
  const body = (await req.json()) as Record<string, unknown>;
  const shouldGenerate = body.generate === true;

  let password: string;
  if (shouldGenerate) {
    password = authService.generateSecurePassword();
  } else {
    const provided = getStringField(body, "password");
    if (!provided) {
      return Response.json({ error: "Password is required" }, { status: 400 });
    }
    password = provided;
  }

  await authService.resetPassword(password);

  // Re-enter MFA onboarding when MFA is not currently enabled
  const config = ctx.db.getAuthConfig();
  if (config && !config.totpEnabled) {
    ctx.db.updateAuthOnboardingState(true, null, null);
  }

  if (shouldGenerate) {
    return Response.json({ ok: true, generated: true, password });
  }
  return Response.json({ ok: true });
});

export const handleCliResetMfa = withAuth(async (_req, authService) => {
  authService.resetMfa();
  return Response.json({ ok: true });
});
