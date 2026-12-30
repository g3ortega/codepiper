#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import process from "node:process";
import { ROOT_DIR } from "../utils/run.mjs";

const AUDIT_LEVEL = process.env.SECURITY_AUDIT_LEVEL ?? "high";
// Advisories that do not reach CodePiper. Remove one when its package has a fixed version.
const IGNORED = [
  // DOMPurify before 3.5.0, only with SAFE_FOR_TEMPLATES. Monaco ships its own copy and never sets it.
  "GHSA-hrxw-jjj6-2g2j",
];

const NETWORK_ERROR_PATTERNS = [
  /connectionrefused/iu,
  /enotfound/iu,
  /eai_again/iu,
  /timed? ?out/iu,
  /network/iu,
  /audit request failed/iu,
];

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT_DIR,
    encoding: "utf8",
    stdio: "pipe",
  });

  const stdout = result.stdout?.trim() ?? "";
  const stderr = result.stderr?.trim() ?? "";
  const combined = [stdout, stderr].filter(Boolean).join("\n");
  return {
    ...result,
    stdout,
    stderr,
    combined,
  };
}

function fail(message, details) {
  const suffix = details ? `\n\n${details}\n` : "\n";
  console.error(`[security:deps] ERROR: ${message}${suffix}`);
  process.exit(1);
}

function printResult(command, args, result) {
  const cmd = `${command} ${args.join(" ")}`;
  const chunks = [result.stdout, result.stderr].filter(Boolean);
  const details = chunks.length > 0 ? chunks.join("\n") : "(no output)";
  console.log(`[security:deps] ${cmd}\n${details}\n`);
}

function isLikelyNetworkFailure(output) {
  return NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(output));
}

function runAudit() {
  const command = "bun";
  const args = ["audit", `--audit-level=${AUDIT_LEVEL}`, ...IGNORED.map((id) => `--ignore=${id}`)];
  const result = run(command, args);

  if (result.error) {
    fail(`failed to execute '${command}': ${result.error.message}`);
  }

  printResult(command, args, result);
  if (result.status === 0) return;

  if (!process.env.CI && isLikelyNetworkFailure(result.combined)) {
    console.warn(
      "[security:deps] WARN: audit could not reach vulnerability service in local environment; skipping failure"
    );
    return;
  }

  fail(
    "dependency vulnerability scan failed",
    "If this is an offline local run, retry with network access. CI always enforces this check."
  );
}

function main() {
  console.log(`[security:deps] running 'bun audit --audit-level=${AUDIT_LEVEL}'`);
  runAudit();
}

main();
