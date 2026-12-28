import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../../types/api";
import { api } from "../api";
import { applySessionMessage } from "../sessionLibrary";
import { websocketManager } from "../websocket";

type Change = (previous: Session[]) => Session[];

export function useSessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Change[] | null>(null);

  // Apply incoming changes immediately and replay them over any older HTTP snapshot.
  const update = useCallback((change: Change) => {
    pending.current?.push(change);
    setSessions(change);
  }, []);

  const refresh = useCallback(async () => {
    const changes: Change[] = [];
    pending.current = changes;
    setLoading(true);
    setError(null);
    try {
      const response = await api.getSessions();
      if (pending.current !== changes) return;
      setSessions(changes.reduce((rows, change) => change(rows), response.sessions));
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
  }, []);

  const updateSessionStatus = useCallback(
    (sessionId: string, status: Session["status"]) => {
      update((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status } : s)));
    },
    [update]
  );

  const updateSessionTags = useCallback(
    async (sessionId: string, tags: string[]) => {
      const saved = await api.updateSessionTags(sessionId, tags);
      update((prev) =>
        applySessionMessage(prev, { type: "session_tags_updated", sessionId, tags: saved.tags })
      );
    },
    [update]
  );

  useEffect(() => {
    const unsubscribe = websocketManager.subscribe("sessions", (message) => {
      update((prev) => applySessionMessage(prev, message));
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

  return { sessions, loading, error, refresh, updateSessionStatus, updateSessionTags };
}
