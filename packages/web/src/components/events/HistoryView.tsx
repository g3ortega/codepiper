import {
  HISTORY_ROLES,
  type HistoryEntry,
  type HistoryQuery,
  historyNeedle,
  MAX_HISTORY_QUERY_LENGTH,
} from "@codepiper/core/src/history";
import { ChevronDown, ChevronUp, RefreshCw, Search, Square, X } from "lucide-react";
import {
  memo,
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Cursor, Direction } from "@/hooks/historyWindow";
import { useDialogShortcut } from "@/hooks/useDialogShortcut";
import { useHistoryPages } from "@/hooks/useHistoryPages";
import { api } from "@/lib/api";
import { holdPlace, type ReadingPlace, restorePlace } from "@/lib/readingPlace";
import { cn } from "@/lib/utils";

// Claude Code sessions store events of these two kinds only.
const SOURCES = ["hook", "transcript"] as const;

interface HistoryProps {
  sessionId: string;
  view: HistoryQuery["view"];
}

export function HistoryView({ sessionId, view }: HistoryProps) {
  const [params, setParams] = useSearchParams();
  return (
    <HistorySearch
      sessionId={sessionId}
      view={view}
      selected={Number(params.get("entry")) || undefined}
      select={(id) => {
        if (id) setParams({ entry: String(id) });
        else setParams({}, { replace: true });
      }}
    />
  );
}

export function FindInConversation({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<number>();
  useDialogShortcut("f", open, () => setOpen(true));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) select(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className="h-11 min-w-11 gap-1.5 px-2 text-xs"
          aria-label="Find in conversation"
          aria-keyshortcuts="Control+F Meta+F"
          title="Find in conversation (Ctrl+F or ⌘+F)"
        >
          <Search aria-hidden className="size-4" />
          <span className="hidden sm:inline">Find</span>
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent className="relative !flex max-h-[94dvh] !max-w-3xl flex-col !gap-0 overflow-y-auto !p-0">
          <DialogHeader className="shrink-0 p-[16px] pr-[60px] text-left [overflow-wrap:anywhere]">
            <DialogTitle>Find in conversation</DialogTitle>
            <DialogDescription className="sr-only sm:not-sr-only">
              Search all saved messages, including earlier pages.
            </DialogDescription>
          </DialogHeader>
          <HistorySearch
            sessionId={sessionId}
            view="logs"
            selected={selected}
            select={select}
            searchOnly
          />
          <DialogClose asChild>
            <Button
              aria-label="Close"
              className="absolute right-[8px] top-[8px] !size-[44px] !p-0"
              variant="ghost"
            >
              <X aria-hidden className="size-[20px]" />
            </Button>
          </DialogClose>
        </DialogContent>
      )}
    </Dialog>
  );
}

