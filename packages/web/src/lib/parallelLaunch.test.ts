import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ParallelRequest } from "@codepiper/core/src/parallel";
import { ApiClient, LaunchOutcomeUnknown } from "./api";

const api = new ApiClient();
const request: ParallelRequest = { cwd: "/repo", providers: ["codex", "opencode"] };
const savedFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = savedFetch;
});

describe("parallel launch receipts", () => {
  test("a recorded failure returns its run ID so it can be inspected", async () => {
    const body = {
      error: "Nothing started",
      group: {
        label: "Test launch",
        createdAt: new Date().toISOString(),
        baseCommit: "a".repeat(40),
        repoRoot: "/repo",
        id: "0bf7d53b-aa46-41af-b02f-abfe2eac5642",
        members: [],
        providers: request.providers,
      },
      failures: request.providers.map((_, index) => ({
        index,
        cwd: `/repo-worktrees/${index}`,
        branch: `topic-${index}`,
      })),
      dirtySource: true,
    };
    globalThis.fetch = mock(async () =>
      Response.json(body, { status: 500 })
    ) as unknown as typeof fetch;
    expect(await api.launchParallel(request)).toEqual(body);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test("does not silently repeat a launch after losing the reply", async () => {
    for (const response of [
      async () => {
        throw new TypeError("Request lost");
      },
      async () => Response.json({}, { status: 201 }),
      async () => Response.json({ error: "Timeout" }, { status: 408 }),
      async () => Response.json({ error: "No run available" }, { status: 500 }),
      async () => new Response("<html>Unavailable</html>", { status: 503 }),
      async () => Response.json({ group: { id: "bad value" }, failures: [] }, { status: 500 }),
    ]) {
      globalThis.fetch = mock(response) as unknown as typeof fetch;
      await expect(api.launchParallel(request)).rejects.toBeInstanceOf(LaunchOutcomeUnknown);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    }
  });

  test("a conflicting launch id requires a history check, while capacity errors stay actionable", async () => {
    const launchId = crypto.randomUUID();
    const payload = { error: "Already recorded", runId: crypto.randomUUID() };
    const send = mock(async (_: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("X-CodePiper-Launch-ID")).toBe(launchId);
      expect(JSON.parse(String(init?.body))).toEqual(request);
      return Response.json(payload, { status: 409 });
    });
    globalThis.fetch = send as unknown as typeof fetch;
    await expect(api.launchParallel(request, undefined, launchId)).rejects.toBeInstanceOf(
      LaunchOutcomeUnknown
    );
    expect(send).toHaveBeenCalledTimes(1);
    globalThis.fetch = mock(async () =>
      Response.json({ error: "No room" }, { status: 409 })
    ) as unknown as typeof fetch;
    await expect(api.launchParallel(request, undefined, launchId)).rejects.toThrow("No room");
  });

  test("reports a definite refusal from preflight", async () => {
    globalThis.fetch = mock(async () =>
      Response.json({ error: "Choose a directory" }, { status: 422 })
    ) as unknown as typeof fetch;
    await expect(api.launchParallel(request)).rejects.toThrow("Choose a directory");
  });
});
