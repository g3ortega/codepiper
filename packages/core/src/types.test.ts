import { expect, it } from "bun:test";
import { SUPPORTED_PROVIDERS } from "./types";

it("lists the supported providers", () => {
  expect(SUPPORTED_PROVIDERS).toEqual(["claude-code", "codex", "opencode"]);
});
