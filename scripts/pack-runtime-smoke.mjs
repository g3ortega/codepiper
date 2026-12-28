#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = resolve(__dirname, "..");

const { values: args } = parseArgs({
  options: {
    "skip-build": { type: "boolean" },
    "with-parallel": { type: "boolean" },
    "with-dashboard": { type: "boolean" },
    "out-dir": { type: "string" },
  },
});
const skipBuild = args["skip-build"];

function fail(message) {
  throw new Error(message);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT_DIR,
    encoding: "utf8",
    stdio: "pipe",
    ...options,
  });

  if (result.error) {
    fail(`failed to run '${command} ${commandArgs.join(" ")}': ${result.error.message}`);
  }

  if (result.status !== 0) {
    const stdout = result.stdout?.trim();
    const stderr = result.stderr?.trim();
    fail(
      [
        `command failed (${result.status}): ${command} ${commandArgs.join(" ")}`,
        stdout ? `stdout:\n${stdout}` : "",
        stderr ? `stderr:\n${stderr}` : "",
      ]
        .filter(Boolean)
        .join("\n\n")
    );
  }

  return result;
}

function main() {
  const destination = args["out-dir"];
  if (destination !== undefined && (!destination || existsSync(destination))) {
    fail("Choose a new directory for the tested package.");
  }
  console.log(`[pack:smoke] starting${skipBuild ? " (skip build)" : ""}`);

  run("bun", ["--version"]);
  run("npm", ["--version"]);

  if (!skipBuild) {
    console.log("[pack:smoke] building web assets...");
    run("bun", ["run", "build:web"], { stdio: "inherit" });
  }

  console.log("[pack:smoke] running packaging allowlist guard...");
  run("bun", ["run", "pack:check:fast"], { stdio: "inherit" });

  const tempRoot = mkdtempSync(join(tmpdir(), "codepiper-pack-smoke-"));
  const packDir = join(tempRoot, "pack");
  const prefixDir = join(tempRoot, "prefix");
  const cacheDir = join(tempRoot, "npm-cache");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(prefixDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  try {
    console.log("[pack:smoke] creating npm tarball...");
    const packResult = run("npm", [
      "pack",
      "--silent",
      "--ignore-scripts",
      "--cache",
      cacheDir,
      "--pack-destination",
      packDir,
    ]);
    const packageFile = packResult.stdout.trim().split("\n").filter(Boolean).at(-1);
    if (!packageFile || basename(packageFile) !== packageFile || !packageFile.endsWith(".tgz")) {
      fail("npm pack did not return a package filename");
    }
    const packagePath = join(packDir, packageFile);
    if (!existsSync(packagePath)) {
      fail(`npm pack reported package file that does not exist: ${packagePath}`);
    }

    console.log("[pack:smoke] installing tarball in isolated global prefix...");
    const npmInstallEnv = {
      ...process.env,
      npm_config_fetch_retries: "1",
      npm_config_fetch_retry_mintimeout: "2000",
      npm_config_fetch_retry_maxtimeout: "5000",
      npm_config_fetch_timeout: "30000",
    };
    run(
      "npm",
      [
        "install",
        "--global",
        "--prefix",
        prefixDir,
        "--cache",
        cacheDir,
        "--no-audit",
        "--no-fund",
        packagePath,
      ],
      {
        stdio: "inherit",
        env: npmInstallEnv,
        timeout: 240000,
      }
    );

    const npmRootResult = run("npm", ["root", "-g", "--prefix", prefixDir]);
    const nodeModulesRoot = npmRootResult.stdout.trim();
    if (!nodeModulesRoot) {
      fail("npm root -g returned an empty path");
    }

    const installedPackageRoot = join(nodeModulesRoot, "codepiper");
    const installedWebIndex = join(installedPackageRoot, "packages/web/dist/index.html");
    if (!existsSync(installedWebIndex)) {
      fail(`installed package is missing web dist asset: ${installedWebIndex}`);
    }

    const binDir =
      process.platform === "win32" ? join(prefixDir, "Scripts") : join(prefixDir, "bin");
    const cliCommand = process.platform === "win32" ? "codepiper.cmd" : "codepiper";
    const cliPath = join(binDir, cliCommand);
    if (!existsSync(cliPath)) {
      fail(`installed CLI binary not found: ${cliPath}`);
    }

    const pathDelimiter = process.platform === "win32" ? ";" : ":";
    const commandEnv = {
      ...process.env,
      PATH: `${binDir}${pathDelimiter}${process.env.PATH ?? ""}`,
    };

    console.log("[pack:smoke] verifying installed CLI entrypoint...");
    const version = JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8")).version;
    const installedVersion = run(cliCommand, ["--version"], { env: commandEnv, cwd: prefixDir });
    if (installedVersion.stdout.trim() !== version)
      fail("Installed CLI version does not match the package");
    run("bun", ["--no-install", "-e", 'await import("./packages/daemon/src/api/server.ts")'], {
      cwd: installedPackageRoot,
      env: commandEnv,
    });
    run(cliCommand, ["--help"], { env: commandEnv });
    run(cliCommand, ["daemon", "--help"], { env: commandEnv });
    run(cliCommand, ["providers", "--help"], { env: commandEnv });

    run(cliCommand, ["parallel", "--help"], { env: commandEnv, cwd: prefixDir });
    const lookupHelp = run(cliCommand, ["parallel", "list", "--help"], {
      env: commandEnv,
      cwd: prefixDir,
    });
    if (!lookupHelp.stdout.includes("list --launch-id")) fail("Missing parallel recovery help");
    const installedFixture = (script, ...modes) =>
      run(
        "bun",
        ["--no-install", "--no-env-file", join(ROOT_DIR, "scripts/tests", script), ...modes],
        {
          cwd: prefixDir,
          env: { ...commandEnv, CODEPIPER_FIXTURE_PACKAGE: installedPackageRoot },
          timeout: 120000,
          stdio: "inherit",
        }
      );
    if (args["with-parallel"]) {
      console.log("[pack:smoke] checking the installed CLI and daemon in disposable worktrees...");
      installedFixture("terminal-lifecycle-smoke.ts", "--parallel");
    }
    if (args["with-dashboard"]) {
      console.log(
        "[pack:smoke] recovering registered and waiting terminals from the installed daemon..."
      );
      installedFixture("terminal-lifecycle-smoke.ts");
      console.log("[pack:smoke] checking the installed dashboard in Chromium...");
      installedFixture("onboarding-smoke.ts", "--dashboard");
    }

    if (destination) {
      mkdirSync(destination, { mode: 0o700 });
      copyFileSync(packagePath, join(destination, packageFile), constants.COPYFILE_EXCL);
      console.log(`[pack:smoke] saved ${join(destination, packageFile)}`);
    }
    console.log("[pack:smoke] ok: tarball install + CLI runtime smoke passed");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`[pack:smoke] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