function HistorySearch({
  sessionId,
  view,
  selected,
  select,
  searchOnly,
}: HistoryProps & {
  selected?: number;
  select: (id?: number) => void;
  searchOnly?: boolean;
}) {
  const logs = view === "logs";
  const name = logs ? "messages" : "events";
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState<HistoryQuery>({ view });
  const input = useRef<HTMLInputElement>(null);
  const move = useRef<MoveResult>(null);
  const previous = useRef<HTMLButtonElement>(null);
  const searching = !!(query.q || query.role || query.source);
  const apply = (filter?: string) => {
    const q = draft.trim() || undefined;
    const role = HISTORY_ROLES.find((value) => value === filter);
    const source = SOURCES.find((value) => value === filter);
    setQuery({ view, q, role, source });
  };

  return (
    <div
      className={cn(
        "mx-auto flex min-h-0 w-full max-w-4xl shrink-0 flex-col",
        searchOnly ? searching && "h-[clamp(22rem,72dvh,36rem)]" : "h-full"
      )}
    >
      <form
        className="flex flex-wrap gap-2 border-b bg-background p-3 sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply(query.role ?? query.source);
        }}
      >
        <div className="relative min-w-0 grow basis-64">
          <Search aria-hidden className="absolute left-3 top-3.5 size-4 text-muted-foreground" />
          <Input
            ref={input}
            type="search"
            autoComplete="off"
            value={draft}
            maxLength={MAX_HISTORY_QUERY_LENGTH}
            aria-label={`Search ${name}`}
            placeholder={logs ? "Search this conversation" : "Find an event or payload"}
            className="h-11 pl-9 text-base sm:text-sm"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.nativeEvent.isComposing ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                draft.trim() !== query.q ||
                !move.current
              )
                return;
              event.preventDefault();
              move.current(event.shiftKey ? -1 : 1);
            }}
          />
        </div>
        <select
          className="h-11 min-w-0 grow rounded-md border bg-background px-3 text-sm sm:grow-0"
          aria-label={logs ? "Message role" : "Event source"}
          value={query.role ?? query.source ?? ""}
          onChange={(event) => apply(event.target.value)}
        >
          <option value="">{logs ? "All roles" : "All sources"}</option>
          {(logs ? HISTORY_ROLES : SOURCES).map((value) => (
            <option key={value} value={value}>
              {value === "tool" ? "tool output" : value}
            </option>
          ))}
        </select>
        <Button type="submit" className="h-11">
          Search
        </Button>
      </form>
      {(!searchOnly || searching) && (
        <HistoryList
          key={JSON.stringify(query)}
          sessionId={sessionId}
          query={query}
          move={move}
          asleep={!!selected}
          onClear={
            searching
              ? () => {
                  setDraft("");
                  setQuery({ view });
                  input.current?.focus();
                }
              : undefined
          }
          onContext={(id, trigger) => {
            previous.current = trigger;
            select(id);
          }}
        />
      )}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) select();
        }}
      >
        {selected && (
          <DialogContent
            className="h-[90dvh] !max-w-3xl grid-cols-1 grid-rows-[auto_minmax(10rem,1fr)] !gap-1 overflow-y-auto !p-0"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              previous.current?.focus();
            }}
          >
            <DialogHeader className="flex-row flex-wrap items-center justify-between gap-2 px-[16px] pt-3 [overflow-wrap:anywhere]">
              <div className="text-left">
                <DialogTitle>
                  {logs ? "Message" : "Event"} #{selected}
                </DialogTitle>
                <DialogDescription>Nearby entries without filters, newest first.</DialogDescription>
              </div>
              <DialogClose asChild>
                <Button variant="outline" className="h-11">
                  Back to results
                </Button>
              </DialogClose>
            </DialogHeader>
            <HistoryList sessionId={sessionId} query={{ view }} anchor={selected} />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

type MoveResult = (step: -1 | 1) => void;

interface ListProps {
  sessionId: string;
  query: HistoryQuery;
  move?: Ref<MoveResult>;
  asleep?: boolean;
  anchor?: number;
  onClear?: () => void;
  onContext?: (id: number, trigger: HTMLButtonElement) => void;
}

