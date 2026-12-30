import { describe, expect, mock, test } from "bun:test";
import type { RouteContext } from "./routes";
import {
  handleGetTerminalInfo,
  handleTerminalMode,
  handleTerminalScroll,
  handleTerminalSearch,
  handleTerminalTranscribe,
} from "./terminalRoutes";

function createContext(overrides?: Partial<Record<string, unknown>>): RouteContext {
  const sessionManager = {
    getTerminalInfo: mock(async () => ({ mode: "interactive", scrollPosition: 0 })),
    enterScrollMode: mock(async () => {}),
    exitScrollMode: mock(async () => {}),
    scrollToEdge: mock(async () => {}),
    scrollTerminal: mock(async () => {}),
    searchNext: mock(async () => {}),
    searchPrevious: mock(async () => {}),
    searchTerminal: mock(async () => {}),
    ...(overrides ?? {}),
  };

  return {
    db: {} as any,
    eventBus: {} as any,
    policyEngine: {} as any,
    sessionManager: sessionManager as any,
  };
}

const post = (body: unknown) =>
  new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });

function transcribe(audio?: File) {
  const body = new FormData();
  if (audio) body.set("audio", audio);
  const request = new Request("http://localhost/", { method: "POST", body });
  return handleTerminalTranscribe(request, createContext(), "s1");
}

describe("Terminal API Routes", () => {
  test("GET /sessions/:id/terminal/info returns session terminal metadata", async () => {
    const request = new Request("http://localhost/sessions/s1/terminal/info");
    const response = await handleGetTerminalInfo(request, createContext(), "s1");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.mode).toBe("interactive");
    expect(body.scrollPosition).toBe(0);
  });

  test("POST /sessions/:id/terminal/mode rejects invalid mode value", async () => {
    const response = await handleTerminalMode(post({ mode: "bad" }), createContext(), "s1");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("mode must be");
  });

  test("POST /sessions/:id/terminal/mode enters scroll mode when requested", async () => {
    const ctx = createContext();
    const response = await handleTerminalMode(post({ mode: "scroll" }), ctx, "s1");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.mode).toBe("scroll");
    expect(ctx.sessionManager.enterScrollMode).toHaveBeenCalledWith("s1");
  });

  test.each([
    ['edge must be "top" or "bottom"', { edge: "left" }],
    ["lines must be an integer between 1 and 1000", { direction: "up", lines: 0 }],
  ])("POST /sessions/:id/terminal/scroll refuses: %s", async (error, body) => {
    const response = await handleTerminalScroll(post(body), createContext(), "s1");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(error);
  });

  test("POST /sessions/:id/terminal/scroll supports edge and directional scroll requests", async () => {
    const ctx = createContext();

    const edge = await handleTerminalScroll(post({ edge: "top" }), ctx, "s1");
    expect(edge.status).toBe(200);
    expect(ctx.sessionManager.scrollToEdge).toHaveBeenCalledWith("s1", "top");

    const lines = { direction: "down", lines: 25, page: true };
    expect((await handleTerminalScroll(post(lines), ctx, "s1")).status).toBe(200);
    expect(ctx.sessionManager.scrollTerminal).toHaveBeenCalledWith("s1", "down", {
      lines: 25,
      page: true,
    });
  });

  test("mode, scroll and search answers carry the new screen", async () => {
    const screen = { info: { mode: "scroll", cols: 80, rows: 24 }, output: "older\n" };
    const read = mock(async () => screen);
    const ctx = createContext({
      enterScrollMode: read,
      scrollTerminal: read,
      searchTerminal: read,
    });
    for (const response of [
      await handleTerminalMode(post({ mode: "scroll" }), ctx, "s1"),
      await handleTerminalScroll(post({ direction: "up", lines: 3 }), ctx, "s1"),
      await handleTerminalSearch(post({ query: "older" }), ctx, "s1"),
    ])
      expect(await response.json()).toMatchObject({ success: true, ...screen });
    expect(read).toHaveBeenCalledTimes(3);
  });

  test.each([
    ['action must be "next", "previous", or "cancel"', { action: "jump" }],
    ["query (string) or action is required", {}],
    ["query must be at most 1000 characters", { query: "x".repeat(1001) }],
  ])("POST /sessions/:id/terminal/search refuses: %s", async (error, body) => {
    const response = await handleTerminalSearch(post(body), createContext(), "s1");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(error);
  });

  test("POST /sessions/:id/terminal/search supports action and query workflows", async () => {
    const ctx = createContext();

    expect((await handleTerminalSearch(post({ action: "cancel" }), ctx, "s1")).status).toBe(200);
    expect(ctx.sessionManager.exitScrollMode).toHaveBeenCalledWith("s1");

    expect((await handleTerminalSearch(post({ query: "TODO" }), ctx, "s1")).status).toBe(200);
    expect(ctx.sessionManager.searchTerminal).toHaveBeenCalledWith("s1", "TODO");
  });

  test("POST /sessions/:id/terminal/transcribe validates audio upload field", async () => {
    expect((await transcribe()).status).toBe(400);
    const text = new File(["hello"], "note.txt", { type: "text/plain" });
    expect((await transcribe(text)).status).toBe(400);
    const empty = new File([], "empty.wav", { type: "audio/wav" });
    expect((await transcribe(empty)).status).toBe(400);
    const tooBig = [new Uint8Array(10 * 1024 * 1024 + 1)];
    expect((await transcribe(new File(tooBig, "big.wav", { type: "audio/wav" }))).status).toBe(413);
  });
});
