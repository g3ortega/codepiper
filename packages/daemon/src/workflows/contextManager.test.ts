import { beforeEach, describe, expect, test } from "bun:test";
import { ContextManager } from "./contextManager.ts";

describe("ContextManager", () => {
  let manager: ContextManager;

  beforeEach(() => {
    manager = new ContextManager();
  });

  const fill = (values: object) => {
    for (const [key, value] of Object.entries(values)) manager.set(key, value);
  };

  describe("set and get", () => {
    test("should store and retrieve simple values", () => {
      manager.set("key1", "value1");
      manager.set("key2", 42);

      expect(manager.get("key1")).toBe("value1");
      expect(manager.get("key2")).toBe(42);
    });

    test("should overwrite existing values", () => {
      manager.set("key", "old");
      manager.set("key", "new");

      expect(manager.get("key")).toBe("new");
    });

    test("should store complex objects", () => {
      const obj = { nested: { value: [1, 2, 3] } };
      manager.set("complex", obj);

      expect(manager.get("complex")).toEqual(obj);
    });

    test.each<[title: string, values: object, path: string, expected: unknown]>([
      ["undefined for a key without a value", {}, "nonexistent", undefined],
      ["a nested text", { user: { name: "Alice", age: 30 } }, "user.name", "Alice"],
      ["a nested number", { user: { name: "Alice", age: 30 } }, "user.age", 30],
      [
        "a deeply nested value",
        { data: { level1: { level2: { level3: "deep value" } } } },
        "data.level1.level2.level3",
        "deep value",
      ],
      ["undefined for a missing field", { user: { name: "Alice" } }, "user.nonexistent", undefined],
      [
        "undefined for a field of a text",
        { user: { name: "Alice" } },
        "user.name.invalid",
        undefined,
      ],
      ["the first item of a list", { items: { list: ["a", "b", "c"] } }, "items.list.0", "a"],
      ["the second item of a list", { items: { list: ["a", "b", "c"] } }, "items.list.1", "b"],
      ["the third item of a list", { items: { list: ["a", "b", "c"] } }, "items.list.2", "c"],
      ["null", { key: null }, "key", null],
      ["undefined for an undefined value", { key: undefined }, "key", undefined],
      ["the value of a numeric key", { "123": "numeric key" }, "123", "numeric key"],
      ["the value of a key with a dash", { "key-with-dash": "value1" }, "key-with-dash", "value1"],
      [
        "the value of a key with an underscore",
        { key_with_underscore: "value2" },
        "key_with_underscore",
        "value2",
      ],
    ])("should get %s", (_title, values, path, expected) => {
      fill(values);
      expect(manager.get(path)).toBe(expected);
    });
  });

  describe("variable substitution", () => {
    test.each<[title: string, values: object, text: string, expected: string]>([
      ["a simple variable", { name: "World" }, "Hello ${name}!", "Hello World!"],
      [
        "several variables",
        { first: "John", last: "Doe" },
        "Name: ${first} ${last}",
        "Name: John Doe",
      ],
      [
        "nested variables",
        { steps: { step1: { result: "success" }, step2: { result: "pending" } } },
        "Step 1: ${steps.step1.result}, Step 2: ${steps.step2.result}",
        "Step 1: success, Step 2: pending",
      ],
      [
        "only variables that have a value",
        { known: "value" },
        "Known: ${known}, Unknown: ${unknown}",
        "Known: value, Unknown: ${unknown}",
      ],
      ["nothing in a text without variables", {}, "No variables here", "No variables here"],
      ["nothing in an empty text", {}, "", ""],
      ["an object as JSON", { data: { key: "value" } }, "Data: ${data}", 'Data: {"key":"value"}'],
      ["a list as JSON", { items: ["a", "b", "c"] }, "Items: ${items}", 'Items: ["a","b","c"]'],
      [
        "a value with special regex characters",
        { special: "$^.*+?[]{}()" },
        "Value: ${special}",
        "Value: $^.*+?[]{}()",
      ],
      [
        "each use of the same variable",
        { word: "hello" },
        "${word} ${word} ${word}",
        "hello hello hello",
      ],
    ])("should substitute %s", (_title, values, text, expected) => {
      fill(values);
      expect(manager.substitute(text)).toBe(expected);
    });

    test("reports names without a value and keeps escaped ones as text", () => {
      manager.set("known", null);
      const text = "${known} ${ a.b } ${a.b} \\${known} \\${other}";
      expect(manager.missing(text)).toEqual(["a.b"]);
      expect(manager.substitute(text)).toBe("null ${ a.b } ${a.b} ${known} ${other}");
    });
  });
});
