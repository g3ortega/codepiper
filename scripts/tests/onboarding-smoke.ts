import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as OTPAuth from "otpauth";
import { installCheckoutFailures } from "./fixture-git";
import { installFixtureTmux, stopFixtureTmux } from "./fixture-tmux";

const interrupted = new AbortController();
const { signal } = interrupted;
const cancel = () => interrupted.abort(new Error("Onboarding smoke interrupted"));

function fail(message: string): never {
  throw new Error(message);
}

async function getFreePort() {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return port;
}

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();
  const url = `${baseUrl}/api/health`;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, { signal });
      if (response.ok) {
        return;
      }
    } catch {
      signal.throwIfAborted();
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  fail(`Timed out waiting for daemon health endpoint: ${url}`);
}

function readCookieToken(setCookie: string | null, name: string): string | null {
  return setCookie?.match(new RegExp(`${name}=([a-f0-9]{64})`))?.[1] ?? null;
}

const dashboard = process.argv.includes("--dashboard");

function installBrowserFixtures(home: string) {
  const bin = installFixtureTmux(home);
  symlinkSync(process.execPath, path.join(bin, "bun"));
  writeFileSync(
    path.join(bin, "opencode"),
    `#!/bin/sh
[ "$#" = 1 ] && [ "$1" = --standalone ] || exit 1
printf 'Standalone fixture ready\\n'
while IFS= read -r line; do printf 'Receipt: %s\\n' "$line"; done
`,
    { mode: 0o700 }
  );
  writeFileSync(
    path.join(bin, "codex"),
    `#!/bin/sh
case "$#:$1:$2" in
  0::) printf 'Codex fixture ready\\n' ;;
  2:fork:11111111-1111-4111-8111-111111111111) printf 'Fork fixture ready\\n' ;;
  2:resume:22222222-2222-4222-8222-222222222222) printf 'Child fixture resumed\\n' ;;
  *) exit 1 ;;
esac
while IFS= read -r line; do printf 'Receipt: %s\\n' "$line"; done
`,
    { mode: 0o700 }
  );
  installCheckoutFailures(path.join(bin, "git-on-failure"));
  return `${bin}:/usr/bin:/bin`;
}

async function checkProductionAssets(dist: string, baseUrl: string) {
  const shell = await (await fetch(baseUrl, { signal })).text();
  const match = shell.match(/src="(\/assets\/index-[\w-]+\.js)"/);
  if (!match?.[1]) throw new Error("Dashboard entrypoint missing");
  const file = Bun.file(path.join(dist, match[1]));
  const response = await fetch(baseUrl + match[1], {
    signal,
    headers: { "Accept-Encoding": "gzip" },
    decompress: false,
  });
  if (
    response.status !== 200 ||
    response.headers.get("Content-Encoding") !== "gzip" ||
    !response.headers.get("Cache-Control")?.includes("immutable")
  ) {
    throw new Error(
      `Unexpected dashboard asset response (HTTP ${response.status}, encoding ${response.headers.get("Content-Encoding") ?? "identity"}, cache ${response.headers.get("Cache-Control") ?? "none"})`
    );
  }
  const received = await response.bytes();
  if (
    received.length >= file.size ||
    !Buffer.from(Bun.gunzipSync(received)).equals(await file.bytes())
  )
    throw new Error("Compressed entrypoint did not match the production bundle");
  console.log(
    `[dashboard-smoke] Verified compressed entrypoint (${received.length} bytes for ${file.size} source bytes)`
  );
}

async function checkDashboard(root: string, home: string, baseUrl: string, password: string) {
  const child = Bun.spawn(["node", "packages/web/e2e/dashboard-smoke.mjs"], {
    cwd: root,
    signal,
    env: {
      HOME: process.env.HOME,
      TMPDIR: home,
      CODEPIPER_SMOKE_SCREENSHOTS: process.env.CODEPIPER_SMOKE_SCREENSHOTS,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      PATH: process.env.PATH,
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    },
    stdin: "pipe",
    stdout: "inherit",
    stderr: "inherit",
  });
  child.stdin.write(
    JSON.stringify({
      baseUrl,
      home,
      password,
      slowCheckout: process.argv.includes("--slow-checkout"),
    })
  );
  child.stdin.end();
  if ((await child.exited) !== 0) fail("Dashboard smoke failed");
}

