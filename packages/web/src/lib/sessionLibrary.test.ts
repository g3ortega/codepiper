import { describe, expect, test } from "bun:test";
import type { Session } from "../types/api";
import { ApiClient } from "./api";
import { applySessionMessage } from "./sessionLibrary";

const session: Session = {
  id: "example",
  provider: "codex",
  cwd: "/work/project",
  status: "RUNNING",
  createdAt: new Date(1).toISOString(),
  updatedAt: new Date(2).toISOString(),
};

describe("session library updates", () => {
  test("status and name changes preserve tags without mutating the old list", () => {
    const other = { ...session, id: "other", tags: ["independent"] };
    const initial = [session, other];
    const edited = applySessionMessage(initial, {
      type: "session_tags_updated",
      sessionId: session.id,
      tags: ["priority"],
    });
    const stopped = applySessionMessage(edited, {
      type: "session_updated",
      session: { ...session, status: "STOPPED", metadata: { ui: { customName: "Build" } } },
    });
    expect(session.tags).toBeUndefined();
    expect(stopped[0]).toMatchObject({
      tags: ["priority"],
      status: "STOPPED",
      metadata: { ui: { customName: "Build" } },
    });
    expect(stopped[1]).toBe(other);
    const cleared = applySessionMessage(stopped, {
      type: "session_tags_updated",
      sessionId: session.id,
      tags: [],
    });
    expect(cleared[0].tags).toEqual([]);
    expect(
      applySessionMessage(cleared, { type: "session_deleted", sessionId: session.id })
    ).toEqual([other]);
  });

  test("a create event racing the snapshot cannot duplicate the session or discard tags", () => {
    const event = { type: "session_created", session };
    expect(applySessionMessage([], event)).toEqual([session]);
    const tagged = { ...session, tags: ["review"] };
    expect(applySessionMessage([tagged], event)).toEqual([tagged]);
  });

  test("ignores malformed messages", () => {
    const sessions = [session];
    for (const message of [
      null,
      {},
      { type: "session_updated", session: { id: session.id } },
      { type: "session_tags_updated", sessionId: session.id, tags: [null] },
      { type: "session_tags_updated", sessionId: session.id },
      { type: "session_tags_updated", tags: ["tag"] },
    ]) {
      expect(applySessionMessage(sessions, message)).toBe(sessions);
    }
  });
});

test("the API client keeps the default URL, encodes filters and sends an explicit replacement", async () => {
  const requests: Array<{ path: string; method: string; body: string }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      requests.push({
        path: url.pathname + url.search,
        method: req.method,
        body: await req.text(),
      });
      return Response.json(req.method === "GET" ? { sessions: [session] } : { tags: [] });
    },
  });
  try {
    const api = new ApiClient(`http://127.0.0.1:${server.port}/api`);
    expect((await api.getSessions()).sessions).toEqual([session]);
    await api.getSessions({ q: "demo #1/100%", tag: "r&d", provider: "codex", status: "RUNNING" });
    expect(await api.updateSessionTags(session.id, [])).toEqual({ tags: [] });
    expect(requests).toEqual([
      { path: "/api/sessions", method: "GET", body: "" },
      {
        path: "/api/sessions?q=demo+%231%2F100%25&tag=r%26d&provider=codex&status=RUNNING",
        method: "GET",
        body: "",
      },
      { path: "/api/sessions/example/tags", method: "PUT", body: '{"tags":[]}' },
    ]);
  } finally {
    server.stop(true);
  }
});

test("retention edits survive stale runtime messages, independently of tags", () => {
  const rows = applySessionMessage([session], {
    type: "session_keep_updated",
    sessionId: session.id,
    kept: true,
  });
  const next = applySessionMessage(rows, {
    type: "session_updated",
    session: { ...session, kept: false, status: "STOPPED" },
  });
  expect(next[0]?.kept).toBe(true);
  expect(next[0]?.status).toBe("STOPPED");
  expect(
    applySessionMessage(next, {
      type: "session_keep_updated",
      sessionId: session.id,
      kept: "false",
    })
  ).toBe(next);
  expect(
    applySessionMessage(next, {
      type: "session_keep_updated",
      sessionId: session.id,
      kept: false,
    })[0]?.kept
  ).toBe(false);
});
