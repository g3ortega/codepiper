import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createDocsSearch,
  type PagefindModule,
  parseExcerpt,
} from "../src/components/docs/docsSearch";

function pagefind() {
  return {
    options: vi.fn(),
    init: vi.fn(),
    search: vi.fn<PagefindModule["search"]>().mockResolvedValue({ results: [] }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("keeps the first query while Pagefind loads, including a slow first visit", async () => {
  const pending = Promise.withResolvers<PagefindModule>();
  const load = vi.fn(() => pending.promise);
  const index = pagefind();
  const page = { url: "/codepiper/docs/concepts/sessions/" };
  index.search.mockResolvedValue({ results: [{ data: async () => page }] });
  const render = vi.fn();
  const docs = createDocsSearch(load, render, vi.fn());

  void docs.prepare();
  docs.update("  OpenCode  ");
  await vi.advanceTimersByTimeAsync(200);
  expect(index.search).not.toHaveBeenCalled();
  pending.resolve(index);
  await vi.advanceTimersByTimeAsync(0);

  expect(load).toHaveBeenCalledTimes(1);
  expect(index.search).toHaveBeenCalledWith("OpenCode");
  expect(render).toHaveBeenLastCalledWith([page], "OpenCode");
});

test("does not replace newer results when an earlier page finishes loading", async () => {
  const pending = Promise.withResolvers<{ url: string }>();
  const index = pagefind();
  index.search.mockResolvedValueOnce({ results: [{ data: () => pending.promise }] });
  const render = vi.fn();
  const docs = createDocsSearch(async () => index, render, vi.fn());
  docs.update("old");
  await vi.advanceTimersByTimeAsync(155);
  docs.update("new");
  await vi.advanceTimersByTimeAsync(155);
  pending.resolve({ url: "/old" });
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenLastCalledWith([], "new");
});

test("clearing or closing cancels pending results and debounced input", async () => {
  const index = pagefind();
  const render = vi.fn();
  const docs = createDocsSearch(async () => index, render, vi.fn());
  docs.update("sessions");
  docs.update(" ");
  await vi.advanceTimersByTimeAsync(200);
  expect(index.search).not.toHaveBeenCalled();
  expect(render).toHaveBeenLastCalledWith([], "");
});

test("distinguishes an unavailable index from no matches and retries on input", async () => {
  const load = vi.fn<() => Promise<PagefindModule>>();
  load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(pagefind());
  const unavailable = vi.fn();
  const render = vi.fn();
  const docs = createDocsSearch(load, render, unavailable);
  docs.update("tags");
  await vi.advanceTimersByTimeAsync(160);
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(render).not.toHaveBeenCalledWith([], "tags");
  docs.update("metrics");
  await vi.advanceTimersByTimeAsync(160);
  expect(load).toHaveBeenCalledTimes(2);
  expect(render).toHaveBeenLastCalledWith([], "metrics");
});

test("marks only the highlighted words and preserves other markup as literal text", () => {
  const excerpt = parseExcerpt('visit <mark>OpenCode</mark> and <a href="/other">docs</a>');
  expect(excerpt.querySelector("mark")?.textContent).toBe("OpenCode");
  expect(excerpt.querySelector("a")).toBeNull();
  expect(excerpt.textContent).toBe('visit OpenCode and <a href="/other">docs</a>');
});

test("decodes Pagefind entities without turning example commands into elements", () => {
  const snippet = parseExcerpt("start &lt;id&gt; &amp; <mark>tags</mark> &lt;mark&gt;");
  expect(snippet.textContent).toBe("start <id> & tags <mark>");
  expect(snippet.querySelectorAll("*")).toHaveLength(1);
});
