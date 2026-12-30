import { modelLabel, reportedModel, requestedModel } from "@codepiper/core/src/launchModel";
import {
  filterSessions,
  libraryOrder,
  type SessionListQuery,
} from "@codepiper/core/src/sessionLibrary";
import { ChevronLeft, ChevronRight, GitFork, Monitor, Tags } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  useInitialLibraryVisit,
  useSessionNavigation,
} from "@/components/layout/SessionNavigation";
import { sessionLabel, sessionVariant } from "@/components/layout/sessionOrder";
import { FindLaunch } from "@/components/sessions/FindLaunch";
import { SessionFeedWarning } from "@/components/sessions/SessionFeedWarning";
import { useNotifications } from "@/contexts/NotificationContext";
import { getProviderInfo } from "@/lib/providerCapabilities";
import { CreateSessionDialog } from "../components/sessions/CreateSessionDialog";
import { ProviderBadge } from "../components/sessions/ProviderBadge";
import { SessionFilters } from "../components/sessions/SessionFilters";
import { SessionRowActions } from "../components/sessions/SessionRowActions";
import { SessionTagEditor, type TagEdit } from "../components/sessions/SessionTagEditor";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { getSessionDisplayName } from "../lib/sessionPresentation";
import { cn, formatRelativeTime } from "../lib/utils";

const PAGE_SIZE = 15;
const ROW_COLUMNS =
  "lg:grid lg:grid-cols-[minmax(0,1fr)_7rem_8.5rem_3.5rem_6rem_5rem_8rem] gap-x-3 items-center px-4 py-3";

