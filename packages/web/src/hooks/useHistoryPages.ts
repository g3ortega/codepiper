import { useCallback, useEffect, useState } from "react";
import { parseTranscriptEvents } from "../components/terminal/conversationHistory";
import { api } from "../lib/api";
import type { Event } from "../types/api";
import {
  type Cursor,
  type Direction,
  keepsPolling,
  mergePage,
  nextStep,
  type Page,
  type Read,
  readPage,
  type Step,
} from "./historyWindow";

// The daemon allows 300 requests in 10 seconds. A long search leaves room for the rest of the page.
const PAUSE_MS = 50;

function noEntries(entries: unknown[]) {
  return !entries.length;
}

export function useHistoryPages<T extends { id: number }>(
  read: Read<T>,
  live: boolean,
  isEmpty: (entries: T[]) => boolean = noEntries,
  start: Cursor = {},
  size?: number
) {
  const [page, setPage] = useState<Page<T>>();
  const [first] = useState(start);
  const [pending, setPending] = useState<Step | null>({ direction: "first", cursor: first });
  const request = pending?.direction;
  const [failed, setFailed] = useState<Direction | null>(null);
  const load = useCallback(
    (direction: Direction) => {
      const cursor =
        direction === "first"
          ? page
            ? {}
            : first
          : direction === "older"
            ? { before: page?.older ?? undefined }
            : { after: page?.newer ?? page?.head };
      if (direction !== "poll") setFailed(null);
      setPending((current) => current ?? { direction, cursor });
    },
    [page, first]
  );
  const stop = useCallback(() => setPending(null), []);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let active = true;
    new Promise((resolve) => setTimeout(resolve, pending.readingOn ? PAUSE_MS : 0))
      .then(() => readPage(read, pending, controller.signal))
      .then((result) => {
        if (!active) return;
        setPage((prev) => mergePage(prev, result.page, result.direction, size));
        setFailed(null);
        setPending(nextStep(result.page, isEmpty(result.page.entries)));
      })
      .catch(() => {
        if (!active) return;
        setFailed(pending.direction);
        setPending(null);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [pending, read, isEmpty, size]);

  useEffect(() => {
    if (!(live && page && keepsPolling(page, failed)) || request) return;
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

  return { page, load, stop, request, readingOn: !!pending?.readingOn, failed };
}

function noMessages(events: Event[]) {
  return !parseTranscriptEvents(events).length;
}

// Most rows of a conversation are tool steps, which the reader folds.
const CONVERSATION_PAGE = 200;
const CONVERSATION_WINDOW = 500;

export function useConversation(sessionId: string, live: boolean, fromStart: boolean) {
  const read = useCallback(
    async ({ before, after }: Cursor, signal: AbortSignal): Promise<Page<Event>> => {
      const ascending = after !== undefined;
      const { events, hasMore } = await api.getEvents(
        sessionId,
        {
          source: "transcript",
          before,
          since: after,
          limit: CONVERSATION_PAGE,
          order: ascending ? "asc" : "desc",
        },
        signal
      );
      const entries = ascending ? events.reverse() : events;
      const head = entries[0]?.id ?? after ?? 0;
      return {
        entries,
        scanned: entries.length,
        older: hasMore && !ascending ? entries[entries.length - 1].id : null,
        newer: hasMore && ascending ? head : null,
        head,
      };
    },
    [sessionId]
  );
  return useHistoryPages(
    read,
    live,
    noMessages,
    fromStart ? { after: 0 } : {},
    CONVERSATION_WINDOW
  );
}
