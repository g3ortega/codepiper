import { useCallback, useEffect, useRef, useState } from "react";
import type { Cursor, Direction, Page } from "../components/events/historyWindow";
import { mergePage } from "../components/events/historyWindow";
import { api } from "../lib/api";
import type { Event } from "../types/api";

type Read<T> = (cursor: Cursor, signal: AbortSignal) => Promise<Page<T>>;

export function useHistoryPages<T extends { id: number }>(read: Read<T>, live: boolean) {
  const [page, setPage] = useState<Page<T>>();
  const [pending, setPending] = useState<{ direction: Direction; cursor: Cursor } | null>({
    direction: "first",
    cursor: {},
  });
  const request = pending?.direction;
  const [failed, setFailed] = useState<Direction | null>(null);
  const load = useCallback(
    (direction: Direction) => {
      const cursor =
        direction === "first"
          ? {}
          : direction === "older"
            ? { before: page?.older ?? undefined }
            : { after: page?.newer ?? page?.head };
      setFailed(null);
      setPending((current) => current ?? { direction, cursor });
    },
    [page]
  );

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let active = true;
    read(pending.cursor, controller.signal)
      .then((result) => {
        if (active) setPage((prev) => mergePage(prev, result, pending.direction));
      })
      .catch(() => {
        if (active) setFailed(pending.direction);
      })
      .finally(() => {
        clearTimeout(timeout);
        if (active) setPending(null);
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [pending, read]);

  useEffect(() => {
    if (!(live && page) || request || failed || page.newer !== null) return;
    const poll = () => {
      if (document.visibilityState === "visible") load("poll");
    };
    const interval = setInterval(poll, 3000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [live, page, request, failed, load]);

  return { page, load, request, failed };
}

// A search can encounter many consecutive pages of metadata or oversized events.
export function useSkipEmptyPages(
  { page, request, failed, load }: ReturnType<typeof useHistoryPages>,
  empty: boolean
) {
  const remaining = useRef(3);
  useEffect(() => {
    if (request === "first") remaining.current = 3;
    if (request || failed || !empty || !page?.older || !remaining.current) return;
    remaining.current--;
    load("older");
  }, [request, failed, empty, page?.older, load]);
}

export function useConversation(sessionId: string, live: boolean) {
  const read = useCallback(
    async ({ before, after }: Cursor, signal: AbortSignal): Promise<Page<Event>> => {
      const ascending = after !== undefined;
      const { events, hasMore } = await api.getEvents(
        sessionId,
        {
          source: "transcript",
          before,
          since: after,
          limit: 50,
          order: ascending ? "asc" : "desc",
        },
        signal
      );
      const entries = ascending ? events.reverse() : events;
      const head = entries[0]?.id ?? after ?? 0;
      return {
        entries,
        older: hasMore && !ascending ? entries[entries.length - 1].id : null,
        newer: hasMore && ascending ? head : null,
        head,
        scanned: entries.length,
      };
    },
    [sessionId]
  );
  return useHistoryPages(read, live);
}
