import { useCallback, useEffect, useState } from "react";
import type { Session } from "../../types/api";
import { api } from "../api";
import { applySessionMessage } from "../sessionLibrary";
import { websocketManager } from "../websocket";

export function useSessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await api.getSessions();
      setSessions(response.sessions);
    } catch {
      // ignore refresh errors
    }
  }, []);

  // Optimistic local update — instantly reflect status change without waiting for fetch
  const updateSessionStatus = useCallback((sessionId: string, status: Session["status"]) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status } : s)));
  }, []);

  const updateSessionTags = useCallback(async (sessionId: string, tags: string[]) => {
    const saved = await api.updateSessionTags(sessionId, tags);
    setSessions((prev) =>
      applySessionMessage(prev, { type: "session_tags_updated", sessionId, tags: saved.tags })
    );
  }, []);

  useEffect(() => {
    let isSubscribed = true;

    const fetchSessions = async () => {
      try {
        setLoading(true);
        setError(null);
        const response = await api.getSessions();
        if (isSubscribed) {
          setSessions(response.sessions);
        }
      } catch (err) {
        if (isSubscribed) {
          setError(err instanceof Error ? err.message : "Failed to fetch sessions");
        }
      } finally {
        if (isSubscribed) {
          setLoading(false);
        }
      }
    };

    fetchSessions();

    const unsubscribe = websocketManager.subscribe("sessions", (message) => {
      setSessions((prev) => applySessionMessage(prev, message));
    });

    return () => {
      isSubscribed = false;
      unsubscribe();
    };
  }, []);

  return { sessions, loading, error, refresh, updateSessionStatus, updateSessionTags };
}
