import { modelLabel, reportedModel, requestedModel } from "@codepiper/core/src/launchModel";
import {
  isWaiting,
  MAX_SESSION_QUERY_LENGTH,
  sessionProject,
} from "@codepiper/core/src/sessionLibrary";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowRight, GitBranch, GitFork, Pin, Search, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ProjectFilter } from "@/components/sessions/ProjectFilter";
import { ProviderLogo } from "@/components/sessions/ProviderLogo";
import { getProviderInfo, supportsSessionHistoryViews } from "@/lib/providerCapabilities";
import { cn, isActiveSession } from "@/lib/utils";
import type { Session } from "@/types/api";
import { useSessionNavigation } from "./SessionNavigation";
import { matchSessionTerms, sessionLabel, sessionPath } from "./sessionOrder";

const PAGE_SIZE = 40;

function switchPath(session: Session, review = false) {
  if (review) return sessionPath(session, "git");
  const logs =
    !isActiveSession(session) &&
    supportsSessionHistoryViews(getProviderInfo(session.provider).capabilities);
  return sessionPath(session, logs ? "logs" : "terminal");
}

const focus = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const action = cn(
  focus,
  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg px-[12px] text-sm font-medium hover:bg-accent"
);

export function SessionSwitcherButton({ mobile = false }: { mobile?: boolean }) {
  const { showSwitcher, open, waiting } = useSessionNavigation();
  return (
    <button
      type="button"
      aria-label="Switch sessions"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-keyshortcuts="Control+K Meta+K"
      aria-description={mobile && waiting.length > 0 ? `${waiting.length} waiting` : undefined}
      data-switcher-trigger=""
      onClick={(event) => showSwitcher(event.currentTarget)}
      className={cn(
        focus,
        "inline-flex items-center gap-[8px] rounded-lg border border-border bg-card px-[10px] text-sm font-medium transition-colors hover:bg-accent",
        mobile ? "min-h-[44px] shrink-0" : "h-9 w-full max-w-xs"
      )}
    >
      <Search aria-hidden="true" className="size-[16px] shrink-0 text-muted-foreground" />
      {mobile ? "Switch" : "Switch sessions"}
      {mobile ? (
        waiting.length > 0 && (
          <span className="text-amber-800 dark:text-amber-300">{waiting.length}</span>
        )
      ) : (
        <kbd className="ml-auto rounded border bg-muted/60 px-1.5 text-[11px] text-muted-foreground">
          {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
        </kbd>
      )}
    </button>
  );
}

export function WaitingJump() {
  const { next, waiting, names, error } = useSessionNavigation();
  if (error || !next) return null;
  return (
    <Link
      to={sessionPath(next)}
      aria-label={`${waiting.length} waiting. Open next waiting session, ${names.get(next.id)}`}
      title={`Open ${names.get(next.id)} · ${sessionLabel(next)}`}
      className={cn(
        focus,
        "inline-flex min-h-[44px] shrink-0 items-center gap-[4px] rounded-lg bg-amber-500/10 px-[8px] text-sm font-medium text-amber-800 hover:bg-amber-500/20 sm:gap-[6px] sm:px-[10px] md:min-h-9 dark:text-amber-300"
      )}
    >
      <span className="font-mono">{waiting.length}</span>
      waiting
      <ArrowRight className="size-[16px]" aria-hidden="true" />
    </Link>
  );
}

function SessionResult({ session, heading }: { session: Session; heading?: string }) {
  const { currentId, names, pins, togglePin } = useSessionNavigation();
  const name = names.get(session.id);
  const label = `${name} (${session.id.slice(0, 8)})`;
  const pinned = pins.has(session.id);
  const provider = getProviderInfo(session.provider);
  const requested = modelLabel(requestedModel(session));
  const reported = modelLabel(reportedModel(session));
  const { root, branch, run } = sessionProject(session);
  const live = isActiveSession(session);
  return (
    <li>
      {heading && (
        <h3 className="px-[12px] pb-1 pt-3 text-xs font-semibold text-muted-foreground">
          {heading}
        </h3>
      )}
      <div className="flex items-center rounded-xl focus-within:bg-accent hover:bg-accent/60">
        <Link
          data-open-session={session.id}
          to={switchPath(session)}
          aria-current={currentId === session.id ? "page" : undefined}
          title={`${label} · ${session.cwd}`}
          className={cn(focus, "min-w-0 flex-1 rounded-lg px-[12px] py-[10px]")}
        >
          <span className="flex flex-wrap items-center gap-x-[10px]">
            <bdi className="truncate text-sm font-semibold">{name}</bdi>
            <span
              className={cn(
                "text-xs font-medium",
                isWaiting(session) ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"
              )}
            >
              {sessionLabel(session)}
            </span>
            {currentId === session.id && (
              <span className="text-xs font-medium text-primary">Current</span>
            )}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-[8px] text-xs text-muted-foreground">
            <span className="inline-flex max-w-full items-center gap-1">
              <ProviderLogo provider={session.provider} size={16} />
              <bdi className="truncate">{provider.label}</bdi>
            </span>
            {(reported || requested) && (
              <bdi
                className="truncate"
                title={reported ? `Reported · ${reported}` : `Requested · ${requested}`}
              >
                {reported || requested}
              </bdi>
            )}
            <span className="font-mono">{session.id.slice(0, 8)}</span>
            <bdi className="truncate">{root || session.cwd}</bdi>
            {branch && !name?.endsWith(` · ${branch}`) && <bdi className="truncate">{branch}</bdi>}
          </span>
          {Boolean(session.tags?.length) && (
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {session.tags?.map((tag) => (
                <bdi key={tag} className="mr-2">
                  #{tag}
                </bdi>
              ))}
            </span>
          )}
        </Link>
        <Link
          to={sessionPath(session, "git")}
          title="Open Git review"
          aria-label={`Git review for ${label}`}
          className={cn(
            focus,
            "inline-flex h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-lg text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
        >
          <GitBranch className="size-[17px]" aria-hidden="true" />
          <span className="hidden sm:inline">Git</span>
        </Link>
        {(live || pinned) && (
          <button
            type="button"
            aria-label={`${pinned ? "Unpin" : "Pin"} ${label}`}
            title={pinned ? "Unpin session" : "Pin session"}
            onClick={() => togglePin(session.id)}
            className={cn(
              focus,
              "grid size-[44px] shrink-0 place-items-center rounded-lg hover:bg-muted hover:text-foreground",
              pinned ? "text-primary" : "text-muted-foreground"
            )}
          >
            <Pin aria-hidden="true" className={cn("size-[17px]", pinned && "fill-current")} />
          </button>
        )}
      </div>
      {run && (
        <Link
          to={`/parallel?run=${encodeURIComponent(run.id)}`}
          className={cn(
            focus,
            "inline-flex min-h-[44px] max-w-full items-center gap-[6px] rounded-lg px-[12px] text-sm text-primary hover:bg-accent"
          )}
        >
          <GitFork aria-hidden="true" className="size-[16px] shrink-0" />
          <span className="shrink-0">Parallel run</span>
          <bdi className="truncate">{run.label}</bdi>
          <ArrowRight aria-hidden="true" className="size-[14px] shrink-0" />
        </Link>
      )}
    </li>
  );
}

function SwitcherPanel() {
  const { sessions, live, names, pins, recent, loading, error, refresh, temporary, opener } =
    useSessionNavigation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [includePast, setIncludePast] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const candidates = useMemo(() => {
    if (!includePast) return live;
    const past = sessions
      .filter((s) => !isActiveSession(s))
      .sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id)
      );
    return [...live, ...past];
  }, [includePast, live, sessions]);
  const matches = useMemo(
    () => (error ? [] : matchSessionTerms(candidates, names, query, project)),
    [error, candidates, names, query, project]
  );

  function resetResults() {
    setLimit(PAGE_SIZE);
    if (results.current) results.current.scrollTop = 0;
  }

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = () => {
      if (!overlay.current) return;
      overlay.current.style.height = `${viewport.height}px`;
      overlay.current.style.top = `${viewport.offsetTop}px`;
    };
    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    return () => {
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
    };
  }, []);

  function handleKeys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const inSearch = target === search.current;
    if (!(inSearch || results.current?.contains(target))) return;

    if (event.key === "Enter") {
      if (inSearch && matches[0]) {
        event.preventDefault();
        navigate(switchPath(matches[0], event.shiftKey));
      } else if (event.shiftKey && target.hasAttribute("data-open-session")) {
        event.preventDefault();
        const selected = matches.find((session) => session.id === target.dataset.openSession);
        if (selected) navigate(sessionPath(selected, "git"));
      }
      return;
    }
    if (!inSearch && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const row = target.closest("li");
      if (!row) return;
      const actions = Array.from(row.querySelectorAll<HTMLElement>("a[href], button:enabled"));
      const index = actions.indexOf(target);
      if (index < 0) return;
      event.preventDefault();
      actions[index + (event.key === "ArrowRight" ? 1 : -1)]?.focus();
      return;
    }
    if (!inSearch && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      const rows = results.current?.querySelectorAll<HTMLAnchorElement>("[data-open-session]");
      if (rows?.length) rows[event.key === "Home" ? 0 : rows.length - 1].focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const rows = results.current?.querySelectorAll<HTMLAnchorElement>("[data-open-session]");
    if (!rows?.length) return;
    const link = target.closest("li")?.querySelector<HTMLAnchorElement>("[data-open-session]");
    const current = link ? Array.from(rows).indexOf(link) : -1;
    const more = results.current?.querySelector<HTMLButtonElement>("[data-more-results]");
    if (event.key === "ArrowDown") {
      (target === more ? search.current : (rows[current + 1] ?? more ?? search.current))?.focus();
    } else {
      (current === -1 ? rows[rows.length - 1] : (rows[current - 1] ?? search.current))?.focus();
    }
  }

  function section(session: Session) {
    if (!isActiveSession(session)) return "Stopped or crashed";
    if (isWaiting(session)) return "Waiting for you";
    if (pins.has(session.id)) return "Pinned";
    if (recent.has(session.id)) return "Recently opened";
    return "Live sessions";
  }

  return (
    <Dialog.Portal>
      <Dialog.Overlay
        ref={overlay}
        className="fixed inset-x-0 top-0 z-[510] flex h-dvh items-center justify-center bg-background/80 p-[8px] backdrop-blur-sm"
      >
        <Dialog.Content
          data-session-switcher=""
          className="flex h-[min(39rem,100%)] w-full max-w-2xl flex-col overflow-y-auto rounded-2xl border bg-popover text-popover-foreground shadow-2xl outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (matchMedia("(pointer: coarse)").matches) {
              (event.currentTarget as HTMLElement).focus();
            } else {
              search.current?.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const original = opener.current;
            if (original === undefined) return;
            const fallback = Array.from(
              document.querySelectorAll<HTMLElement>("[data-switcher-trigger]")
            ).find((button) => button.getClientRects().length);
            (original?.isConnected && original.getClientRects().length
              ? original
              : fallback
            )?.focus({ preventScroll: true });
          }}
          onKeyDown={handleKeys}
        >
          <div className="shrink-0 border-b px-[12px] pb-[12px] sm:px-5">
            <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-[6px] py-[4px]">
              <Dialog.Title className="text-sm font-semibold sm:text-base">
                Switch sessions
              </Dialog.Title>
              <div className="ml-auto flex items-center gap-[4px]">
                <WaitingJump />
                <Dialog.Close
                  aria-label="Close switcher"
                  className={cn(
                    focus,
                    "grid size-[44px] shrink-0 place-items-center rounded-lg hover:bg-accent"
                  )}
                >
                  <X className="size-[18px]" aria-hidden="true" />
                </Dialog.Close>
              </div>
            </div>
            <Dialog.Description className="sr-only">
              Search by name, ID, project, branch, parallel run, provider, model or tag. Quote a
              phrase to keep words together. Use Up and Down between results, Left and Right between
              actions, Enter to open a session, or Shift and Enter for Git.
            </Dialog.Description>
            <div className="flex min-h-[46px] items-center gap-[8px] rounded-lg border bg-background px-[12px] focus-within:ring-2 focus-within:ring-ring">
              <Search className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                ref={search}
                type="text"
                inputMode="search"
                maxLength={MAX_SESSION_QUERY_LENGTH}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-label={includePast ? "Search all sessions" : "Search live sessions"}
                placeholder='Name, "phrase" or #tag'
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  resetResults();
                }}
                className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none placeholder:text-sm placeholder:text-muted-foreground sm:placeholder:text-base"
              />
              <span role="status" className="shrink-0 font-mono text-xs text-muted-foreground">
                {matches.length}
                <span className="sr-only">
                  {includePast ? " matching sessions" : " matching live sessions"}
                </span>
              </span>
            </div>
            {!error && (
              <div className="flex flex-wrap items-center gap-x-3 empty:hidden mt-2">
                <ProjectFilter
                  compact
                  sessions={candidates}
                  value={project}
                  onChange={(value) => {
                    setProject(value);
                    resetResults();
                  }}
                />
                {(includePast || sessions.length > live.length) && (
                  <label className="flex min-h-[44px] items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={includePast}
                      className="size-4 accent-primary"
                      onChange={(event) => {
                        setIncludePast(event.currentTarget.checked);
                        resetResults();
                      }}
                    />
                    Include past
                  </label>
                )}
              </div>
            )}
          </div>
          {temporary && (
            <p role="status" className="px-4 pt-2 text-sm">
              Browser storage unavailable. Pins and recent sessions last until you reload.
            </p>
          )}
          {error ? (
            <div role="alert" className="m-auto p-5 text-center text-sm">
              <p>Couldn’t load sessions.</p>
              <button type="button" onClick={() => void refresh()} className={action}>
                Try again
              </button>
            </div>
          ) : loading && !live.length ? (
            <p role="status" className="m-auto p-5 text-sm">
              Loading sessions…
            </p>
          ) : matches.length ? (
            <div
              ref={results}
              className="min-h-[92px] flex-1 overflow-y-auto overscroll-contain px-[6px] pb-2 sm:px-3"
            >
              <ul aria-label={includePast ? "All sessions" : "Live sessions"}>
                {matches.slice(0, limit).map((session, index) => {
                  const group = section(session);
                  return (
                    <SessionResult
                      key={session.id}
                      session={session}
                      heading={
                        index > 0 && section(matches[index - 1]) === group ? undefined : group
                      }
                    />
                  );
                })}
              </ul>
              {matches.length > limit && (
                <button
                  type="button"
                  data-more-results=""
                  className={action}
                  onClick={() => {
                    setLimit(limit + PAGE_SIZE);
                    requestAnimationFrame(() =>
                      results.current
                        ?.querySelectorAll<HTMLAnchorElement>("[data-open-session]")
                        [limit]?.focus()
                    );
                  }}
                >
                  Show {Math.min(PAGE_SIZE, matches.length - limit)} more
                </button>
              )}
            </div>
          ) : (
            <div className="m-auto p-5 text-center text-sm">
              <p>
                {includePast
                  ? "No matching sessions"
                  : live.length
                    ? "No matching live sessions"
                    : "No live sessions"}
              </p>
              {query || project ? (
                <button
                  type="button"
                  className={action}
                  onClick={() => {
                    setQuery("");
                    setProject("");
                    resetResults();
                    search.current?.focus();
                  }}
                >
                  Clear search
                </button>
              ) : (
                <p className="mt-2 text-muted-foreground">
                  {sessions.length
                    ? "Choose Include past to revisit a session."
                    : "Open Sessions to start one."}
                </p>
              )}
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-1 border-t px-[6px] py-1">
            <Link to="/sessions" className={action}>
              All sessions
            </Link>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              ↑ ↓ Sessions · ← → Actions · Enter Open · Shift Enter Git
            </span>
            <Link to="/parallel" className={action}>
              <GitFork className="size-[16px]" aria-hidden="true" />
              Parallel sessions
            </Link>
          </div>
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  );
}

export function SessionSwitcher() {
  const { open, setOpen, showSwitcher } = useSessionNavigation();
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (
        open ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, .xterm, .monaco-editor"))
      )
        return;
      if (
        document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu'], dialog[open]")
      )
        return;
      event.preventDefault();
      showSwitcher(target instanceof HTMLElement && target !== document.body ? target : null);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open, showSwitcher]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {open && <SwitcherPanel />}
    </Dialog.Root>
  );
}
