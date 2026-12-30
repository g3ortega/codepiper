import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../../types/api";
import { api } from "../api";
import { applySessionMessage } from "../sessionLibrary";
import { websocketManager } from "../websocket";

type Feed = {
  sessions: Session[];
  listRevision: number;
  statuses: Map<string, { revision: number; status: Session["status"] }>;
};
type Change = (previous: Feed) => Feed;

// Session and parallel reads share a clock. A response can arrive after a newer
// socket event, so order reads by when the request started.
function statusesFor(sessions: Session[], revision: number, previous?: Feed): Feed["statuses"] {
  const unchanged = new Set(previous?.sessions);
  return new Map(
    sessions.map((session) => {
      const saved = unchanged.has(session) ? previous?.statuses.get(session.id) : undefined;
      return [session.id, saved ?? { revision, status: session.status }] as const;
    })
  );
}

export function useSessions() {
  const [feed, setFeed] = useState<Feed>({ sessions: [], listRevision: 0, statuses: new Map() });
  const [tmuxUnavailable, setTmuxUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Change[] | null>(null);
  const clock = useRef(0);
  const beginRead = useCallback(() => ++clock.current, []);

  // Apply incoming changes immediately and replay them over any older HTTP snapshot.
  const update = useCallback(
    (apply: (sessions: Session[]) => Session[], libraryOnly = false) => {
      const revision = beginRead();
      const change: Change = (previous) => {
        const sessions = apply(previous.sessions);
        if (sessions === previous.sessions) return previous;
        return {
          ...previous,
          sessions,
          statuses: libraryOnly ? previous.statuses : statusesFor(sessions, revision, previous),
        };
      };
      pending.current?.push(change);
      setFeed(change);
    },
    [beginRead]
  );

  const refresh = useCallback(async () => {
    const changes: Change[] = [];
    pending.current = changes;
    const listRevision = beginRead();
    try {
      const response = await api.getSessions();
      if (pending.current !== changes) return;
      const { sessions } = response;
      const snapshot = { sessions, listRevision, statuses: statusesFor(sessions, listRevision) };
      setFeed(changes.reduce((rows, change) => change(rows), snapshot));
      setTmuxUnavailable(response.tmuxUnavailable === true);
      setError(null);
    } catch (err) {
      if (pending.current === changes) {
        setError(err instanceof Error ? err.message : "Failed to fetch sessions");
      }
    } finally {
      if (pending.current === changes) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [beginRead]);

  // The stream can report a newer status before the creation request returns.
  const upsertCreatedSession = useCallback(
    (session: Session) => {
      update((rows) =>
        rows.some((row) => row.id === session.id)
          ? rows
          : applySessionMessage(rows, { type: "session_created", session })
      );
    },
    [update]
  );

  const updateSessionStatus = useCallback(
    (sessionId: string, status: Session["status"]) => {
      update((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status } : s)));
    },
    [update]
  );

  const updateSessionTags = useCallback(
    async (sessionId: string, tags: string[]) => {
      const saved = await api.updateSessionTags(sessionId, tags);
      update(
        (prev) =>
          applySessionMessage(prev, { type: "session_tags_updated", sessionId, tags: saved.tags }),
        true
      );
    },
    [update]
  );

  const setSessionKept = useCallback(
    async (sessionId: string, kept: boolean) => {
      await api.setSessionKept(sessionId, kept);
      update(
        (rows) => applySessionMessage(rows, { type: "session_keep_updated", sessionId, kept }),
        true
      );
    },
    [update]
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      await api.deleteSession(sessionId);
      update((rows) => applySessionMessage(rows, { type: "session_deleted", sessionId }));
    },
    [update]
  );

  useEffect(() => {
    const unsubscribe = websocketManager.subscribe("sessions", (message) => {
      update(
        (prev) => applySessionMessage(prev, message),
        message.type === "session_tags_updated" || message.type === "session_keep_updated"
      );
    });
    const disconnect = websocketManager.onConnectionChange((connected) => {
      if (connected) void refresh();
    });
    void refresh();

    return () => {
      pending.current = null;
      unsubscribe();
      disconnect();
    };
  }, [refresh, update]);

  return {
    ...feed,
    beginRead,
    tmuxUnavailable,
    loading,
    error,
    refresh,
    upsertCreatedSession,
    updateSessionStatus,
    updateSessionTags,
    setSessionKept,
    deleteSession,
  };
}