async function run(): Promise<void> {
  const checkout = path.resolve(import.meta.dir, "../..");
  const rootDir = process.env.CODEPIPER_FIXTURE_PACKAGE ?? checkout;
  const dist = path.join(rootDir, "packages/web/dist");
  if (dashboard && !existsSync(path.join(dist, "index.html"))) fail("Run bun run build:web first.");
  if (dashboard && !(Bun.which("tmux") && Bun.which("node"))) fail("Install tmux and Node first.");
  const tempDir = mkdtempSync(
    path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "cp-web-")
  );
  const webDir = dashboard ? dist : path.join(tempDir, "web");
  if (!dashboard) mkdirSync(webDir);
  const localPath = dashboard ? installBrowserFixtures(tempDir) : process.env.PATH;
  const socketPath = path.join(tempDir, "daemon.sock");
  const dbPath = path.join(tempDir, "codepiper.db");
  const httpPort = await getFreePort();
  const wsPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${httpPort}`;

  const daemon = Bun.spawn(
    [
      "bun",
      "run",
      "packages/daemon/src/main.ts",
      "--web",
      "--web-dir",
      webDir,
      "--port",
      String(httpPort),
      "--socket",
      socketPath,
    ],
    {
      cwd: rootDir,
      env: {
        PATH: localPath,
        HOME: tempDir,
        SHELL: "/bin/sh",
        TERM: "xterm-256color",
        TMPDIR: tempDir,
        TMUX_TMPDIR: tempDir,
        DO_NOT_TRACK: "1",
        CODEPIPER_DB_PATH: dbPath,
        CODEPIPER_HTTP_PORT: String(httpPort),
        CODEPIPER_WS_PORT: String(wsPort),
      },
      stdout: "ignore",
      stderr: "ignore",
    }
  );

  const cleanup = async () => {
    try {
      if (daemon.exitCode === null && daemon.signalCode === null) {
        daemon.kill("SIGTERM");
        const deadline = setTimeout(() => daemon.kill("SIGKILL"), 8000);
        try {
          await daemon.exited;
          if (daemon.signalCode === "SIGKILL") fail("Dashboard daemon did not stop cleanly");
        } finally {
          clearTimeout(deadline);
        }
      }
    } finally {
      if (dashboard) await stopFixtureTmux(tempDir);
      rmSync(tempDir, { recursive: true, force: true });
    }
  };

  try {
    await waitForHealth(baseUrl, 15_000);
    if (dashboard) await checkProductionAssets(dist, baseUrl);

    const resetPasswordProc = Bun.spawn(
      [
        "bun",
        "run",
        "packages/cli/src/main.ts",
        "auth",
        "--socket",
        socketPath,
        "reset-password",
        "--generate",
      ],
      {
        cwd: rootDir,
        signal,
        env: { PATH: process.env.PATH, HOME: tempDir, TMPDIR: tempDir, DO_NOT_TRACK: "1" },
        stdout: "pipe",
        stderr: "ignore",
      }
    );

    const [resetExitCode, resetStdout] = await Promise.all([
      resetPasswordProc.exited,
      new Response(resetPasswordProc.stdout).text(),
    ]);

    assert(resetExitCode === 0, `Password generation command failed (exit ${resetExitCode})`);

    const password = Bun.stripANSI(resetStdout).match(/New password:\s*(\S+)/)?.[1];
    assert(password, "Could not parse generated password from CLI output");

    if (dashboard) {
      await checkDashboard(checkout, tempDir, baseUrl, password);
      return;
    }

    const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const loginBody = (await loginResponse.json()) as Record<string, unknown>;

    assert(
      loginResponse.status === 401 && loginBody.mfaSetupRequired === true,
      `Expected login to require onboarding MFA (401 + mfaSetupRequired). Got status ${loginResponse.status}`
    );

    const onboardingToken = readCookieToken(
      loginResponse.headers.get("set-cookie"),
      "codepiper_onboarding"
    );
    assert(onboardingToken, "Missing codepiper_onboarding cookie in login response");

    const mfaSetupStartedAt = Date.now();
    const mfaSetupResponse = await fetch(`${baseUrl}/api/auth/mfa/setup`, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `codepiper_onboarding=${onboardingToken}`,
      },
    });
    const mfaSetupDurationMs = Date.now() - mfaSetupStartedAt;

    assert(mfaSetupResponse.ok, `MFA setup failed with status ${mfaSetupResponse.status}`);

    const mfaSetupBody = (await mfaSetupResponse.json()) as {
      secret?: string;
      qrDataUrl?: string | null;
    };

    assert(mfaSetupBody.secret, "MFA setup response missing secret");
    assert(
      mfaSetupDurationMs <= 12_000,
      `MFA setup took too long (${mfaSetupDurationMs}ms), expected <= 12000ms`
    );

    const totpCode = new OTPAuth.TOTP({ secret: mfaSetupBody.secret }).generate();

    const mfaVerifyResponse = await fetch(`${baseUrl}/api/auth/mfa/verify`, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `codepiper_onboarding=${onboardingToken}`,
      },
      body: JSON.stringify({ totpCode }),
    });

    assert(mfaVerifyResponse.ok, `MFA verify failed with status ${mfaVerifyResponse.status}`);

    const mfaVerifyBody = (await mfaVerifyResponse.json()) as { recoveryCodes?: string[] };
    assert(
      Array.isArray(mfaVerifyBody.recoveryCodes) && mfaVerifyBody.recoveryCodes.length === 8,
      "Unexpected recovery code count after MFA verification"
    );

    const sessionToken = readCookieToken(
      mfaVerifyResponse.headers.get("set-cookie"),
      "codepiper_session"
    );
    assert(sessionToken, "Missing codepiper_session cookie after onboarding MFA verify");

    const statusResponse = await fetch(`${baseUrl}/api/auth/status`, {
      signal,
      headers: {
        Cookie: `codepiper_session=${sessionToken}`,
      },
    });

    assert(statusResponse.ok, `Auth status check failed with status ${statusResponse.status}`);

    const statusBody = (await statusResponse.json()) as {
      authenticated?: boolean;
      mfaEnabled?: boolean;
      setupRequired?: boolean;
      onboardingPending?: boolean;
    };

    assert(
      statusBody.authenticated && statusBody.mfaEnabled && !statusBody.setupRequired,
      `Unexpected final auth status payload: ${JSON.stringify(statusBody)}`
    );
    assert(
      !statusBody.onboardingPending,
      `Onboarding should be complete but onboardingPending=true: ${JSON.stringify(statusBody)}`
    );

    console.log("[onboarding-smoke] pass");
    console.log(
      `[onboarding-smoke] mfa setup returned in ${mfaSetupDurationMs}ms; qrDataUrl=${mfaSetupBody.qrDataUrl ? "present" : "null"}`
    );
  } finally {
    await cleanup();
  }
}

process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
try {
  await run();
  signal.throwIfAborted();
} catch (error) {
  console.error("[onboarding-smoke] failed", signal.reason ?? error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