function HistoryList({ sessionId, query, move, asleep, anchor, onClear, onContext }: ListProps) {
  const { view, q, role, source } = query;
  const [following, setFollowing] = useState(true);
  const element = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLElement>(null);
  const positioned = useRef(false);
  const place = useRef<ReadingPlace>(null);
  const live = !(asleep || anchor || onClear) && following;
  const read = useCallback(
    (cursor: Cursor, signal: AbortSignal) => {
      const around = cursor.before === undefined && cursor.after === undefined ? anchor : undefined;
      return api.getHistory(sessionId, { view, q, role, source, around, ...cursor }, signal);
    },
    [view, q, role, source, anchor, sessionId]
  );
  const { page, request, readingOn, failed, load, stop } = useHistoryPages(read, live);
  const entries = page?.entries ?? [];
  const name = view === "logs" ? "messages" : "events";
  const remaining = !!(page?.older || page?.newer);
  const searched = page && `${page.scanned.toLocaleString()} events searched`;
  const match = useMemo(() => (q ? historyNeedle(q, view === "events") : undefined), [q, view]);
  const [picked, setPicked] = useState<number>();
  const position =
    q && entries.length > 1
      ? Math.max(
          0,
          entries.findIndex((row) => row.id === picked)
        )
      : -1;
  const stepResult: MoveResult = (step) => {
    if (position < 0) return;
    const next = entries[(position + step + entries.length) % entries.length];
    if (!next) return;
    setPicked(next.id);
    element.current?.querySelector(`[data-row="${next.id}"]`)?.scrollIntoView({ block: "center" });
  };
  useImperativeHandle(move, () => stepResult);

  const loadMore = (direction: Direction) => {
    if (direction === "older") place.current = holdPlace(element.current, "last");
    if (direction === "newer") place.current = holdPlace(element.current, "first");
    load(direction);
  };

  useLayoutEffect(() => {
    if (!page) return;
    if (element.current && place.current) {
      restorePlace(element.current, place.current);
      if (!request) place.current = null;
    }
    if (positioned.current || !target.current) return;
    target.current.scrollIntoView({ block: "center" });
    positioned.current = true;
  }, [page, request]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!anchor && (
        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-[4px] px-3 text-xs text-muted-foreground sm:gap-3 sm:px-4">
          {onClear ? (
            <>
              {position >= 0 ? (
                <>
                  <span className="min-w-[3em] flex-1 truncate tabular-nums" aria-live="polite">
                    {position + 1} / {entries.length}
                    <span className="hidden sm:inline"> shown for “{q}”</span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="!size-[44px] !p-0"
                    aria-label="Previous result"
                    title="Previous result (Shift+Enter)"
                    onClick={() => stepResult(-1)}
                  >
                    <ChevronUp aria-hidden className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="!size-[44px] !p-0"
                    aria-label="Next result"
                    title="Next result (Enter)"
                    onClick={() => stepResult(1)}
                  >
                    <ChevronDown aria-hidden className="size-4" />
                  </Button>
                </>
              ) : (
                <span className="min-w-0 flex-auto truncate sm:flex-1">
                  {entries.length} shown{q && <span className="hidden sm:inline"> for “{q}”</span>}
                </span>
              )}
              <Button type="button" variant="link" className="h-11 !px-[4px]" onClick={onClear}>
                Clear filters
              </Button>
            </>
          ) : (
            <span className="flex flex-1 items-center gap-1.5">
              <span
                className={cn(
                  "size-2 rounded-full",
                  live && !failed && !page?.newer ? "bg-primary" : "bg-muted-foreground"
                )}
              />
              {failed
                ? "Updates paused"
                : live && !page?.newer
                  ? "Following latest"
                  : "Reading earlier entries"}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-11 min-w-[44px] gap-1.5 !px-[4px] text-xs"
            disabled={!!request}
            onClick={() => {
              if (element.current) element.current.scrollTop = 0;
              load("first");
            }}
          >
            <RefreshCw aria-hidden className="size-3.5" />
            <span className={position >= 0 ? "sr-only sm:not-sr-only" : undefined}>
              {following && !page?.newer ? "Refresh" : "Latest"}
            </span>
          </Button>
        </div>
      )}
      {failed && (
        <div
          role="alert"
          className="mx-3 flex items-center justify-between gap-2 rounded-md bg-muted px-3 text-sm"
        >
          {anchor && !page
            ? "Couldn’t open this entry. It may be deleted, or the daemon cannot be reached."
            : `Couldn’t load ${name}. Check the daemon connection.`}
          <Button type="button" variant="link" className="h-11" onClick={() => loadMore(failed)}>
            Retry
          </Button>
        </div>
      )}
      <div
        ref={element}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 pb-5 [overflow-anchor:none] sm:px-4"
        onScroll={(event) => setFollowing(event.currentTarget.scrollTop < 10)}
      >
        {page?.newer != null && (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2"
            disabled={!!request}
            onClick={() => loadMore("newer")}
          >
            <ChevronUp aria-hidden className="size-4" />
            Load newer
          </Button>
        )}
        {!(entries.length || failed) && (
          <div role="status" className="py-6 text-center text-sm text-muted-foreground">
            {request
              ? onClear && searched
                ? `Searching… ${searched} so far.`
                : "Loading history…"
              : remaining
                ? onClear
                  ? `No match yet, ${searched}.`
                  : `No ${name} in this part of the session.`
                : onClear
                  ? `No matching ${name}.`
                  : `No ${name} yet.`}
          </div>
        )}
        {entries.map((entry) => (
          <article
            key={entry.id}
            data-row={entry.id}
            aria-current={entry.id === entries[position]?.id || undefined}
            ref={entry.id === anchor ? target : undefined}
            className={cn(
              "min-w-0 rounded-lg border px-3 text-sm [overflow-wrap:anywhere]",
              entry.id === anchor || entry.id === entries[position]?.id
                ? "border-primary bg-primary/5"
                : "bg-card"
            )}
          >
            <HistoryCard
              sessionId={sessionId}
              entry={entry}
              logs={view === "logs"}
              match={match}
              focus={entry.id === anchor}
            />
            {onContext && !!onClear && (
              <Button
                type="button"
                variant="link"
                className="h-11 px-0 text-xs"
                onClick={(event) => onContext(entry.id, event.currentTarget)}
              >
                Show in context
              </Button>
            )}
          </article>
        ))}
        {page?.older != null && (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2"
            disabled={!!request && !readingOn}
            onClick={readingOn ? stop : () => loadMore("older")}
          >
            {readingOn ? (
              <Square aria-hidden className="size-4" />
            ) : (
              <ChevronDown aria-hidden className="size-4" />
            )}
            {readingOn ? `Stop, ${searched}` : onClear ? "Search earlier" : "Load older"}
          </Button>
        )}
      </div>
    </div>
  );
}

function Highlight({ text, match }: { text: string; match?: RegExp }) {
  if (!match) return text;
  const letters = text.normalize("NFD");
  const found = match.exec(letters);
  if (!found) return text;
  return (
    <>
      {letters.slice(0, found.index).normalize("NFC")}
      <mark className="rounded-sm bg-amber-200 text-slate-950">{found[0].normalize("NFC")}</mark>
      {letters.slice(found.index + found[0].length).normalize("NFC")}
    </>
  );
}

const HistoryCard = memo(function HistoryCard({
  sessionId,
  entry,
  logs,
  match,
  focus,
}: {
  sessionId: string;
  entry: HistoryEntry;
  logs: boolean;
  match?: RegExp;
  focus: boolean;
}) {
  const header = (
    <span className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 text-xs text-muted-foreground">
      {!logs && <span>{entry.source}</span>}
      <strong
        className={cn(
          "text-foreground",
          entry.role === "assistant" && "text-violet-700 dark:text-violet-300",
          entry.role === "user" && "text-cyan-700 dark:text-cyan-300"
        )}
      >
        {logs ? (entry.role ?? entry.type) : <Highlight text={entry.type} match={match} />}
      </strong>
      {entry.model && <code>{entry.model}</code>}
      <time className="ml-auto" dateTime={entry.timestamp} title={entry.timestamp}>
        {new Date(entry.timestamp).toLocaleString(undefined, {
          dateStyle: "short",
          timeStyle: "medium",
        })}
      </time>
      <Link
        to={`/sessions/${sessionId}/${logs ? "logs" : "events"}?entry=${entry.id}`}
        aria-label={`Link to entry ${entry.id}`}
        className="font-mono hover:underline"
      >
        #{entry.id}
      </Link>
    </span>
  );
  const body = (
    <>
      <pre className="whitespace-pre-wrap pb-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] sm:text-sm">
        {entry.clippedStart && "…"}
        <Highlight text={entry.text} match={match} />
        {entry.clippedEnd && "…"}
      </pre>
      {entry.tokens && (
        <div className="pb-2 text-xs text-muted-foreground">
          {entry.tokens.prompt} input
          {entry.tokens.cached && ` · ${entry.tokens.cached} cached`} · {entry.tokens.completion}{" "}
          output tokens
        </div>
      )}
    </>
  );
  if (logs)
    return (
      <>
        {header}
        {body}
      </>
    );
  return (
    <details className="group" open={focus || !!match}>
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 [&>span]:flex-1">
        <ChevronDown aria-hidden className="size-4 shrink-0 -rotate-90 group-open:rotate-0" />
        {header}
      </summary>
      {body}
    </details>
  );
});