export function SessionsPage() {
  const {
    sessions,
    libraryVisit,
    waiting,
    names: sessionDisplayNames,
    loading,
    error,
    updateSessionStatus,
    updateSessionTags,
    setSessionKept,
    deleteSession,
  } = useSessionNavigation();
  const { counts } = useNotifications();
  const { key } = useLocation();
  const visit = useInitialLibraryVisit();
  const [query, setQuery] = useState<SessionListQuery>(visit?.query ?? {});
  const [edit, setEdit] = useState<TagEdit | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [currentPage, setCurrentPage] = useState(visit?.page ?? 1);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (loading || !visit?.id) return;
    const row = list.current?.querySelector<HTMLAnchorElement>(
      `[data-session-link="${CSS.escape(visit.id)}"]`
    );
    (row ?? search.current)?.focus();
  }, [loading, visit]);

  function moveFocus(event: KeyboardEvent) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const rows = list.current?.querySelectorAll<HTMLAnchorElement>("[data-session-link]");
    if (!rows?.length) return;
    const index =
      event.currentTarget instanceof HTMLAnchorElement
        ? Array.from(rows).indexOf(event.currentTarget)
        : -1;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index < 0 ? rows.length - 1 : index - 1;
    (rows[next] ?? search.current)?.focus();
  }

  const filteredSessions = useMemo(
    () => filterSessions(sessions, query, sessionDisplayNames).sort(libraryOrder),
    [sessions, query, sessionDisplayNames]
  );

  const totalPages = Math.max(1, Math.ceil(filteredSessions.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  useEffect(() => {
    libraryVisit.current = { key, query, page: safePage };
  }, [key, libraryVisit, query, safePage]);

  const start = (safePage - 1) * PAGE_SIZE;
  const paginatedSessions = filteredSessions.slice(start, start + PAGE_SIZE);
  const providerOptions = useMemo(() => {
    const providers = new Set(sessions.map((session) => session.provider));
    if (query.provider) providers.add(query.provider);
    return Array.from(providers)
      .sort((a, b) => a.localeCompare(b))
      .map((provider) => ({ value: provider, label: getProviderInfo(provider).label }));
  }, [sessions, query.provider]);
  const tagOptions = useMemo(() => {
    const tags = new Set(sessions.flatMap((session) => session.tags ?? []));
    // Keep the filter visible even if the last matching session loses its tag.
    if (query.tag) tags.add(query.tag);
    return Array.from(tags).sort((a, b) => a.localeCompare(b));
  }, [sessions, query.tag]);

  function changeFilters(next: SessionListQuery) {
    setQuery(next);
    setCurrentPage(1);
  }

  function clearFilters() {
    changeFilters({});
    search.current?.focus();
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <div className="flex flex-wrap gap-2 justify-between items-center mb-4 md:mb-6">
        <div className="max-sm:w-full">
          <div className="flex flex-wrap items-center justify-between gap-x-4 sm:justify-start">
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Sessions</h1>
            <Link
              to="/parallel?run=new"
              state={{ fromSessions: key }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              <GitFork size={16} aria-hidden /> New parallel run
            </Link>
          </div>
          <p className="text-sm text-muted-foreground mt-1 hidden sm:block">
            Waiting sessions come first. Use Keep history in a session’s menu to skip automatic
            cleanup.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          <FindLaunch />
          <CreateSessionDialog />
        </div>
      </div>

      <SessionFeedWarning />
      {(sessions.length > 0 || Object.keys(query).length > 0) && (
        <SessionFilters
          query={query}
          sessions={sessions}
          waiting={waiting.length}
          tagOptions={tagOptions}
          providerOptions={providerOptions}
          searchRef={search}
          onSearchKeyDown={moveFocus}
          onChange={changeFilters}
          onClear={clearFilters}
        />
      )}

      {edit && (
        <SessionTagEditor
          edit={edit}
          onSave={updateSessionTags}
          onClose={() => setEdit(null)}
          focusSearch={() => search.current?.focus()}
        />
      )}

      {loading ? (
        <div className="flex justify-center items-center h-64">
          <div className="flex items-center gap-3 text-muted-foreground">
            <div className="w-4 h-4 border-2 border-cyan-500/30 border-t-cyan-500 rounded-full animate-spin" />
            <span className="text-sm">Loading sessions...</span>
          </div>
        </div>
      ) : error && !sessions.length ? null : filteredSessions.length === 0 ? (
        <div className="flex flex-col gap-2 items-center justify-center min-h-48 rounded-xl border border-border bg-card/80 p-4 text-center">
          <Monitor aria-hidden="true" className="h-10 w-10 text-muted-foreground/40" />
          {sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Choose New Session and enter a project directory on the daemon host.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {query.q?.trim()
                  ? `No sessions match “${query.q}” with these filters.`
                  : "No sessions match these filters."}
              </p>
              <Button type="button" variant="outline" onClick={clearFilters}>
                Show all sessions
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="lg:rounded-xl lg:border lg:border-border lg:overflow-hidden lg:bg-card/80">
          <div
            aria-hidden="true"
            className={cn(
              ROW_COLUMNS,
              "hidden border-b border-border text-[11px] font-medium text-muted-foreground uppercase tracking-wider"
            )}
          >
            <div>Session</div>
            <div>Provider</div>
            <div>Status</div>
            <div>Unread</div>
            <div>ID</div>
            <div>Created</div>
            <div className="text-right">Actions</div>
          </div>
          <ul ref={list} aria-label="Sessions" className="space-y-2 lg:space-y-0">
            {paginatedSessions.map((session) => {
              const unreadCount = counts.bySession[session.id] ?? 0;
              const name = getSessionDisplayName(session, sessionDisplayNames);
              const shortId = session.id.slice(0, 8);
              const requested = modelLabel(requestedModel(session));
              const reported = modelLabel(reportedModel(session));
              return (
                <li
                  key={session.id}
                  className={cn(
                    ROW_COLUMNS,
                    "relative flex flex-wrap gap-y-2 rounded-xl border border-border bg-card/80 lg:rounded-none lg:border-0 lg:border-b lg:last:border-b-0 lg:bg-transparent hover:bg-accent/50 transition-colors"
                  )}
                >
                  <div className="min-w-0 flex-1 basis-32">
                    <Link
                      to={`/sessions/${encodeURIComponent(session.id)}`}
                      data-session-link={session.id}
                      onKeyDown={moveFocus}
                      onClick={(event) => {
                        if (!(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) {
                          libraryVisit.current = { key, query, page: safePage, id: session.id };
                        }
                      }}
                      aria-label={`Open ${name} (${shortId})`}
                      className="block text-sm font-medium text-foreground truncate after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                    >
                      {session.kept && (
                        <span className="mr-1.5 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
                          Kept
                        </span>
                      )}
                      <bdi>{name}</bdi>
                    </Link>
                    <div title={session.cwd} className="text-xs text-muted-foreground truncate">
                      {session.cwd}
                    </div>
                    {requested && (
                      <p className="truncate text-xs text-muted-foreground" title={requested}>
                        Requested · <bdi>{requested}</bdi>
                      </p>
                    )}
                    {reported && (
                      <p className="truncate text-xs text-muted-foreground" title={reported}>
                        Reported · <bdi>{reported}</bdi>
                      </p>
                    )}
                  </div>
                  <div className="relative flex flex-wrap items-center justify-end ml-auto lg:order-last">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit tags for ${name} (${shortId})`}
                      aria-haspopup="dialog"
                      onClick={(event) => setEdit({ session, name, trigger: event.currentTarget })}
                      className="min-h-11 gap-1 px-2 text-xs scroll-mb-36"
                    >
                      <Tags className="h-4 w-4" aria-hidden="true" />
                      Tags
                    </Button>
                    <SessionRowActions
                      session={session}
                      onStatusChange={updateSessionStatus}
                      onKeep={setSessionKept}
                      onDelete={deleteSession}
                    />
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 lg:contents">
                    <ProviderBadge
                      provider={session.provider}
                      compact
                      className="justify-self-start"
                    />
                    <Badge
                      variant={sessionVariant(session)}
                      className="justify-self-start [overflow-wrap:anywhere]"
                    >
                      {sessionLabel(session)}
                    </Badge>
                    <div className={unreadCount ? "" : "hidden lg:block"}>
                      {unreadCount ? (
                        <Badge variant="warning" className="font-mono">
                          {unreadCount > 99 ? "99+" : unreadCount}
                          <span className="ml-1 lg:sr-only">unread</span>
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          0<span className="sr-only"> unread</span>
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-muted-foreground">
                      <span className="sr-only">ID </span>
                      {shortId}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <span className="sr-only">Created </span>
                      {formatRelativeTime(session.createdAt)}
                    </span>
                  </div>
                  {Boolean(session.tags?.length) && (
                    <div className="flex w-full flex-wrap gap-x-1.5 gap-y-1 lg:col-span-full lg:row-start-2">
                      {session.tags?.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          aria-label={`Filter by tag ${tag}`}
                          aria-pressed={query.tag === tag}
                          onClick={() =>
                            changeFilters({ ...query, tag: query.tag === tag ? "" : tag })
                          }
                          className="relative min-w-11 min-h-11 sm:min-h-7 max-w-full rounded-md border border-border bg-muted/70 px-2 py-1 text-xs text-foreground hover:border-primary aria-pressed:border-primary aria-pressed:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]"
                        >
                          <bdi>{tag}</bdi>
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {sessions.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 items-center justify-between">
          <output aria-live="polite" className="text-xs text-muted-foreground">
            {!loading &&
              (filteredSessions.length > 1
                ? `${start + 1}–${start + paginatedSessions.length} of ${filteredSessions.length} sessions`
                : filteredSessions.length
                  ? "1 session"
                  : "0 sessions")}
            {filteredSessions.length !== sessions.length && ` (${sessions.length} total)`}
          </output>
          {totalPages > 1 && (
            <nav aria-label="Session pages" className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Previous page"
                onClick={() => setCurrentPage(safePage - 1)}
                disabled={safePage <= 1}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Page
                <select
                  className="min-h-11 min-w-11 rounded-md border border-border bg-background px-2 text-base text-foreground sm:text-sm"
                  value={safePage}
                  onChange={(event) => setCurrentPage(Number(event.target.value))}
                >
                  {Array.from({ length: totalPages }, (_, index) => index + 1).map((page) => (
                    <option key={page} value={page}>
                      {page}
                    </option>
                  ))}
                </select>
                of {totalPages}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Next page"
                onClick={() => setCurrentPage(safePage + 1)}
                disabled={safePage >= totalPages}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
}
