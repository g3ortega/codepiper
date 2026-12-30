import { afterEach, describe, expect, it } from "bun:test";
import {
  addSecurityHeaders,
  buildClearOnboardingCookie,
  buildClearSessionCookie,
  buildOnboardingCookie,
  buildSessionCookie,
  extractOnboardingToken,
  extractToken,
  getClientIp,
  isBodyTooLarge,
  isPublicRoute,
  shouldUseSecureCookies,
} from "./authMiddleware";

const variables = [
  "NODE_ENV",
  "CODEPIPER_FORCE_SECURE_COOKIES",
  "CODEPIPER_TRUST_PROXY_HEADERS",
] as const;

const request = (headers: Record<string, string> = {}, url = "http://localhost/api/test") =>
  new Request(url, { headers });

describe("authMiddleware", () => {
  const original = variables.map((name) => [name, process.env[name]] as const);

  afterEach(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe("isPublicRoute", () => {
    it.each([
      ["GET", "/health", true],
      ["GET", "/version", true],
      ["GET", "/auth/status", true],
      ["POST", "/auth/setup", true],
      ["POST", "/auth/login", true],
      ["POST", "/hooks/claude", true],
      ["GET", "/sessions", false],
      ["POST", "/auth/logout", false],
      ["GET", "/auth/sessions", false],
      // The wrong method on a public route.
      ["POST", "/health", false],
      ["GET", "/auth/login", false],
    ])("%s %s without signing in: %p", (method, path, expected) => {
      expect(isPublicRoute(method, path)).toBe(expected);
    });
  });

  describe("extractToken", () => {
    const bearer = `Bearer ${"a".repeat(64)}`;
    const cookie = `codepiper_session=${"b".repeat(64)}`;

    it.each([
      ["takes a Bearer header", { Authorization: bearer }, "a".repeat(64)],
      ["takes the session cookie", { Cookie: cookie }, "b".repeat(64)],
      [
        "prefers the Bearer header over the cookie",
        { Authorization: bearer, Cookie: cookie },
        "a".repeat(64),
      ],
      ["returns null without a token", {}, null],
      ["rejects a token that is not hex", { Authorization: "Bearer not-hex-token!" }, null],
    ])("%s", (_title, headers, expected) => {
      expect(extractToken(request(headers))).toBe(expected);
    });
  });

  describe("extractOnboardingToken", () => {
    it.each([
      [
        "takes the onboarding cookie",
        { Cookie: `codepiper_onboarding=${"c".repeat(64)}` },
        "c".repeat(64),
      ],
      ["returns null without the cookie", {}, null],
    ])("%s", (_title, headers, expected) => {
      expect(extractOnboardingToken(request(headers))).toBe(expected);
    });
  });

  describe("buildSessionCookie", () => {
    it("should build httpOnly SameSite=Strict cookie", () => {
      const cookie = buildSessionCookie("abc123", 3600);
      expect(cookie).toContain("codepiper_session=abc123");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Max-Age=3600");
    });

    it("supports secure session cookies", () => {
      expect(buildSessionCookie("abc123", 3600, true)).toContain("Secure");
    });
  });

  describe("buildOnboardingCookie", () => {
    it("should build onboarding cookie with strict flags", () => {
      const cookie = buildOnboardingCookie("abc123", 3600);
      expect(cookie).toContain("codepiper_onboarding=abc123");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Max-Age=3600");
    });

    it("supports secure onboarding cookies", () => {
      expect(buildOnboardingCookie("abc123", 3600, true)).toContain("Secure");
    });
  });

  describe("clear cookie builders", () => {
    it("includes secure when clearing secure cookies", () => {
      expect(buildClearSessionCookie(true)).toContain("Secure");
      expect(buildClearOnboardingCookie(true)).toContain("Secure");
    });
  });

  describe("shouldUseSecureCookies", () => {
    const http = "http://localhost:3000/api/auth/login";
    const forwarded = { "X-Forwarded-Proto": "https" };

    it("returns true for https requests", () => {
      expect(shouldUseSecureCookies(request({}, "https://example.com/api/auth/login"))).toBe(true);
    });

    it("returns false for http requests by default", () => {
      expect(shouldUseSecureCookies(request({}, http))).toBe(false);
    });

    it("allows forcing secure cookies via env override", () => {
      process.env.CODEPIPER_FORCE_SECURE_COOKIES = "1";
      expect(shouldUseSecureCookies(request({}, http))).toBe(true);
    });

    it("trusts forwarded proto=https when proxy header trust is enabled", () => {
      process.env.CODEPIPER_TRUST_PROXY_HEADERS = "1";
      expect(shouldUseSecureCookies(request(forwarded, http))).toBe(true);
    });

    it("does not trust forwarded proto when proxy header trust is disabled", () => {
      process.env.CODEPIPER_TRUST_PROXY_HEADERS = "0";
      expect(shouldUseSecureCookies(request(forwarded, http))).toBe(false);
    });
  });

  describe("addSecurityHeaders", () => {
    it("should add all security headers", () => {
      const response = addSecurityHeaders(new Response("ok"));
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
      expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(response.headers.get("Content-Security-Policy")).toBeDefined();
    });

    it("uses strict script-src in production", () => {
      process.env.NODE_ENV = "production";
      const response = addSecurityHeaders(new Response("ok"));
      const csp = response.headers.get("Content-Security-Policy") || "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
      expect(csp).not.toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
    });

    it("keeps relaxed script-src in development", () => {
      process.env.NODE_ENV = "development";
      const response = addSecurityHeaders(new Response("ok"));
      const csp = response.headers.get("Content-Security-Policy") || "";
      expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
    });
  });

  describe("isBodyTooLarge", () => {
    const post = (bytes: number) =>
      new Request("http://localhost/api/test", {
        method: "POST",
        headers: { "Content-Length": String(bytes) },
      });

    it("should reject bodies over 1MB", () => {
      expect(isBodyTooLarge(post(2 * 1024 * 1024))).toBe(true);
    });

    it("should allow bodies under 1MB", () => {
      expect(isBodyTooLarge(post(1024))).toBe(false);
    });

    it("should allow requests without content-length", () => {
      expect(isBodyTooLarge(request())).toBe(false);
    });
  });

  describe("getClientIp", () => {
    const server = { requestIP: () => ({ address: "192.168.1.50" }) };

    it("should NOT trust X-Forwarded-For by default (security fix)", () => {
      // Without a server providing requestIP, should fall back to 127.0.0.1
      expect(getClientIp(request({ "X-Forwarded-For": "10.0.0.1, 10.0.0.2" }))).toBe("127.0.0.1");
    });

    it("trusts only the address that the proxy added, when explicitly enabled", () => {
      process.env.CODEPIPER_TRUST_PROXY_HEADERS = "1";
      expect(getClientIp(request({ "X-Forwarded-For": "10.0.0.2" }))).toBe("10.0.0.2");
      // The first address and X-Real-IP can come from the client, to escape the sign-in lock.
      expect(getClientIp(request({ "X-Forwarded-For": "10.0.0.1, 10.0.0.2" }))).toBe("10.0.0.2");
      expect(getClientIp(request({ "X-Real-IP": "10.0.0.1" }))).toBe("127.0.0.1");
    });

    it("should use server requestIP when available", () => {
      expect(getClientIp(request(), server)).toBe("192.168.1.50");
    });

    it("falls back to requestIP when trusted proxy headers are enabled but invalid", () => {
      process.env.CODEPIPER_TRUST_PROXY_HEADERS = "1";
      expect(getClientIp(request({ "X-Forwarded-For": "not-an-ip" }), server)).toBe("192.168.1.50");
    });

    it("should fallback to 127.0.0.1", () => {
      expect(getClientIp(request())).toBe("127.0.0.1");
    });
  });
});
