import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";

type Step = {
  env?: Record<string, string>;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
};
type Workflow = {
  jobs: Record<string, { if?: string; needs?: string; steps: Step[] }>;
};

const workflow = load(
  readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")
) as Workflow;
const publish = workflow.jobs["publish-npm"];
const verifyIndex = publish.steps.findIndex((step) => step.env?.PACKAGE_SHA256);
const verification = publish.steps[verifyIndex];
const filename = "codepiper-0.3.0-dev.0.tgz";
const bytes = "local package fixture";
const checksum = createHash("sha256").update(bytes).digest("hex");

function verify(file: string, content: string, digest = checksum) {
  if (!verification?.run) throw new Error("Missing package verification");
  const cwd = mkdtempSync(join(tmpdir(), "codepiper-release-"));
  try {
    writeFileSync(join(cwd, filename), content);
    return Bun.spawnSync(["/bin/bash", "-ec", verification.run], {
      cwd,
      env: { HOME: cwd, PATH: "/usr/bin:/bin", PACKAGE_FILE: file, PACKAGE_SHA256: digest },
    }).exitCode;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("npm release", () => {
  it("requires explicit dispatch and verifies the package job output before publishing", () => {
    expect(publish.if).toBe(
      "github.event_name == 'workflow_dispatch' && inputs.publish_to_npm == true"
    );
    expect(publish.needs).toBe("package");
    const download = publish.steps.findIndex(
      (step) =>
        step.uses?.startsWith("actions/download-artifact@") && step.with?.name === "npm-package"
    );
    const upload = publish.steps.findIndex((step) => step.run?.includes("npm publish "));
    expect(download).toBeGreaterThanOrEqual(0);
    expect(verifyIndex).toBeGreaterThan(download);
    expect(upload).toBeGreaterThan(verifyIndex);
    expect(verification?.env?.PACKAGE_SHA256).toBe("${{ needs.package.outputs.package_sha256 }}");
    expect(verification?.env?.PACKAGE_FILE).toBe("${{ needs.package.outputs.package_file }}");
    expect(publish.steps[upload]?.env?.PACKAGE_FILE).toBe(verification?.env?.PACKAGE_FILE);
    expect(publish.steps[upload]?.run).toContain(
      'npm publish "./$PACKAGE_FILE" --ignore-scripts --provenance'
    );
  });

  it("accepts the retained artifact and refuses a changed or missing archive", () => {
    expect(verify(filename, bytes)).toBe(0);
    expect(verify(filename, `${bytes}!`)).not.toBe(0);
    expect(verify("codepiper-1.0.0.tgz", bytes)).not.toBe(0);
  });

  it("rejects an empty checksum, an invalid filename and a directory path", () => {
    expect(verify(filename, bytes, "")).not.toBe(0);
    expect(verify("other.tgz", bytes)).not.toBe(0);
    expect(verify(`./${filename}`, bytes)).not.toBe(0);
  });
});
