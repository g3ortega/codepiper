import { expect, test } from "bun:test";
import { envSetChanges } from "./envSetChanges";

test("keeps saved values that were not typed again", () => {
  const rows = [
    { key: "KEPT", value: "" },
    { key: "CHANGED", value: "new" },
    { key: "ADDED ", value: "first" },
    { key: "", value: "" },
  ];
  expect(envSetChanges(["KEPT", "CHANGED", "REMOVED"], rows)).toEqual({
    set: { CHANGED: "new", ADDED: "first" },
    unset: ["REMOVED"],
    missing: [],
  });
  expect(envSetChanges(["OLD"], [{ key: "RENAMED", value: "" }]).missing).toEqual(["RENAMED"]);
});
