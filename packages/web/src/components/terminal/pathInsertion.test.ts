import { describe, expect, test } from "bun:test";
import { insertPath, pathTarget } from "./pathInsertion";

describe("Inserting a path in a draft", () => {
  test("Tab completes a reference without treating mail, a selection or half a word as a search", () => {
    const query = (text: string) => pathTarget(text, text.length, text.length).query;
    expect(query("@")).toBe("");
    expect(query("Look in\n@./lib/計算")).toBe("./lib/計算");
    expect(query("me@domain.test")).toBeUndefined();
    expect(query("ask @@team")).toBeUndefined();
    expect(query("@two words")).toBeUndefined();
    expect(query("@file ")).toBeUndefined();
    expect(pathTarget("@app.ts", 3, 3).query).toBeUndefined();
    expect(pathTarget("@app.ts", 4, 7).query).toBeUndefined();
  });

  test("keeps the draft on both sides of a shortcut and restores the caret after the path", () => {
    const target = pathTarget("📎 @tax, please\nfix.", 7, 7);
    const result = insertPath(target, "税/filing totals.ts");
    expect(result.text).toBe('📎 "./税/filing totals.ts", please\nfix.');
    expect(result.text.slice(result.caret)).toBe(", please\nfix.");
    expect(insertPath(pathTarget("@", 1, 1), "site/").text).toBe("./site/");
  });

  test("replaces exactly the selection and separates words without padding punctuation", () => {
    expect(insertPath(pathTarget("Try (here).", 5, 9), "a").text).toBe("Try (./a).");
    expect(insertPath(pathTarget("SeeXnow", 3, 4), "file").text).toBe("See ./file now");
    expect(insertPath(pathTarget("Read\n", 5, 5), 'a\\b "c"').text).toBe(
      'Read\n"./a\\\\b \\"c\\""'
    );
  });
});
