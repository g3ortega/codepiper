#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { basename, delimiter, dirname, join, resolve } from "node:path";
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

function checkPublishInput({ packagePath, version, cacheDir }, cwd) {
  const result = run(
    "npm",
    [
      "publish",
      packagePath,
      "--dry-run",
      "--ignore-scripts",
      "--offline",
      "--provenance",
      "--registry=http://127.0.0.1:9/",
      "--access=public",
      "--tag=local-check",
      "--cache",
      cacheDir,
      "--json",
    ],
    { cwd, timeout: 30_000 }
  );
  const report = JSON.parse(result.stdout);
  const entry = report.codepiper ?? report;
  const integrity = `sha512-${createHash("sha512").update(readFileSync(packagePath)).digest("base64")}`;
  if (entry.name !== "codepiper" || entry.version !== version || entry.integrity !== integrity) {
    fail("npm dry run did not select the tested tarball");
  }
  console.log(
    `[pack:smoke] offline npm dry run matched codepiper@${version} and the archive integrity`
  );
}

function verifyInstall(
  { packagePath, cacheDir, version },
  prefixDir,
  { ignoreScripts = false } = {}
) {
  const mode = ignoreScripts ? "scripts disabled" : "default settings";
  console.log(`[pack:smoke] installing with ${mode}...`);
  mkdirSync(prefixDir, { recursive: true });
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
      ...(ignoreScripts ? ["--ignore-scripts"] : []),
      packagePath,
    ],
    {
      cwd: prefixDir,
      stdio: "inherit",
      env: {
        ...process.env,
        npm_config_fetch_retries: "1",
        npm_config_fetch_retry_mintimeout: "2000",
        npm_config_fetch_retry_maxtimeout: "5000",
        npm_config_fetch_timeout: "30000",
      },
      timeout: 240_000,
    }
  );

  const nodeModules = run("npm", ["root", "-g", "--prefix", prefixDir], {
    cwd: prefixDir,
  }).stdout.trim();
  if (!nodeModules) fail("npm root -g returned an empty path");
  const installedPackageRoot = join(nodeModules, "codepiper");
  for (let dir = installedPackageRoot; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", "@codepiper", "core"))) {
      fail(
        "Installation can resolve a separate CodePiper workspace. Use a clean temporary directory outside the checkout."
      );
    }
  }
  if (!existsSync(join(installedPackageRoot, "packages/web/dist/index.html"))) {
    fail("installed package is missing web dist asset");
  }

  const binDir = process.platform === "win32" ? prefixDir : join(prefixDir, "bin");
  const cli = join(binDir, process.platform === "win32" ? "codepiper.cmd" : "codepiper");
  if (!existsSync(cli)) fail(`installed CLI binary not found: ${cli}`);
  const commandEnv = { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}` };
  const installed = { env: commandEnv, cwd: prefixDir, timeout: 30_000 };
  if (run(cli, ["--version"], installed).stdout.trim() !== version) {
    fail("Installed CLI version does not match the package");
  }
  run(
    "bun",
    ["--no-install", "--no-env-file", "-e", 'await import("./packages/daemon/src/api/server.ts")'],
    {
      ...installed,
      cwd: installedPackageRoot,
    }
  );
  for (const command of [[], ["daemon"], ["providers"], ["parallel"], ["retention"]]) {
    run(cli, [...command, "--help"], installed);
  }
  const previewPath = join(prefixDir, "missing.db");
  const preview = run(cli, ["retention", "--json"], {
    ...installed,
    env: { ...commandEnv, CODEPIPER_DB_PATH: previewPath },
  });
  if (JSON.parse(preview.stdout).database !== "missing" || existsSync(previewPath)) {
    fail("Installed retention preview must leave a missing database alone");
  }
  const help = run(cli, ["parallel", "list", "--help"], installed);
  if (!help.stdout.includes("list --launch-id")) fail("Missing parallel recovery help");
  console.log(`[pack:smoke] verified installed CLI and daemon with ${mode}`);
  return { commandEnv, installedPackageRoot };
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
  const prefixDir = join(tempRoot, "scripts-disabled");
  const cacheDir = join(tempRoot, "npm-cache");
  mkdirSync(packDir, { recursive: true });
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

    const manifest = JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8"));
    const spec = { packagePath, cacheDir, version: manifest.version };
    checkPublishInput(spec, packDir);
    verifyInstall(spec, join(tempRoot, "default"));
    const { commandEnv, installedPackageRoot } = verifyInstall(spec, prefixDir, {
      ignoreScripts: true,
    });

    const installedFixture = (script, ...modes) =>
      run(
        "bun",
        ["--no-install", "--no-env-file", join(ROOT_DIR, "scripts/tests", script), ...modes],
        {
          cwd: prefixDir,
          env: { ...commandEnv, CODEPIPER_FIXTURE_PACKAGE: installedPackageRoot },
          // The dashboard drives the full Git and terminal flows in Chromium before teardown.
          timeout: modes.includes("--dashboard") ? 300_000 : 120_000,
          stdio: "inherit",
        }
      );
    if (args["with-parallel"]) {
      console.log("[pack:smoke] comparing startup previews with the installed daemon...");
      installedFixture("terminal-lifecycle-smoke.ts", "--retention");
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
