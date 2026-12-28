import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { checkoutVersion, installCommand, publishedVersion } from "../src/release";

function text(path: string) {
  return readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
}

test("static references distinguish the checkout from the npm install command", () => {
  for (const path of ["public/llms.txt", "public/llms-full.txt"]) {
    const reference = text(path);
    expect(reference).toContain(checkoutVersion);
    expect(reference).toContain(installCommand);
  }

  for (const path of [
    "src/content/docs/getting-started/quick-start.mdx",
    "src/content/docs/getting-started/installation.mdx",
    "src/content/blog/introducing-codepiper.mdx",
  ]) {
    const commands = [...text(path).matchAll(/npm i -g codepiper@(\S+)/g)];
    expect(commands.map((match) => match[1])).toEqual([publishedVersion]);
  }
});

test("source install examples preview retention before starting with deletion disabled", () => {
  for (const path of [
    "src/content/docs/getting-started/installation.mdx",
    "public/llms-full.txt",
  ]) {
    const source = text(path);
    const preview = source.indexOf("bun run cli retention");
    expect(preview).toBeGreaterThan(0);
    expect(source.indexOf("CODEPIPER_RETENTION_HOURS=0 bun run cli daemon --web")).toBeGreaterThan(
      preview
    );
  }
});
