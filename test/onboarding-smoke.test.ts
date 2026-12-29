import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.each(["SIGTERM", "SIGINT"] as const)(
  "%s during onboarding stops the fixture daemon and removes its home",
  async (signal) => {
    const repo = mkdtempSync(join(tmpdir(), "cp-interrupt-"));
    const daemon = join(repo, "packages/daemon/src");
    mkdirSync(daemon, { recursive: true });
    // Stay in the health check without starting a browser or using an account.
    writeFileSync(
      join(daemon, "main.ts"),
      `import { writeFileSync } from "node:fs";
       process.on("SIGTERM", () => {
         writeFileSync("stopped", "yes");
         process.exit(0);
       });
       writeFileSync("ready", process.env.HOME);
       setTimeout(() => process.exit(1), 10000);`
    );
    const ready = join(repo, "ready");
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        join(import.meta.dir, "../scripts/tests/onboarding-smoke.ts"),
      ],
      {
        cwd: repo,
        env: { PATH: process.env.PATH, HOME: repo, TMPDIR: repo, CODEPIPER_FIXTURE_PACKAGE: repo },
        stderr: "pipe",
      }
    );
    try {
      const deadline = performance.now() + 8000;
      while (!existsSync(ready) && child.exitCode === null && performance.now() < deadline) {
        await Bun.sleep(20);
      }
      const home = readFileSync(ready, "utf8");
      expect(existsSync(home)).toBe(true);
      child.kill(signal);
      expect(await child.exited).toBe(1);
      expect(await new Response(child.stderr).text()).toContain("Onboarding smoke interrupted");
      expect(existsSync(join(repo, "stopped"))).toBe(true);
      expect(existsSync(home)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await child.exited;
      rmSync(repo, { recursive: true, force: true });
    }
  },
  20_000
);
