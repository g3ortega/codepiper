import type { LaunchModel } from "@codepiper/core/src/launchModel";
import {
  ArrowLeft,
  Bell,
  Check,
  Circle,
  GitBranch,
  OctagonX,
  Pencil,
  Play,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { isActiveSession } from "@/lib/utils";
import { HistoryView } from "../components/events/HistoryView";
import { GitView } from "../components/git/GitView";
import { reviewIdentity } from "../components/git/reviewDraft";
import { useGitStatus } from "../components/git/useGitStatus";
import { useSessionNavigation } from "../components/layout/SessionNavigation";
import { sessionLabel, sessionVariant } from "../components/layout/sessionOrder";
import { ThemeMenuButton } from "../components/layout/ThemePicker";
import { SessionPoliciesView } from "../components/policies/SessionPoliciesView";
import { CreateSessionDialog } from "../components/sessions/CreateSessionDialog";
import { SessionModel } from "../components/sessions/SessionModel";
import { TerminalView } from "../components/terminal/TerminalView";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { useNotifications } from "../contexts/NotificationContext";
import { ApiError, api } from "../lib/api";
import {
  canResumeProviderSession,
  DEFAULT_SESSION_DETAIL_TABS,
  FALLBACK_PROVIDER_OPTIONS,
  getProviderInfo,
  getSessionDetailTabsForProvider,
  type SessionDetailTab,
  supportsSessionHistoryViews,
} from "../lib/providerCapabilities";
import {
  defaultSessionName,
  getSessionCustomName,
  getSessionDisplayName,
} from "../lib/sessionPresentation";
import { cn, formatRelativeTime, truncate } from "../lib/utils";
import type { ProviderInfo, Session } from "../types/api";

const TAB_LABELS: Record<SessionDetailTab, string> = {
  terminal: "Terminal",
  git: "Git",
  policies: "Policies",
  logs: "Logs",
  events: "Events",
};

export function SessionDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <SessionDetail key={id} />;
}

