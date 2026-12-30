import { CheckCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { ProviderBadge } from "@/components/sessions/ProviderBadge";
import { DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useNotifications } from "@/contexts/NotificationContext";
import { ApiError, api } from "@/lib/api";
import {
  getNotificationDetail,
  getNotificationTargetPath,
  getNotificationTitle,
  parseNotificationRecord,
} from "@/lib/notificationPresentation";
import { cn, formatRelativeTime } from "@/lib/utils";
import { websocketManager } from "@/lib/websocket";
import type { SessionNotificationRecord } from "@/types/api";

const PAGE_SIZE = 5;
type Page = { filter: "All" | "Unread"; before?: number };

function distinct(items: SessionNotificationRecord[]) {
  const seen = new Set<number>();
  return items.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function Inbox() {
  const { names } = useSessionNavigation();
  const { counts, refresh } = useNotifications();
  const [query, setQuery] = useState<Page>({ filter: "All" });
  const [rows, setRows] = useState<SessionNotificationRecord[]>([]);
  const [next, setNext] = useState<number>();
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "unsupported">("loading");
  const [marking, setMarking] = useState(false);
  const [markFailed, setMarkFailed] = useState(false);
  const unreadOnly = query.filter === "Unread";
  const loading = status === "loading";

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    if (query.before === undefined) {
      setRows([]);
      setNext(undefined);
    }
    setStatus("loading");
    async function load() {
      try {
        const { notifications } = await api.getNotifications(
          { unreadOnly, before: query.before, limit: PAGE_SIZE + 1 },
          signal
        );
        if (signal.aborted) return;
        const page = notifications.slice(0, PAGE_SIZE);
        // Keep any alerts that arrived over the socket while the page was in flight.
        setRows((current) => distinct([...current, ...page]));
        setNext(notifications.length > PAGE_SIZE ? page[PAGE_SIZE - 1].id : undefined);
        setStatus("ready");
      } catch (error) {
        if (signal.aborted) return;
        setStatus(error instanceof ApiError && error.status === 404 ? "unsupported" : "error");
      }
    }
    void load();
    return () => controller.abort();
  }, [query, unreadOnly]);

  useEffect(() => {
    return websocketManager.subscribe("notifications", (event) => {
      if (event.type === "notification_read") {
        setQuery((current) => ({ filter: current.filter }));
        return;
      }
      if (event.type !== "notification_created") return;
      const item = parseNotificationRecord(event.data);
      if (!item || (unreadOnly && item.readAt)) return;
      setRows((current) => distinct([item, ...current]));
    });
  }, [unreadOnly]);

  async function markAllRead() {
    setMarking(true);
    setMarkFailed(false);
    try {
      await api.markNotificationsRead({ readSource: "bulk" });
      setQuery({ filter: query.filter });
      void refresh();
    } catch {
      setMarkFailed(true);
    } finally {
      setMarking(false);
    }
  }

  function markRead(item: SessionNotificationRecord) {
    if (!item.readAt) void api.markNotificationRead(item.id, "click").then(refresh, refresh);
  }

  return (
    <>
      <div className="flex items-center justify-between gap-1 pl-4 pr-1 pt-1">
        <DialogTitle className="flex min-w-0 flex-1 items-center gap-2 text-base">
          <span className="min-w-0 [overflow-wrap:anywhere]">Notifications</span>
          {counts.totalUnread > 0 && (
            <span
              aria-hidden
              className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
            >
              {counts.totalUnread}
            </span>
          )}
        </DialogTitle>
        <DialogClose
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted"
          aria-label="Close notification inbox"
        >
          <X className="size-4" />
        </DialogClose>
      </div>
      <div className="flex flex-wrap items-center gap-1 border-b px-2 pb-2">
        {(["All", "Unread"] as const).map((filter) => (
          <button
            type="button"
            key={filter}
            aria-pressed={query.filter === filter}
            disabled={marking}
            onClick={() => {
              if (filter !== query.filter) setQuery({ filter });
            }}
            className="min-h-11 rounded-lg px-3 text-sm font-medium text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
          >
            {filter}
          </button>
        ))}
        <button
          type="button"
          onClick={markAllRead}
          disabled={marking || loading || status === "unsupported" || !counts.totalUnread}
          className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium hover:bg-muted disabled:opacity-50"
        >
          <CheckCheck aria-hidden className="size-4" />
          Mark all read
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2">
        {markFailed && (
          <p role="alert" className="px-3 py-2 text-sm text-destructive">
            Couldn’t mark notifications as read.
          </p>
        )}
        {loading && !rows.length ? (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            Loading notifications…
          </p>
        ) : status === "unsupported" ? (
          <p className="p-6 text-center text-sm">This daemon doesn’t support notifications.</p>
        ) : rows.length ? (
          <ul className="space-y-1 pt-2">
            {rows.map((item) => {
              const detail = getNotificationDetail(item);
              return (
                <li key={item.id}>
                  <DialogClose asChild>
                    <Link
                      to={getNotificationTargetPath(item.sessionId)}
                      onClick={() => markRead(item)}
                      className={cn(
                        "block rounded-lg px-3 py-2.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                        !item.readAt && "bg-primary/5"
                      )}
                    >
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <ProviderBadge provider={item.provider} compact />
                        {!item.readAt && <span className="font-medium text-primary">Unread</span>}
                        <time dateTime={item.createdAt} className="ml-auto text-muted-foreground">
                          {formatRelativeTime(item.createdAt)}
                        </time>
                      </span>
                      <span className="mt-1 block text-sm font-semibold [overflow-wrap:anywhere]">
                        {getNotificationTitle(item, names.get(item.sessionId))}
                      </span>
                      {detail && (
                        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                          {detail}
                        </span>
                      )}
                    </Link>
                  </DialogClose>
                </li>
              );
            })}
          </ul>
        ) : (
          status === "ready" && (
            <p role="status" className="p-6 text-center text-sm text-muted-foreground">
              {unreadOnly ? "No unread notifications." : "No notifications yet."}
            </p>
          )
        )}
        {status === "error" ? (
          <div role="alert" className="px-3 text-sm">
            Couldn’t load notifications.{" "}
            <button
              type="button"
              className="min-h-11 px-2 underline"
              onClick={() => setQuery({ ...query })}
            >
              Retry
            </button>
          </div>
        ) : (
          next !== undefined && (
            <button
              type="button"
              onClick={() => setQuery({ filter: query.filter, before: next })}
              disabled={loading || marking}
              className="mt-1 min-h-11 w-full rounded-lg text-sm font-medium hover:bg-muted"
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          )
        )}
      </div>
    </>
  );
}

export function NotificationInboxPanel() {
  return (
    <DialogContent
      aria-describedby={undefined}
      className="notification-inbox-surface !fixed inset-x-2 top-[max(0.5rem,env(safe-area-inset-top))] bottom-[max(0.5rem,env(safe-area-inset-bottom))] !flex !w-auto !max-w-none flex-col !gap-0 overflow-hidden rounded-xl !p-0 text-popover-foreground md:inset-x-auto md:right-4 md:top-16 md:bottom-auto md:max-h-[75dvh] md:!w-96"
    >
      <Inbox />
    </DialogContent>
  );
}
