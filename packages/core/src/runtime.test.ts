import { expect, test } from "bun:test";
import { devDependencies, packageManager } from "../../../package.json";
import { assertRuntime, requiredBun } from "./runtime";

test("the CLI and daemon run on the pinned, typed Bun release", async () => {
  const version = (await Bun.file(new URL("../../../.bun-version", import.meta.url)).text()).trim();
  expect(packageManager).toBe(`bun@${version}`);
  expect(devDependencies["@types/bun"]).toBe(version);
  expect(requiredBun).toBe(`>=${version}`);
  expect(assertRuntime).not.toThrow();
  expect(() => assertRuntime(version)).not.toThrow();
  for (const unsupported of ["1.3.5", "1.4.99", "1.5.0-beta.1"]) {
    expect(() => assertRuntime(unsupported)).toThrow("Upgrade Bun");
  }
});