function SessionDetail() {
  const { id, tab } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const { names: sessionDisplayNames, refresh: refreshSessions } = useSessionNavigation();
  const { counts } = useNotifications();
  const [session, setSession] = useState<Session | null>(null);
  const branch = useGitStatus(id ?? "", !!id).status?.branch;
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string>();
  const retrySession = useRef<(() => Promise<void>) | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [reopening, setReopening] = useState<"resume" | "recover">();
  const actionInFlight = useRef(false);
  const [restarts, setRestarts] = useState(0);
  const [ending, setEnding] = useState(false);
  const sessionRevision = useRef(0);
  const [providerOptions, setProviderOptions] = useState<ProviderInfo[]>([
    ...FALLBACK_PROVIDER_OPTIONS,
  ]);

  const availableTabs = useMemo<readonly SessionDetailTab[]>(
    () =>
      session
        ? getSessionDetailTabsForProvider(session.provider, providerOptions)
        : DEFAULT_SESSION_DETAIL_TABS,
    [providerOptions, session]
  );
  const supportsConversationView = useMemo(() => {
    if (!session) {
      return true;
    }
    return supportsSessionHistoryViews(
      getProviderInfo(session.provider, providerOptions).capabilities
    );
  }, [providerOptions, session]);
  const activeTab: SessionDetailTab =
    tab && availableTabs.includes(tab as SessionDetailTab)
      ? (tab as SessionDetailTab)
      : (availableTabs[0] ?? "terminal");
  const sessionCustomName = useMemo(
    () => (session ? getSessionCustomName(session) : null),
    [session]
  );
  const sessionDisplayName = useMemo(() => {
    if (!session) {
      return "";
    }
    return getSessionDisplayName(session, sessionDisplayNames);
  }, [session, sessionDisplayNames]);

  useEffect(() => {
    let cancelled = false;

    void api
      .getProviders()
      .then((response) => {
        if (cancelled || response.providers.length === 0) {
          return;
        }
        setProviderOptions(response.providers);
      })
      .catch(() => {
        // Keep fallback provider capabilities when providers route is unavailable.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Keep session route synchronized with capability-aware tabs.
  useEffect(() => {
    if (!id) {
      return;
    }
    if (!tab || tab !== activeTab) {
      navigate(`/sessions/${id}/${activeTab}`, { replace: true });
    }
  }, [activeTab, id, navigate, tab]);

  const handleTabChange = useCallback(
    (value: string) => {
      navigate(`/sessions/${id}/${value}`, { replace: true });
    },
    [id, navigate]
  );

  useEffect(() => {
    if (!id) return;

    let cancelled = false;
    let missing = false;
    let pendingSession: AbortController | undefined;
    const fetchSession = async () => {
      if (actionInFlight.current || pendingSession) return;
      const revision = sessionRevision.current;
      const request = new AbortController();
      pendingSession = request;
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        const response = await api.getSession(id, request.signal);
        if (cancelled || revision !== sessionRevision.current) return;
        if (response.session?.id !== id) throw new Error("Unexpected session");
        missing = false;
        setSession(response.session);
        setReadError(undefined);
      } catch (err) {
        if (cancelled || revision !== sessionRevision.current) return;
        if (err instanceof ApiError && err.status === 404) {
          // Retention runs do not send a deletion event. Close stale actions now
          // and let the refreshed list confirm which review to discard.
          setSession(null);
          setReadError("Session not found. Its history may have expired.");
          if (!missing) void refreshSessions();
          missing = true;
        } else {
          setReadError("Couldn’t check this session. Check the daemon and try again.");
        }
      } finally {
        clearTimeout(timeout);
        pendingSession = undefined;
        if (!cancelled && revision === sessionRevision.current) setLoading(false);
      }
    };

    retrySession.current = fetchSession;
    void fetchSession();
    const interval = setInterval(fetchSession, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
      retrySession.current = null;
      pendingSession?.abort();
    };
  }, [id, refreshSessions]);

  useEffect(() => {
    if (!id) return;

    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleMarkRead = () => {
      if (document.visibilityState !== "visible") {
        return;
      }

      if (timer) {
        clearTimeout(timer);
      }

      timer = setTimeout(() => {
        void api.markNotificationsRead({ sessionId: id, readSource: "open_session" }).catch(() => {
          // Best-effort path; keep UX non-blocking.
        });
      }, 1200);
    };

    scheduleMarkRead();

    const handleFocus = () => {
      scheduleMarkRead();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        scheduleMarkRead();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      if (timer) {
        clearTimeout(timer);
      }
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [id]);

  useEffect(() => {
    if (renaming) {
      return;
    }
    setNameDraft(sessionCustomName ?? "");
  }, [renaming, sessionCustomName]);

  const endSession = async (action: "stop" | "kill") => {
    if (!id || actionInFlight.current) return;
    actionInFlight.current = true;
    sessionRevision.current++;
    setEnding(true);
    try {
      if (action === "stop") await api.stopSession(id);
      else await api.killSession(id);
      toast.success(action === "stop" ? "Session stopped" : "Session killed");
      setSession((previous) => previous && { ...previous, status: "STOPPED" });
      void refreshSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to ${action} session`);
    } finally {
      actionInFlight.current = false;
      setEnding(false);
    }
  };
  const handleStop = () => void endSession("stop");
  const handleKill = () => void endSession("kill");

  const reopen = async (
    action: "resume" | "recover",
    options?: LaunchModel & { restart?: boolean }
  ) => {
    if (!id || actionInFlight.current) return false;
    actionInFlight.current = true;
    sessionRevision.current++;
    setReopening(action);
    try {
      const response = await (action === "resume"
        ? api.resumeSession(id, options)
        : api.recoverSession(id));
      toast.success(
        options?.restart
          ? "Session restarted"
          : action === "resume"
            ? "Session resumed"
            : "Session recovered"
      );
      setSession(response.session);
      if (options?.restart) setRestarts((count) => count + 1);
      void refreshSessions();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to ${action} session`);
      return false;
    } finally {
      actionInFlight.current = false;
      setReopening(undefined);
    }
  };
  const handleResume = () => void reopen("resume");
  const handleRecover = () => void reopen("recover");

  const handleStartRename = useCallback(() => {
    if (!session) return;
    setNameDraft(sessionCustomName ?? "");
    setRenaming(true);
  }, [session, sessionCustomName]);

  const handleCancelRename = useCallback(() => {
    setNameDraft(sessionCustomName ?? "");
    setRenaming(false);
  }, [sessionCustomName]);

  const handleSaveRename = useCallback(async () => {
    if (!(session && id) || savingName) {
      return;
    }

    const nextName = nameDraft.trim();
    setSavingName(true);
    try {
      const response = await api.updateSessionName(id, {
        name: nextName.length > 0 ? nextName : null,
      });
      sessionRevision.current++;
      setSession(
        (current) =>
          current && {
            ...current,
            metadata: { ...current.metadata, ui: response.session.metadata?.ui },
          }
      );
      setRenaming(false);
      await refreshSessions();
      toast.success(nextName.length > 0 ? "Session name updated" : "Session name reset");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update session name");
    } finally {
      setSavingName(false);
    }
  }, [id, nameDraft, refreshSessions, savingName, session]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="flex items-center gap-3 text-muted-foreground">
          <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
          <span className="text-sm">Loading session...</span>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="p-4 text-center">
          <p role="status" className="text-muted-foreground mb-3">
            {readError}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                setLoading(true);
                void retrySession.current?.();
              }}
            >
              Retry session
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => navigate("/sessions")}
            >
              Back to sessions
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const reviewing = activeTab === "git";
  const scrollHeader = reviewing || activeTab === "logs" || activeTab === "events";
  const canResume = canResumeProviderSession(session, providerOptions);
  const canRecover = session.status === "STOPPED" || session.status === "CRASHED";
  const isActive = isActiveSession(session);
  const sessionUnreadCount = counts.bySession[session.id] ?? 0;

  return (
    <div
      className={
        scrollHeader
          ? "grid min-h-full grid-cols-1 grid-rows-[auto_minmax(25rem,1fr)]"
          : "flex flex-col h-full"
      }
    >
      <div className="border-b border-border px-[12px] md:px-6 pb-1 md:py-5 pt-safe md:pt-5 bg-gradient-to-b from-primary/10 via-primary/[0.04] to-transparent">
        <div
          className={cn(
            "flex items-center gap-x-[4px] max-md:flex-wrap md:items-start md:justify-between md:gap-2",
            reviewing && "md:flex-wrap"
          )}
        >
          <div className="contents min-w-0 md:block">
            <div className="contents md:mb-2 md:flex md:flex-wrap md:items-center md:gap-3">
              <div className="flex min-w-0 flex-[1_0_min(100%,9rem)] items-center gap-[2px] md:contents">
                <button
                  type="button"
                  onClick={() => navigate("/sessions")}
                  aria-label="Sessions"
                  className="flex shrink-0 items-center justify-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground max-md:-ml-[8px] max-md:size-[44px]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span className="hidden md:inline">Sessions</span>
                </button>
                <span className="text-muted-foreground/30 hidden md:inline">/</span>
                {renaming ? (
                  <div className="flex min-w-0 items-center gap-1.5 max-md:flex-1">
                    <Input
                      aria-label="Session name"
                      value={nameDraft}
                      onChange={(event) => setNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleSaveRename();
                        }
                        if (event.key === "Escape") {
                          event.preventDefault();
                          handleCancelRename();
                        }
                      }}
                      disabled={savingName}
                      placeholder={defaultSessionName(session)}
                      className="h-10 min-w-0 flex-1 text-base md:h-8 md:w-[250px] md:flex-none md:text-sm"
                      maxLength={80}
                      autoFocus
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="max-md:size-[44px] md:size-8"
                      aria-label="Save session name"
                      onClick={() => void handleSaveRename()}
                      disabled={savingName}
                    >
                      <Check className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="max-md:size-[44px] md:size-8"
                      aria-label="Cancel rename"
                      onClick={handleCancelRename}
                      disabled={savingName}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-[2px] min-w-0 md:gap-1.5">
                    <h1
                      className="truncate text-base font-semibold md:max-w-[360px] md:text-lg"
                      title={sessionDisplayName}
                    >
                      {sessionDisplayName}
                    </h1>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="shrink-0 text-muted-foreground hover:text-foreground max-md:size-[44px] md:size-7"
                      onClick={handleStartRename}
                      aria-label="Rename session"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 max-md:order-last max-md:w-full md:contents">
                <Badge
                  variant="outline"
                  className="shrink-0 font-mono text-[10px] max-md:order-last max-md:ml-auto"
                >
                  {truncate(session.id, 8)}
                </Badge>
                <SessionModel
                  session={session}
                  provider={getProviderInfo(session.provider, providerOptions)}
                  busy={!!reopening || ending}
                  reopen={(choice) => reopen("resume", { ...choice, restart: isActive })}
                />
                <Badge variant={sessionVariant(session)} className="shrink-0">
                  {isActive && <Circle className="h-1.5 w-1.5 fill-current mr-1.5 pulse-live" />}
                  {sessionLabel(session)}
                </Badge>
                {readError && (
                  <span role="status" className="text-xs text-amber-800 dark:text-amber-300">
                    Last known status. {readError}
                  </span>
                )}
                {sessionUnreadCount > 0 && (
                  <Badge variant="warning" className="shrink-0">
                    <Bell className="h-3 w-3 mr-1" />
                    {sessionUnreadCount > 99 ? "99+" : sessionUnreadCount} unread
                  </Badge>
                )}
              </div>
            </div>
            <div className="hidden md:flex items-center gap-2 text-sm text-muted-foreground flex-wrap">
              <span className="font-mono text-xs truncate">{session.cwd}</span>
              <span className="text-border">&middot;</span>
              <span>Created {formatRelativeTime(session.createdAt)}</span>
              {session.pid && (
                <>
                  <span className="text-border">&middot;</span>
                  <span className="font-mono text-xs">PID: {session.pid}</span>
                </>
              )}
              {branch && (
                <>
                  <span className="text-border">&middot;</span>
                  <span className="font-mono text-xs inline-flex items-center gap-1">
                    <GitBranch className="h-3 w-3" />
                    {branch}
                  </span>
                </>
              )}
            </div>
          </div>

          <div
            className={cn(
              "flex shrink-0 items-center gap-[4px] max-md:ml-auto md:gap-2",
              renaming && "max-md:hidden",
              reviewing && "max-w-full flex-wrap"
            )}
          >
            <ThemeMenuButton className="md:hidden max-md:size-[44px] border border-border bg-background/80 hover:bg-accent/80" />
            {canResume && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleResume}
                aria-label="Resume"
                title="Resume this conversation in a new process"
                disabled={!!reopening}
                className="border-primary/30 text-primary hover:bg-primary/10 text-xs md:text-sm h-8 max-sm:size-[44px] max-sm:p-0"
              >
                <Play className="size-4 sm:mr-1 sm:size-3" />
                <span className="hidden sm:inline">Resume</span>
              </Button>
            )}
            {canRecover && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleRecover}
                aria-label="Recover"
                title="Reconnect to a running terminal"
                disabled={!!reopening}
                className="border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 text-xs md:text-sm h-8 max-sm:size-[44px] max-sm:p-0"
              >
                <RotateCw className="size-4 sm:mr-1 sm:size-3" />
                <span className="hidden sm:inline">Recover</span>
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleStop}
              aria-label="Stop"
              disabled={!isActive || ending}
              className={cn(
                "border-border hover:bg-accent/60 text-xs md:text-sm h-8 max-sm:size-[44px] max-sm:p-0",
                !isActive && "max-md:hidden"
              )}
            >
              <Square className="size-4 sm:mr-1 sm:size-3" />
              <span className="hidden sm:inline">Stop</span>
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleKill}
              aria-label="Kill"
              disabled={!isActive || ending}
              className={cn(
                "text-xs md:text-sm h-8 max-sm:size-[44px] max-sm:p-0",
                !isActive && "max-md:hidden"
              )}
            >
              <OctagonX className="size-4 sm:mr-1 sm:size-3" />
              <span className="hidden sm:inline">Kill</span>
            </Button>
          </div>
        </div>
      </div>

      {/* At large text sizes, the header can scroll away before the results run out of space. */}
      <div className={cn("flex-1 min-h-0", scrollHeader && "[contain:size]")}>
        <Tabs value={activeTab} onValueChange={handleTabChange} className="h-full flex flex-col">
          <div className="border-b border-border px-4 md:px-6 overflow-x-auto scrollbar-none">
            <TabsList className="bg-transparent h-8 md:h-10 gap-0">
              {availableTabs.map((tabName) => (
                <TabsTrigger
                  key={tabName}
                  value={tabName}
                  className="relative rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none text-muted-foreground hover:text-foreground px-3 md:px-4 text-xs md:text-sm transition-colors capitalize"
                >
                  {TAB_LABELS[tabName]}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <div className="flex-1 min-h-0 overflow-auto">
            <TabsContent value="terminal" className="h-full !mt-0">
              <TerminalView
                key={restarts}
                sessionId={session.id}
                cwd={session.cwd}
                sessionStatus={session.status}
                canResume={canResume}
                reopening={reopening}
                onResume={handleResume}
                onRecover={handleRecover}
                manualResume={
                  canRecover &&
                  !canResume &&
                  (session.provider === "codex" || session.provider === "claude-code") ? (
                    <CreateSessionDialog resumeFrom={session}>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={!!reopening}
                      >
                        Resume by ID
                      </Button>
                    </CreateSessionDialog>
                  ) : undefined
                }
                supportsConversationView={supportsConversationView}
              />
            </TabsContent>

            <TabsContent value="policies" className="h-full !mt-0">
              <SessionPoliciesView sessionId={session.id} />
            </TabsContent>

            <TabsContent
              value="git"
              forceMount
              className="h-full !mt-0 data-[state=inactive]:hidden"
            >
              <GitView
                key={reviewIdentity(session)}
                session={session}
                active={activeTab === "git"}
              />
            </TabsContent>

            {availableTabs.includes("logs") && (
              <TabsContent value="logs" className="h-full !mt-0">
                <HistoryView key={session.id} sessionId={session.id} view="logs" />
              </TabsContent>
            )}

            {availableTabs.includes("events") && (
              <TabsContent value="events" className="h-full !mt-0">
                <HistoryView key={session.id} sessionId={session.id} view="events" />
              </TabsContent>
            )}
          </div>
        </Tabs>
      </div>
    </div>
  );
}
