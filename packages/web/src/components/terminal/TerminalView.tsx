import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  Keyboard,
  Loader2,
  type LucideIcon,
  MessageSquare,
  Monitor,
  PencilLine,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import "@xterm/xterm/css/xterm.css";
import { FindInConversation } from "@/components/events/HistoryView";
import { useTheme } from "@/contexts/ThemeContext";
import { api } from "@/lib/api";
import { getTerminalFeatureFlags } from "@/lib/terminalFeatureFlags";
import { hasInputDraft, isUploading, stageImages } from "@/lib/terminalInputDrafts";
import { websocketManager } from "@/lib/websocket";
import type {
  DaemonTerminalFeaturesSettings,
  TerminalInfo,
  TerminalMode,
  TerminalScreen,
} from "@/types/api";
import type {
  WsPtyFramePayload,
  WsSessionEventsPayload,
  WsTerminalCursor,
} from "@/types/websocket";
import { AttachView } from "./AttachView";
import { extractImageFilesFromDataTransfer, hasFilePayload } from "./attachmentUtils";
import { ConversationView } from "./ConversationView";
import { InputBar } from "./InputBar";
import {
  isTextEditingTarget,
  resolveKeyboardInput,
  type TerminalKeyboardDispatch,
} from "./inputMapping";
import { orderedInput, reportUndelivered } from "./orderedInput";
import {
  buildTerminalRenderPlan,
  normalizeContentLines,
  type TerminalRenderState,
} from "./renderStrategy";
import { type ReopenActions, SessionEndedSplash } from "./SessionEndedSplash";
import { createTransportTelemetry, TerminalDiagnostics } from "./TerminalDiagnostics";

interface TerminalViewProps extends ReopenActions {
  sessionId: string;
  cwd: string;
  sessionStatus?: string;
  supportsConversationView?: boolean;
}

type ViewMode = "terminal" | "conversation" | "attach";

const TERMINAL_LATENCY_SAMPLE_LIMIT = 120;

function recordLatency(samples: number[], startedAt: number) {
  samples.push(Math.max(0, performance.now() - startedAt));
  if (samples.length > TERMINAL_LATENCY_SAMPLE_LIMIT) samples.shift();
}

/** The keys of the shortcut buttons and their labels, in the order for a computer. */
const SHORTCUT_LABELS: Record<string, string> = {
  "ctrl+c": "Ctrl+C",
  "ctrl+d": "Ctrl+D",
  "ctrl+l": "Ctrl+L",
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  "shift+tab": "Shift+Tab",
  backspace: "\u232b",
  delete: "Del",
  up: "\u2191",
  down: "\u2193",
  left: "\u2190",
  right: "\u2192",
  pageup: "PgUp",
  pagedown: "PgDn",
  home: "Home",
  end: "End",
};

// Mobile-first ordering inspired by common terminal overlays:
// interrupt + control keys first, then navigation cluster.
const MOBILE_SHORTCUT_KEYS = [
  "ctrl+c",
  "ctrl+d",
  "escape",
  "tab",
  "enter",
  "backspace",
  "left",
  "up",
  "down",
  "right",
  "pageup",
  "pagedown",
  "home",
  "end",
  "ctrl+l",
  "delete",
  "shift+tab",
];

const IS_TOUCH_DEVICE = window.matchMedia("(pointer: coarse)").matches || "ontouchstart" in window;
const SHORTCUT_KEYS = IS_TOUCH_DEVICE ? MOBILE_SHORTCUT_KEYS : Object.keys(SHORTCUT_LABELS);

function isTerminalMode(value: unknown): value is TerminalMode {
  return value === "interactive" || value === "scroll" || value === "search";
}

function applyPtyPatch(
  previous: string,
  patch: { start: number; deleteCount: number; data: string }
): string | null {
  if (patch.start < 0 || patch.deleteCount < 0 || patch.start > previous.length) {
    return null;
  }

  const deleteEnd = patch.start + patch.deleteCount;
  if (deleteEnd > previous.length) {
    return null;
  }

  return previous.slice(0, patch.start) + patch.data + previous.slice(deleteEnd);
}

/** Short content stands at the bottom of the screen, so the cursor moves down with it. */
function placeCursor(
  cursor: WsTerminalCursor | null,
  content: string,
  term: Terminal
): WsTerminalCursor | null {
  if (!cursor) return null;
  const padding = Math.max(0, term.rows - normalizeContentLines(content).length);
  return {
    x: Math.min(term.cols - 1, Math.max(0, Math.floor(cursor.x))),
    y: Math.min(term.rows - 1, Math.max(0, Math.floor(cursor.y) + padding)),
    visible: cursor.visible !== false,
  };
}

function isSameCursorState(
  a: WsTerminalCursor | null | undefined,
  b: WsTerminalCursor | null | undefined
): boolean {
  if (a === b) return true;
  if (!(a && b)) return false;
  return a.x === b.x && a.y === b.y && a.visible === b.visible;
}

function buildCursorSequence(cursor: WsTerminalCursor | null): string {
  if (!cursor) {
    return "\x1b[?25h";
  }
  if (!cursor.visible) {
    return "\x1b[?25l";
  }
  return `\x1b[?25h\x1b[${cursor.y + 1};${cursor.x + 1}H`;
}

function parseWsCursor(cursor: WsTerminalCursor): WsTerminalCursor | null {
  if (
    typeof cursor.x !== "number" ||
    typeof cursor.y !== "number" ||
    Number.isNaN(cursor.x) ||
    Number.isNaN(cursor.y)
  ) {
    return null;
  }
  return {
    x: cursor.x,
    y: cursor.y,
    visible: cursor.visible !== false,
  };
}

function measureLines(container: HTMLElement | null, term: Terminal | null) {
  const rows = term?.rows || 30;
  return { rows, lineHeight: Math.max(8, container ? container.clientHeight / rows : 18) };
}

export function TerminalView({
  sessionId,
  cwd,
  sessionStatus,
  canResume,
  manualResume,
  onResume,
  onRecover,
  reopening,
  supportsConversationView = true,
}: TerminalViewProps) {
  const { theme } = useTheme();
  const [daemonTerminalFeatures, setDaemonTerminalFeatures] =
    useState<DaemonTerminalFeaturesSettings | null>(null);
  const terminalFeatures = useMemo(
    () => getTerminalFeatureFlags(daemonTerminalFeatures),
    [daemonTerminalFeatures]
  );
  const terminalRef = useRef<HTMLDivElement>(null);
  const terminalInstanceRef = useRef<Terminal | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [composerOpen, setComposerOpen] = useState(
    () => IS_TOUCH_DEVICE || hasInputDraft(sessionId)
  );
  const [composerFocused, setComposerFocused] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("terminal");
  const [connected, setConnected] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [sessionNotificationEnabled, setSessionNotificationEnabled] = useState<boolean | null>(
    null
  );
  const [sessionNotificationPrefLoading, setSessionNotificationPrefLoading] = useState(false);

  const [showActions, setShowActions] = useState(IS_TOUCH_DEVICE);

  // Terminal mode state (scroll/search)
  const [terminalMode, setTerminalMode] = useState<TerminalMode>("interactive");
  const terminalModeRef = useRef<TerminalMode>("interactive");
  const previousTerminalModeRef = useRef<TerminalMode>("interactive");
  const [searchQuery, setSearchQuery] = useState("");
  const [scrollInfo, setScrollInfo] = useState<{
    position: number;
    total: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isEnded = sessionStatus === "STOPPED" || sessionStatus === "CRASHED";
  // A mode change from another device must not redirect a draft to the shell.
  const composerVisible =
    composerOpen && (composerFocused || viewMode !== "terminal" || terminalMode === "interactive");
  const writeRafRef = useRef<number | null>(null);
  const pendingWriteRef = useRef<string | null>(null);
  const pendingCursorRef = useRef<WsTerminalCursor | null>(null);
  const syncSizeRef = useRef<(() => void) | null>(null);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDimsRef = useRef<{ cols: number; rows: number } | null>(null);
  const lastWrittenRef = useRef<{ content: string; rows: number; cols: number } | null>(null);
  const lastRenderStateRef = useRef<TerminalRenderState | null>(null);
  const lastCursorRef = useRef<WsTerminalCursor | null>(null);
  const lastPtySeqRef = useRef(0);
  const liveWriteVersionRef = useRef(0);
  const latestOutputRef = useRef<string | null>(null);
  const resyncInFlightRef = useRef(false);
  const terminalThemeRef = useRef(theme.terminal);
  const suppressScrollModeUntilRef = useRef(0);
  const activeSearchQueryRef = useRef("");
  const knownScrollInfoRef = useRef<{ position: number; total: number } | null>(null);
  const ownScreenAtRef = useRef(Number.NEGATIVE_INFINITY);
  const pendingScrollDeltaRef = useRef(0);
  const scrollThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollInFlightRef = useRef(false);
  const touchStartYRef = useRef<number | null>(null);
  const transportTelemetryRef = useRef(createTransportTelemetry());
  const pendingEchoProbeQueueRef = useRef<number[]>([]);
  const reconnectResyncStartAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (supportsConversationView || viewMode !== "conversation") {
      return;
    }
    setViewMode("terminal");
  }, [supportsConversationView, viewMode]);

  useEffect(() => {
    let cancelled = false;
    void api
      .getDaemonSettings()
      .then(({ settings }) => {
        if (cancelled) {
          return;
        }
        setDaemonTerminalFeatures(settings.terminalFeatures);
      })
      .catch(() => {
        if (!cancelled) {
          setDaemonTerminalFeatures(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSessionNotificationPrefLoading(true);

    void api
      .getSessionNotificationPrefs(sessionId)
      .then(({ prefs }) => {
        if (!cancelled) {
          setSessionNotificationEnabled(prefs.enabled ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSessionNotificationEnabled(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setSessionNotificationPrefLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const handleToggleSessionNotifications = useCallback(async () => {
    if (sessionNotificationPrefLoading) {
      return;
    }

    const nextEnabled = sessionNotificationEnabled === false ? null : false;
    setSessionNotificationPrefLoading(true);
    try {
      const { prefs } = await api.updateSessionNotificationPrefs(sessionId, nextEnabled);
      setSessionNotificationEnabled(prefs.enabled ?? null);
      toast.success(
        prefs.enabled === false
          ? "Notifications muted for this session"
          : "Session notifications now follow global settings"
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to update notification preference"
      );
    } finally {
      setSessionNotificationPrefLoading(false);
    }
  }, [sessionId, sessionNotificationEnabled, sessionNotificationPrefLoading]);

  // Helper: update terminal mode state + ref together
  const updateMode = useCallback((mode: TerminalMode) => {
    setTerminalMode(mode);
    terminalModeRef.current = mode;
  }, []);

  // Subscribe to terminal mode change events via WebSocket
  useEffect(() => {
    if (isEnded) return;
    const unsubscribe = websocketManager.subscribe(
      `session:${sessionId}:events`,
      (message: WsSessionEventsPayload) => {
        const eventData = message.data;
        if (eventData?.type !== "terminal_mode_change") return;

        const mode = isTerminalMode(eventData.mode) ? eventData.mode : "interactive";
        if (mode === "scroll" && Date.now() < suppressScrollModeUntilRef.current) {
          return;
        }
        updateMode(mode);
      }
    );
    return unsubscribe;
  }, [sessionId, isEnded, updateMode]);

  const noteScrollInfo = useCallback(({ mode, scrollPosition, historySize }: TerminalInfo) => {
    if (scrollPosition === undefined || historySize === undefined) return;
    knownScrollInfoRef.current = { position: scrollPosition, total: historySize };
    if (mode !== "interactive") setScrollInfo(knownScrollInfoRef.current);
  }, []);

  // This page asked for the current mode, so the answer brings the screen and the position.
  const isOwnScreen = useCallback(() => performance.now() - ownScreenAtRef.current < 1000, []);

  // Poll scroll position while in scroll/search mode
  useEffect(() => {
    if (terminalMode === "interactive" || isEnded) {
      setScrollInfo(null);
      return;
    }
    const poll = async () => {
      try {
        noteScrollInfo(await api.getTerminalInfo(sessionId));
      } catch {
        // ignore polling errors
      }
    };
    if (!isOwnScreen()) void poll();
    const interval = setInterval(poll, 2000);
    return () => clearInterval(interval);
  }, [sessionId, terminalMode, isEnded, noteScrollInfo, isOwnScreen]);

  // A ref, so that settings which arrive later do not build the terminal again.
  const latencyProbesRef = useRef(false);
  useEffect(() => {
    latencyProbesRef.current = terminalFeatures.latencyProbes;
  }, [terminalFeatures.latencyProbes]);

  const markInputDispatch = useCallback((kind: "key" | "text" | "paste") => {
    transportTelemetryRef.current.dispatches[kind] += 1;
    if (!latencyProbesRef.current) return;
    pendingEchoProbeQueueRef.current.push(performance.now());
    if (pendingEchoProbeQueueRef.current.length > TERMINAL_LATENCY_SAMPLE_LIMIT) {
      pendingEchoProbeQueueRef.current.shift();
    }
  }, []);

  const completeInputEchoProbe = useCallback(() => {
    const sentAt = pendingEchoProbeQueueRef.current.shift();
    if (sentAt !== undefined) {
      recordLatency(transportTelemetryRef.current.keyToEchoMs, sentAt);
    }
  }, []);

  const completeReconnectResyncProbe = useCallback(() => {
    const startedAt = reconnectResyncStartAtRef.current;
    if (startedAt === null) return;
    reconnectResyncStartAtRef.current = null;
    recordLatency(transportTelemetryRef.current.reconnectResyncMs, startedAt);
  }, []);

  useEffect(() => {
    if (terminalFeatures.diagnosticsPanel || !showDiagnostics) {
      return;
    }
    setShowDiagnostics(false);
  }, [showDiagnostics, terminalFeatures.diagnosticsPanel]);

  useEffect(() => {
    if (isEnded || viewMode !== "terminal" || isTextEditingTarget(document.activeElement)) return;
    if (terminalMode === "search") {
      searchInputRef.current?.focus();
    } else if (!IS_TOUCH_DEVICE && terminalMode === "interactive") {
      terminalInstanceRef.current?.focus();
    }
  }, [viewMode, terminalMode, isEnded]);

  // Render terminal updates with an incremental-first strategy:
  // - small line-local updates => cursor-addressed partial repaint
  // - anything complex/unsafe  => full-frame ANSI repaint
  //
  // This reduces full-screen rewrites while preserving deterministic fallback.
  const writeToTerminal = useCallback(
    (term: Terminal, data: string, cursor?: WsTerminalCursor | null) => {
      pendingWriteRef.current = data;
      pendingCursorRef.current = cursor ?? lastCursorRef.current;
      if (writeRafRef.current !== null) {
        cancelAnimationFrame(writeRafRef.current);
      }
      writeRafRef.current = requestAnimationFrame(() => {
        if (pendingWriteRef.current !== null) {
          const content = pendingWriteRef.current;
          const nextCursor = placeCursor(pendingCursorRef.current, content, term);
          const plan = buildTerminalRenderPlan(lastRenderStateRef.current, {
            content,
            rows: term.rows,
            cols: term.cols,
          });

          if (plan.kind === "full" || plan.kind === "incremental") {
            term.write(`${plan.buffer}${buildCursorSequence(nextCursor)}`);
            lastRenderStateRef.current = plan.nextState;
            if (plan.kind === "full") {
              transportTelemetryRef.current.fullFrameRepaints += 1;
            } else {
              transportTelemetryRef.current.incrementalRepaints += 1;
            }
          } else {
            lastRenderStateRef.current = plan.nextState;
            if (!isSameCursorState(nextCursor, lastCursorRef.current)) {
              term.write(buildCursorSequence(nextCursor));
            }
          }

          lastWrittenRef.current = { content, rows: term.rows, cols: term.cols };
          lastCursorRef.current = nextCursor;
          pendingWriteRef.current = null;
          pendingCursorRef.current = null;
        }
        writeRafRef.current = null;
      });
    },
    []
  );

  useEffect(() => {
    terminalThemeRef.current = theme.terminal;

    const term = terminalInstanceRef.current;
    if (!term) return;

    term.options.theme = theme.terminal;

    const snapshot = lastWrittenRef.current?.content;
    if (snapshot) {
      lastWrittenRef.current = null;
      lastRenderStateRef.current = null;
      writeToTerminal(term, snapshot);
    }
  }, [theme, writeToTerminal]);

  // Fetch output and write to terminal via writeToTerminal.
  // For initial load we can drop stale responses if live WS output arrived first.
  const fetchAndPaint = useCallback(
    async (opts?: { dropIfLiveOutputAdvanced?: boolean; completeReconnectProbe?: boolean }) => {
      const liveVersionAtFetchStart = liveWriteVersionRef.current;
      try {
        const { output } = await api.getSessionOutput(sessionId);
        if (!(output && terminalInstanceRef.current)) return;
        if (
          opts?.dropIfLiveOutputAdvanced &&
          liveWriteVersionRef.current !== liveVersionAtFetchStart
        ) {
          return;
        }
        latestOutputRef.current = output;
        writeToTerminal(terminalInstanceRef.current, output);
      } catch {
        // Ignore fetch errors during transitions
      } finally {
        if (opts?.completeReconnectProbe) completeReconnectResyncProbe();
      }
    },
    [sessionId, writeToTerminal, completeReconnectResyncProbe]
  );

  // Terminal mode: dynamic cols and rows from container dimensions.
  // We measure the actual rendered cell width from xterm's DOM after opening,
  // then compute cols = containerWidth / cellWidth. This fills the full width.
  useEffect(() => {
    if (viewMode !== "terminal" || !terminalRef.current) return;

    const MIN_COLS = 20; // Low floor — let the container dictate width, even on mobile
    const MAX_COLS = 300;
    const FONT_SIZE = 14;
    const LINE_HEIGHT = 1.2;
    const CELL_HEIGHT = Math.ceil(FONT_SIZE * LINE_HEIGHT);
    const ESTIMATED_CELL_WIDTH = 8.4; // fallback for 14px monospace

    const term = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: "outline",
      fontSize: FONT_SIZE,
      fontFamily: '"JetBrains Mono", "Fira Code", Menlo, Monaco, "Courier New", monospace',
      lineHeight: LINE_HEIGHT,
      letterSpacing: 0,
      cols: MIN_COLS, // initial, will be recalculated from container width
      rows: 24, // initial, will be recalculated from container height
      scrollback: 0, // No xterm scrollback — scroll via tmux copy-mode instead
      allowProposedApi: true,
      theme: terminalThemeRef.current,
    });

    const webLinksAddon = new WebLinksAddon();
    term.loadAddon(webLinksAddon);

    term.open(terminalRef.current);
    terminalInstanceRef.current = term;
    lastWrittenRef.current = null; // Reset dedup cache for new terminal
    lastRenderStateRef.current = null;
    lastCursorRef.current = null;
    pendingCursorRef.current = null;
    lastDimsRef.current = null;
    lastPtySeqRef.current = 0;
    liveWriteVersionRef.current = 0;
    latestOutputRef.current = null;
    resyncInFlightRef.current = false;
    knownScrollInfoRef.current = null;
    transportTelemetryRef.current = createTransportTelemetry();
    pendingEchoProbeQueueRef.current = [];
    reconnectResyncStartAtRef.current = null;

    // Defer DOM manipulation to next frame so xterm's render service is
    // fully initialized — avoids "Cannot read properties of undefined
    // (reading 'dimensions')" from syncScrollArea firing too early.
    requestAnimationFrame(() => {
      if (!terminalRef.current) return;

      // Hide xterm scrollbar
      const vp = terminalRef.current.querySelector(".xterm-viewport");
      if (vp instanceof HTMLElement) {
        vp.style.overflow = "hidden";
      }

      // On touch devices, prevent xterm's internal textarea from receiving
      // focus on tap — stops the on-screen keyboard from appearing.
      if (IS_TOUCH_DEVICE) {
        const textarea = terminalRef.current.querySelector(".xterm-helper-textarea");
        if (textarea instanceof HTMLTextAreaElement) {
          textarea.setAttribute("readonly", "readonly");
          textarea.setAttribute("inputmode", "none");
          textarea.tabIndex = -1;
          textarea.style.pointerEvents = "none";
        }
      }
    });

    // Measure actual cell dimensions from rendered DOM (more accurate than estimates)
    const measureCellHeight = (): number => {
      const rowEl = terminalRef.current?.querySelector(".xterm-rows > div");
      if (rowEl) {
        const h = rowEl.getBoundingClientRect().height;
        if (h > 0) return h;
      }
      return CELL_HEIGHT;
    };

    const measureCellWidth = (): number => {
      // After term.open(), .xterm-screen has the rendered width for current cols.
      // cellWidth = screenWidth / cols gives the exact rendered character width.
      const screenEl = terminalRef.current?.querySelector(".xterm-screen");
      if (screenEl && term.cols > 0) {
        const w = screenEl.getBoundingClientRect().width;
        if (w > 0) return w / term.cols;
      }
      return ESTIMATED_CELL_WIDTH;
    };

    // Calculate dynamic cols and rows from container dimensions.
    // Both xterm and tmux are synced to the same values.
    // After resize, content arrives naturally via WebSocket.
    const syncSize = () => {
      try {
        const container = terminalRef.current;
        if (!container) return;
        const containerHeight = container.clientHeight - 4; // top padding
        const containerWidth = container.clientWidth;
        const cellH = measureCellHeight();
        const cellW = measureCellWidth();
        const rows = Math.max(1, Math.floor(containerHeight / cellH));
        const cols = Math.min(MAX_COLS, Math.max(MIN_COLS, Math.floor(containerWidth / cellW)));

        if (term.rows !== rows || term.cols !== cols) {
          term.resize(cols, rows);
        }

        const changed =
          !lastDimsRef.current ||
          lastDimsRef.current.cols !== cols ||
          lastDimsRef.current.rows !== rows;

        if (changed) {
          lastDimsRef.current = { cols, rows };

          // Re-render current content with new dimensions for correct padding
          if (lastWrittenRef.current) {
            lastRenderStateRef.current = null;
            writeToTerminal(term, lastWrittenRef.current.content);
          }

          // Sync desired tmux dimensions for active sessions.
          // Daemon-side tmux integration defers resize-window while in copy-mode
          // and applies the latest size when returning to interactive mode.
          if (!isEnded) {
            if (resizeTimerRef.current) {
              clearTimeout(resizeTimerRef.current);
            }
            resizeTimerRef.current = setTimeout(() => {
              api.resizeSession(sessionId, cols, rows).catch(() => {
                // Ignore resize errors
              });
            }, 200);
          }
        }
      } catch {
        // ignore errors during transitions
      }
    };
    syncSizeRef.current = syncSize;

    const scheduleSync = () => requestAnimationFrame(syncSize);

    // Initial sizing
    scheduleSync();
    const settleSyncTimer = setTimeout(scheduleSync, 180);

    // ResizeObserver: on container height change, resize tmux
    const resizeObserver = new ResizeObserver(scheduleSync);
    resizeObserver.observe(terminalRef.current);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState !== "hidden") scheduleSync();
    };

    window.addEventListener("resize", scheduleSync);
    window.addEventListener("focus", handleVisibilityOrFocus);
    window.addEventListener("pageshow", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    // Initial output fetch
    setInitialLoaded(false);
    void fetchAndPaint({ dropIfLiveOutputAdvanced: true }).finally(() => {
      setInitialLoaded(true);
    });

    // Reconcile mode + dimensions against daemon state for cross-device handoff
    // (e.g., opening the same session on mobile and then desktop).
    void api
      .getTerminalInfo(sessionId)
      .then((info) => {
        if (terminalInstanceRef.current !== term) {
          return;
        }
        ownScreenAtRef.current = performance.now();
        noteScrollInfo(info);
        const dimsKnown = typeof info.cols === "number" && typeof info.rows === "number";
        const dimsMismatch = dimsKnown && (info.cols !== term.cols || info.rows !== term.rows);

        // Cross-device handoff safeguard:
        // if another client left tmux in copy-mode at a different geometry
        // (common: mobile -> desktop), exit copy-mode and re-sync size so the
        // desktop view doesn't remain "phone-wrapped" until manual typing.
        if (!isEnded && isTerminalMode(info.mode) && info.mode !== "interactive" && dimsMismatch) {
          suppressScrollModeUntilRef.current = Date.now() + 250;
          updateMode("interactive");
          void api
            .setTerminalMode(sessionId, "interactive")
            .catch(() => {
              // best-effort handoff recovery
            })
            .finally(() => {
              void api.resizeSession(sessionId, term.cols, term.rows).catch(() => {
                // Ignore resize errors during initial reconciliation
              });
              void fetchAndPaint();
            });
          return;
        }
        if (isTerminalMode(info.mode)) {
          if (!(info.mode === "scroll" && Date.now() < suppressScrollModeUntilRef.current)) {
            updateMode(info.mode);
          }
        }
        if (!isEnded && dimsMismatch) {
          void api.resizeSession(sessionId, term.cols, term.rows).catch(() => {
            // Ignore resize errors during initial reconciliation
          });
        }
      })
      .catch(() => {
        // best-effort reconciliation
      });

    // Live WebSocket updates
    // IMPORTANT: Skip WS writes while in scroll/search mode — the only reliable
    // content source in those modes is the HTTP answer to each scroll action
    // (showScreen). WS polling data may have been captured before the scroll
    // completed, causing a race that overwrites scrolled content.
    setConnected(websocketManager.isConnected());
    const unsubscribeConnection = websocketManager.onConnectionChange((isWsConnected) => {
      setConnected(isWsConnected);
      if (!isWsConnected && latencyProbesRef.current) {
        reconnectResyncStartAtRef.current = performance.now();
      }
      if (isWsConnected && terminalModeRef.current === "interactive") {
        void fetchAndPaint({
          dropIfLiveOutputAdvanced: true,
          completeReconnectProbe: true,
        });
      }
    });

    const triggerInteractiveResync = () => {
      if (terminalModeRef.current !== "interactive") {
        return;
      }
      if (resyncInFlightRef.current) {
        return;
      }
      resyncInFlightRef.current = true;
      void fetchAndPaint().finally(() => {
        resyncInFlightRef.current = false;
      });
    };

    const unsubscribe = websocketManager.subscribe(
      `session:${sessionId}:pty`,
      (message: WsPtyFramePayload) => {
        if (message.type !== "pty_output" && message.type !== "pty_patch") {
          return;
        }
        transportTelemetryRef.current.wsFramesReceived += 1;

        const priorSeq = lastPtySeqRef.current;
        if (typeof message.seq === "number") {
          if (message.seq === priorSeq) {
            transportTelemetryRef.current.staleFramesDropped += 1;
            return;
          }

          // Sequence can reset after daemon restart/reconnect. Accept the new
          // stream baseline instead of permanently dropping all future frames.
          if (message.seq < priorSeq) {
            lastPtySeqRef.current = 0;
          }
          if (priorSeq > 0 && message.seq > priorSeq + 1) {
            transportTelemetryRef.current.seqGapEvents += 1;
          }
        }

        let nextOutput: string | null = null;
        const nextCursor = message.cursor ? parseWsCursor(message.cursor) : undefined;
        if (message.type === "pty_output" && typeof message.data === "string") {
          nextOutput = message.data;
        } else if (message.type === "pty_patch") {
          if (
            typeof message.baseSeq !== "number" ||
            typeof message.start !== "number" ||
            typeof message.deleteCount !== "number" ||
            typeof message.data !== "string"
          ) {
            return;
          }

          const base = latestOutputRef.current;
          const patched =
            base === null || (priorSeq !== 0 && message.baseSeq !== priorSeq)
              ? null
              : applyPtyPatch(base, message);
          if (patched === null) {
            transportTelemetryRef.current.seqGapEvents += 1;
            triggerInteractiveResync();
            return;
          }
          nextOutput = patched;
        }

        if (typeof message.seq === "number") {
          lastPtySeqRef.current = message.seq;
        }
        if (nextOutput === null) {
          return;
        }

        latestOutputRef.current = nextOutput;
        if (terminalModeRef.current !== "interactive") return;
        completeReconnectResyncProbe();
        completeInputEchoProbe();
        liveWriteVersionRef.current += 1;
        writeToTerminal(term, nextOutput, nextCursor);
      },
      {
        getReplayCursor: () => (lastPtySeqRef.current > 0 ? lastPtySeqRef.current : undefined),
      }
    );

    return () => {
      resizeObserver.disconnect();
      clearTimeout(settleSyncTimer);
      if (writeRafRef.current !== null) {
        cancelAnimationFrame(writeRafRef.current);
      }
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      window.removeEventListener("pageshow", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      syncSizeRef.current = null;
      unsubscribeConnection();
      unsubscribe();
      setConnected(false);
      term.dispose();
      terminalInstanceRef.current = null;
      lastDimsRef.current = null;
    };
  }, [
    sessionId,
    viewMode,
    writeToTerminal,
    fetchAndPaint,
    updateMode,
    isEnded,
    noteScrollInfo,
    completeReconnectResyncProbe,
    completeInputEchoProbe,
  ]);

  const resetScrollInputPipeline = useCallback(() => {
    pendingScrollDeltaRef.current = 0;
    scrollInFlightRef.current = false;
    touchStartYRef.current = null;
    if (scrollThrottleRef.current) {
      clearTimeout(scrollThrottleRef.current);
      scrollThrottleRef.current = null;
    }
  }, []);

  const returnToInteractive = useCallback(() => {
    updateMode("interactive");
    setSearchQuery("");
    setScrollInfo(null);
    activeSearchQueryRef.current = "";
    lastWrittenRef.current = null;
    lastRenderStateRef.current = null;
    resetScrollInputPipeline();
  }, [updateMode, resetScrollInputPipeline]);

  // Make history/search feel implicit: typing exits history and resumes live input.
  const ensureInteractiveForLiveInput = useCallback(async () => {
    if (terminalModeRef.current === "interactive") {
      return;
    }

    returnToInteractive();
    await api.setTerminalMode(sessionId, "interactive").catch(() => {
      // Best-effort; daemon input paths also auto-exit copy-mode server-side.
    });
  }, [sessionId, returnToInteractive]);

  const sendLiveDispatch = useCallback(
    (dispatch: TerminalKeyboardDispatch | { kind: "paste"; text: string }) => {
      if (isEnded) return;
      const text = dispatch.kind === "key" ? dispatch.key : dispatch.text;
      if (!text) return;
      const send = async () => {
        await ensureInteractiveForLiveInput();
        const unavailable = () => reportUndelivered(sessionId);
        const callbacks = { onDispatchError: unavailable, onUnknown: unavailable };
        if (dispatch.kind === "key") {
          markInputDispatch("key");
          if (!websocketManager.sendPtyKey(sessionId, dispatch.key, callbacks)) {
            await api.sendKeys(sessionId, { keys: [dispatch.key] });
          }
          return;
        }
        if (dispatch.kind === "paste") {
          markInputDispatch("paste");
          if (terminalFeatures.wsPtyPaste) {
            const acknowledged = await new Promise<boolean>((resolve, reject) => {
              const unconfirmed = () => reject(new Error("Paste was not confirmed"));
              const accepted = websocketManager.sendPtyPaste(sessionId, text, {
                onAcknowledged: () => resolve(true),
                onUnknown: unconfirmed,
                onDispatchError: unconfirmed,
              });
              if (!accepted) resolve(false);
            });
            if (acknowledged) return;
          }
        } else {
          markInputDispatch("text");
          if (websocketManager.sendPtyInput(sessionId, text, callbacks)) return;
        }
        await api.sendText(sessionId, { text, raw: true });
      };
      // These two stop a program, so they do not wait for the images of a message.
      const stops = dispatch.kind === "key" && (text === "ctrl+c" || text === "escape");
      if (stops && isUploading(sessionId)) send().catch(() => reportUndelivered(sessionId));
      else void orderedInput.enqueue(sessionId, text, send);
    },
    [
      isEnded,
      ensureInteractiveForLiveInput,
      markInputDispatch,
      sessionId,
      terminalFeatures.wsPtyPaste,
    ]
  );

  // Re-sync tmux dimensions on every terminal mode transition (both directions).
  // This ensures cross-device handoff can recover by simply entering/leaving
  // interactive mode, without requiring a full view switch.
  useEffect(() => {
    const previousMode = previousTerminalModeRef.current;
    previousTerminalModeRef.current = terminalMode;

    if (previousMode === terminalMode || isEnded || viewMode !== "terminal") {
      return;
    }
    // tmux keeps a new size back until it leaves scroll mode.
    if (terminalMode !== "interactive" && isOwnScreen()) return;

    syncSizeRef.current?.();
    if (resizeTimerRef.current) {
      clearTimeout(resizeTimerRef.current);
    }
    const term = terminalInstanceRef.current;
    if (term) {
      void api.resizeSession(sessionId, term.cols, term.rows).catch(() => {
        // Ignore resize errors during mode transitions
      });
    }

    if (previousMode === "interactive" || terminalMode === "interactive") {
      const settleTimer = setTimeout(fetchAndPaint, 140);
      return () => clearTimeout(settleTimer);
    }
  }, [terminalMode, sessionId, isEnded, viewMode, fetchAndPaint, isOwnScreen]);

  /** The answer to a scroll, search or mode request carries the screen that it leads to. */
  const showScreen = useCallback(
    async (request: Promise<Partial<TerminalScreen>>) => {
      ownScreenAtRef.current = performance.now();
      const { info, output, cursor } = await request;
      ownScreenAtRef.current = performance.now();
      if (info) noteScrollInfo(info);
      if (output && terminalInstanceRef.current) {
        latestOutputRef.current = output;
        writeToTerminal(terminalInstanceRef.current, output, cursor);
      }
      return info;
    },
    [noteScrollInfo, writeToTerminal]
  );

  const handleExitMode = useCallback(async () => {
    try {
      await showScreen(api.setTerminalMode(sessionId, "interactive"));
      returnToInteractive();
    } catch (err) {
      console.error("Failed to exit mode:", err);
    }
  }, [sessionId, returnToInteractive, showScreen]);

  const handleScroll = useCallback(
    async (
      direction: "up" | "down",
      opts?: { page?: boolean; edge?: "top" | "bottom"; lines?: number }
    ) => {
      const startedAt = performance.now();
      try {
        const known = knownScrollInfoRef.current;
        if (
          direction === "up" &&
          !opts?.edge &&
          terminalModeRef.current !== "interactive" &&
          known &&
          known.position >= known.total
        ) {
          resetScrollInputPipeline();
          return;
        }

        // The answer says where the scroll ends, so an event about the mode does not come first.
        suppressScrollModeUntilRef.current = Date.now() + 1000;
        const info = await showScreen(
          api.scrollTerminal(
            sessionId,
            opts?.edge ? { edge: opts.edge } : { direction, page: opts?.page, lines: opts?.lines }
          )
        );
        if (opts?.edge === "bottom" || info?.mode === "interactive") {
          suppressScrollModeUntilRef.current = Date.now() + 250;
          returnToInteractive();
        } else {
          suppressScrollModeUntilRef.current = 0;
          if (terminalModeRef.current === "interactive") updateMode("scroll");
        }
        if (latencyProbesRef.current) {
          recordLatency(transportTelemetryRef.current.scrollToPaintMs, startedAt);
        }
      } catch (err) {
        suppressScrollModeUntilRef.current = 0;
        console.error("Failed to scroll:", err);
      }
    },
    [sessionId, updateMode, showScreen, returnToInteractive, resetScrollInputPipeline]
  );

  const handleSearch = useCallback(
    async (query: string) => {
      const normalizedQuery = query.trim();
      if (!normalizedQuery) return;
      try {
        await showScreen(api.searchTerminal(sessionId, { query: normalizedQuery }));
        activeSearchQueryRef.current = normalizedQuery;
        updateMode("search");
      } catch (err) {
        console.error("Failed to search:", err);
      }
    },
    [sessionId, updateMode, showScreen]
  );

  const handleSearchAction = useCallback(
    async (action: "next" | "previous" | "cancel") => {
      try {
        if (action !== "cancel" && !activeSearchQueryRef.current) {
          await handleSearch(searchQuery);
          return;
        }

        await showScreen(api.searchTerminal(sessionId, { action }));
        if (action === "cancel") returnToInteractive();
      } catch (err) {
        console.error("Failed to perform search action:", err);
      }
    },
    [sessionId, returnToInteractive, showScreen, searchQuery, handleSearch]
  );

  const startSearchMode = useCallback(async () => {
    setSearchQuery("");
    updateMode("search");
    activeSearchQueryRef.current = "";
    // The event about scroll mode would close the search bar.
    suppressScrollModeUntilRef.current = Date.now() + 1000;

    try {
      await showScreen(api.setTerminalMode(sessionId, "scroll"));
    } catch (err) {
      console.error("Failed to enter search mode:", err);
      updateMode("interactive");
    }
  }, [sessionId, showScreen, updateMode]);

  // --- Natural scroll: wheel + touch handlers ---
  // Accumulate pixel deltas and flush them as batched line-scroll API calls
  // to avoid flooding the daemon with per-pixel requests.

  const flushScrollDelta = useCallback(async () => {
    scrollThrottleRef.current = null;
    if (scrollInFlightRef.current) {
      scrollThrottleRef.current = setTimeout(flushScrollDelta, 35);
      return;
    }

    const delta = pendingScrollDeltaRef.current;
    if (delta === 0) return;

    const { lineHeight } = measureLines(terminalRef.current, terminalInstanceRef.current);
    const pixelsPerLine = Math.max(6, lineHeight * 0.35);
    const lineDelta = delta / pixelsPerLine;

    // At live bottom, downward gestures should be ignored entirely.
    // Keep only upward deltas that move into history.
    if (terminalModeRef.current === "interactive" && lineDelta > 0) {
      pendingScrollDeltaRef.current = 0;
      return;
    }

    const maxBatchLines = 24;
    const lines = Math.max(-maxBatchLines, Math.min(maxBatchLines, Math.trunc(lineDelta)));
    if (lines === 0) return;
    pendingScrollDeltaRef.current -= lines * pixelsPerLine;

    scrollInFlightRef.current = true;
    try {
      await handleScroll(lines < 0 ? "up" : "down", { lines: Math.abs(lines) });
    } finally {
      scrollInFlightRef.current = false;
      if (pendingScrollDeltaRef.current !== 0) {
        scrollThrottleRef.current = setTimeout(flushScrollDelta, 35);
      }
    }
  }, [handleScroll]);

  const scheduleFlush = useCallback(
    (delta: number) => {
      pendingScrollDeltaRef.current += delta;
      if (!scrollThrottleRef.current) {
        scrollThrottleRef.current = setTimeout(flushScrollDelta, 35);
      }
    },
    [flushScrollDelta]
  );

  useEffect(() => {
    const container = terminalRef.current;
    if (isEnded || viewMode !== "terminal" || !container) return;

    const onNativeWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();

      const { rows, lineHeight } = measureLines(container, terminalInstanceRef.current);
      let pixelDelta = event.deltaY;
      if (event.deltaMode === 1) {
        pixelDelta *= lineHeight;
      } else if (event.deltaMode === 2) {
        pixelDelta *= Math.max(lineHeight * rows, container.clientHeight);
      }

      if (terminalModeRef.current === "interactive" && pixelDelta > 0) return;
      scheduleFlush(pixelDelta);
    };

    container.addEventListener("wheel", onNativeWheel, { capture: true, passive: false });
    return () => {
      container.removeEventListener("wheel", onNativeWheel, true);
    };
  }, [isEnded, viewMode, scheduleFlush]);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartYRef.current = e.touches[0].clientY;
    }
  }, []);

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (touchStartYRef.current === null || e.touches.length !== 1) return;

      e.preventDefault();
      const currentY = e.touches[0].clientY;
      const deltaY = touchStartYRef.current - currentY;
      if (Math.abs(deltaY) < 10) return;

      touchStartYRef.current = currentY;
      if (terminalModeRef.current === "interactive" && deltaY > 0) {
        return;
      }
      scheduleFlush(deltaY);
    },
    [scheduleFlush]
  );

  const handleTouchEnd = useCallback(() => {
    touchStartYRef.current = null;
  }, []);

  // Cleanup throttle timer on unmount
  useEffect(() => {
    return () => {
      if (scrollThrottleRef.current) {
        clearTimeout(scrollThrottleRef.current);
      }
    };
  }, []);

  const openComposer = useCallback(
    (files: File[] = []) => {
      flushSync(() => {
        setComposerOpen(true);
        void ensureInteractiveForLiveInput();
      });
      stageImages(sessionId, files);
      composerRef.current?.focus();
    },
    [ensureInteractiveForLiveInput, sessionId]
  );

  // Global keyboard shortcuts for terminal modes
  useEffect(() => {
    if (isEnded || viewMode !== "terminal") return;

    const pageUp = () => handleScroll("up", { page: true });
    const modeKeys: Record<TerminalMode, Record<string, (() => unknown) | undefined>> = {
      interactive: { PageUp: pageUp },
      scroll: {
        PageUp: pageUp,
        PageDown: () => handleScroll("down", { page: true }),
        ArrowUp: () => handleScroll("up"),
        ArrowDown: () => handleScroll("down"),
        Escape: handleExitMode,
        "/": startSearchMode,
      },
      search: { Escape: () => handleSearchAction("cancel") },
    };

    // Capture runs before the focused control can handle Enter, Space or paste.
    const pageControl = (target: EventTarget | null) =>
      isTextEditingTarget(target) ||
      (target instanceof Element &&
        target.closest("button, a[href], select, summary, [role='button'], [role='tablist']"));

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (pageControl(e.target)) return;

      if (
        terminalFeatures.diagnosticsPanel &&
        e.key.toLowerCase() === "d" &&
        e.shiftKey &&
        (e.ctrlKey || e.metaKey)
      ) {
        e.preventDefault();
        setShowDiagnostics((current) => !current);
        return;
      }

      // The program needs Tab, so this is the way from the terminal to the composer by keyboard.
      if (e.key.toLowerCase() === "e" && e.shiftKey && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        openComposer();
        return;
      }

      const modeKey = modeKeys[terminalMode][e.key];
      if (modeKey) {
        e.preventDefault();
        modeKey();
        return;
      }

      const dispatch = resolveKeyboardInput(e);
      if (!dispatch) return;
      e.preventDefault();
      sendLiveDispatch(dispatch);
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (pageControl(e.target)) return;

      const imageFiles = extractImageFilesFromDataTransfer(e.clipboardData);
      if (imageFiles.length > 0) {
        e.preventDefault();
        openComposer(imageFiles);
        return;
      }

      const text = e.clipboardData?.getData("text");
      if (!text) return;

      e.preventDefault();
      sendLiveDispatch({ kind: "paste", text });
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("paste", handlePaste, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("paste", handlePaste, true);
    };
  }, [
    isEnded,
    viewMode,
    terminalMode,
    openComposer,
    handleScroll,
    sendLiveDispatch,
    handleExitMode,
    startSearchMode,
    handleSearchAction,
    terminalFeatures.diagnosticsPanel,
  ]);

  const viewTab = (mode: ViewMode, Icon: LucideIcon, label: ReactNode) => (
    <button
      type="button"
      onClick={() => setViewMode(mode)}
      className={`flex items-center gap-1 md:gap-1.5 px-2 md:px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
        viewMode === mode
          ? "bg-background text-primary shadow-sm"
          : "text-muted-foreground hover:text-foreground"
      }`}
    >
      <Icon className="h-3 w-3" />
      {label}
    </button>
  );

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between border-b border-border px-2 md:px-3 py-1 md:py-1.5 bg-card/80 backdrop-blur-sm gap-y-1">
        <div className="flex flex-wrap items-center gap-1 md:gap-3 min-w-0">
          <div className="flex gap-0.5 bg-muted/40 rounded-lg p-0.5 shrink-0">
            {viewTab("terminal", Monitor, <span>Tmux</span>)}
            {supportsConversationView &&
              viewTab(
                "conversation",
                MessageSquare,
                <>
                  <span className="hidden sm:inline">Conversation</span>
                  <span className="sm:hidden">Chat</span>
                </>
              )}
            {viewTab("attach", SquareTerminal, <span>Attach</span>)}
          </div>

          {/* Connection status — hidden in attach mode */}
          <div
            className={`flex items-center gap-1.5 shrink-0 ${viewMode === "attach" ? "hidden" : ""}`}
          >
            {isEnded ? (
              <>
                <div
                  className={`h-1.5 w-1.5 rounded-full ${
                    sessionStatus === "CRASHED" ? "bg-red-400/50" : "bg-muted-foreground/30"
                  }`}
                />
                <span
                  className={`text-[10px] font-mono hidden sm:inline ${
                    sessionStatus === "CRASHED" ? "text-red-400/60" : "text-muted-foreground/50"
                  }`}
                >
                  {sessionStatus === "CRASHED" ? "crashed" : "ended"}
                </span>
              </>
            ) : viewMode === "terminal" ? (
              <>
                <div
                  className={`h-1.5 w-1.5 rounded-full ${
                    !connected
                      ? "bg-muted-foreground/30"
                      : terminalMode === "interactive"
                        ? "bg-emerald-400 shadow-sm shadow-emerald-400/50"
                        : "bg-amber-400/80 shadow-sm shadow-amber-400/40"
                  }`}
                />
                <span className="text-[10px] text-muted-foreground/50 font-mono hidden sm:inline">
                  {!connected
                    ? "disconnected"
                    : terminalMode === "interactive"
                      ? "live"
                      : "history"}
                </span>
                {!IS_TOUCH_DEVICE && terminalMode === "interactive" ? (
                  <span className="text-[10px] text-muted-foreground/35 font-mono hidden lg:inline">
                    type directly in tmux
                  </span>
                ) : null}
              </>
            ) : null}

            {viewMode === "terminal" &&
              !isEnded &&
              (terminalMode === "interactive" ? (
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => handleScroll("up", { page: true })}
                    className="p-1 rounded text-muted-foreground/40 hover:text-foreground hover:bg-accent/60 transition-colors"
                    title="Scroll up (PageUp)"
                  >
                    <ChevronsUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void startSearchMode()}
                    className="p-1 rounded text-muted-foreground/40 hover:text-foreground hover:bg-accent/60 transition-colors"
                    title="Search history (/)"
                  >
                    <Search className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/20">
                  <span className="text-[10px] font-mono text-amber-400 uppercase">
                    {terminalMode}
                  </span>
                  <button
                    type="button"
                    onClick={handleExitMode}
                    className="text-amber-400/60 hover:text-amber-400 transition-colors"
                    title="Exit mode (Esc)"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {viewMode === "terminal" && (
            <button
              type="button"
              onClick={() => void handleToggleSessionNotifications()}
              disabled={sessionNotificationPrefLoading}
              title={
                sessionNotificationEnabled === false
                  ? "Unmute notifications for this session"
                  : "Mute notifications for this session"
              }
              className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono transition-colors ${
                sessionNotificationEnabled === false
                  ? "text-amber-300 bg-amber-500/10 hover:bg-amber-500/15"
                  : "text-muted-foreground/70 hover:text-foreground hover:bg-accent/60"
              } disabled:opacity-60`}
            >
              {sessionNotificationPrefLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : sessionNotificationEnabled === false ? (
                <BellOff className="h-3 w-3" />
              ) : (
                <Bell className="h-3 w-3" />
              )}
              <span className="hidden lg:inline">
                {sessionNotificationEnabled === false ? "Muted" : "Inherit"}
              </span>
            </button>
          )}

          {viewMode === "conversation" && supportsConversationView && (
            <FindInConversation key={sessionId} sessionId={sessionId} />
          )}

          {viewMode !== "attach" && !isEnded && !IS_TOUCH_DEVICE && (
            <button
              type="button"
              data-message-composer=""
              onClick={() => {
                if (!composerVisible) return openComposer();
                setComposerOpen(false);
                terminalInstanceRef.current?.focus();
              }}
              aria-pressed={composerVisible}
              aria-keyshortcuts="Control+Shift+E Meta+Shift+E"
              title="Write a message, with images (Ctrl+Shift+E)"
              className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono text-muted-foreground/70 hover:text-foreground hover:bg-accent/60 aria-pressed:text-primary aria-pressed:bg-primary/10 transition-colors"
            >
              <PencilLine className="h-3 w-3" />
              <span className="hidden lg:inline">Compose</span>
            </button>
          )}

          {/* Actions toggle — only for active terminal sessions (not attach mode) */}
          {viewMode === "terminal" && !isEnded && (
            <button
              type="button"
              onClick={() => setShowActions((v) => !v)}
              title={showActions ? "Hide actions" : "Show actions"}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono transition-colors ${
                showActions
                  ? "text-primary bg-primary/10 hover:bg-primary/15"
                  : "text-muted-foreground/60 hover:text-foreground hover:bg-accent/60"
              }`}
            >
              <Keyboard className="h-3 w-3" />
              <ChevronDown
                className={`h-3 w-3 transition-transform ${showActions ? "rotate-180" : ""}`}
              />
            </button>
          )}
        </div>
      </div>

      {showActions && viewMode === "terminal" && !isEnded && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 md:px-3 py-1.5 bg-muted/20 overflow-x-auto scrollbar-none">
          <span className="text-[10px] text-muted-foreground/40 font-mono mr-1 shrink-0">Keys</span>
          {SHORTCUT_KEYS.map((key) => (
            <button
              type="button"
              key={key}
              onClick={() => sendLiveDispatch({ kind: "key", key })}
              title={SHORTCUT_LABELS[key]}
              className="px-1.5 py-1 rounded text-[10px] font-mono text-muted-foreground/60 hover:text-foreground active:bg-accent/80 hover:bg-accent/60 transition-colors border border-transparent hover:border-border active:border-border shrink-0"
            >
              {SHORTCUT_LABELS[key]}
            </button>
          ))}

          <div className="w-px h-4 bg-border/40 mx-1 shrink-0" />
          <span className="text-[10px] text-muted-foreground/30 font-mono shrink-0 hidden sm:inline">
            {supportsConversationView
              ? "Live only — use Chat for history"
              : "Live terminal controls"}
          </span>
        </div>
      )}

      {/* On a small screen with large text the page scrolls instead of hiding this. */}
      <div className="flex-1 min-h-24 relative">
        {viewMode === "terminal" ? (
          isEnded ? (
            <SessionEndedSplash
              status={sessionStatus || "STOPPED"}
              canResume={canResume}
              reopening={reopening}
              manualResume={manualResume}
              onResume={onResume}
              onRecover={onRecover}
              canReviewConversation={supportsConversationView}
            />
          ) : (
            <>
              {!initialLoaded && (
                <div
                  className="absolute inset-0 z-10 flex items-center justify-center"
                  style={{ background: theme.terminal.background }}
                >
                  <div className="flex items-center gap-3 text-muted-foreground">
                    <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                    <span className="text-sm font-mono">Connecting to session...</span>
                  </div>
                </div>
              )}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: terminal drag-and-drop target */}
              <div
                className="relative h-full w-full px-1.5 pt-1.5 pb-2.5 md:p-2"
                onDragOver={(e) => {
                  if (!hasFilePayload(e.dataTransfer)) return;
                  e.preventDefault();
                  setDraggingFiles(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setDraggingFiles(false);
                }}
                onDrop={(e) => {
                  if (!hasFilePayload(e.dataTransfer)) return;
                  e.preventDefault();
                  setDraggingFiles(false);
                  openComposer(Array.from(e.dataTransfer.files));
                }}
              >
                <div className="h-full w-full overflow-hidden rounded-lg border border-border/70 shadow-[0_0_0_1px_rgba(0,0,0,0.32),0_18px_38px_rgba(0,0,0,0.2)]">
                  <div className="h-full w-full" style={{ background: theme.terminal.background }}>
                    <div
                      ref={terminalRef}
                      className="h-full w-full"
                      style={{ padding: "4px 0 0 0", touchAction: "none" }}
                      onTouchStart={handleTouchStart}
                      onTouchMove={handleTouchMove}
                      onTouchEnd={handleTouchEnd}
                    />
                  </div>
                </div>
                {draggingFiles && (
                  <div className="pointer-events-none absolute inset-3 md:inset-4 z-20 rounded-lg border border-cyan-400/60 bg-cyan-500/10 backdrop-blur-[1px] flex items-center justify-center">
                    <span className="text-xs md:text-sm font-mono text-cyan-200/90">
                      Drop images to attach
                    </span>
                  </div>
                )}
              </div>
            </>
          )
        ) : viewMode === "attach" ? (
          <AttachView sessionId={sessionId} sessionStatus={sessionStatus} />
        ) : supportsConversationView ? (
          <ConversationView key={sessionId} sessionId={sessionId} sessionStatus={sessionStatus} />
        ) : null}

        {viewMode === "terminal" && showDiagnostics && (
          <TerminalDiagnostics
            sessionId={sessionId}
            features={terminalFeatures}
            telemetryRef={transportTelemetryRef}
            lastSeqRef={lastPtySeqRef}
            onClose={() => setShowDiagnostics(false)}
          />
        )}
      </div>

      {/* Input bar — hidden in attach mode */}
      {viewMode === "attach" ? null : isEnded ? (
        <div className="border-t border-border px-3 py-2.5 bg-card/80 backdrop-blur-sm">
          <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground/50">
            <span className="font-mono text-xs">
              Session {sessionStatus === "CRASHED" ? "crashed" : "ended"}
            </span>
          </div>
        </div>
      ) : terminalMode === "scroll" ? (
        /* Scroll controls bar */
        <div className="border-t border-border px-2 md:px-4 py-2 md:py-3 bg-card/80 backdrop-blur-sm">
          <div className="flex items-center gap-1 md:gap-2">
            {scrollInfo && (
              <span className="text-[10px] font-mono text-muted-foreground/50 tabular-nums shrink-0">
                {scrollInfo.position}/{scrollInfo.total}
              </span>
            )}

            <div className="flex items-center bg-muted/30 rounded-md border border-border/40">
              <button
                type="button"
                onClick={() => handleScroll("up", { edge: "top" })}
                title="Scroll to top"
                className="h-8 w-8 flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 rounded-l-md transition-colors"
              >
                <ChevronsUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll("up", { page: true })}
                title="Page up"
                className="h-8 w-8 flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 transition-colors"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll("down", { page: true })}
                title="Page down"
                className="h-8 w-8 flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 transition-colors"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll("down", { edge: "bottom" })}
                title="Scroll to bottom"
                className="h-8 w-8 flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 rounded-r-md transition-colors"
              >
                <ChevronsDown className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void startSearchMode()}
              title="Search (/)"
              className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 transition-colors shrink-0"
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            <div className="flex-1" />

            <button
              type="button"
              onClick={handleExitMode}
              title="Exit scroll mode (Esc)"
              className="h-8 px-2 rounded-md flex items-center gap-1 text-amber-400/70 hover:text-amber-400 bg-amber-500/5 hover:bg-amber-500/10 border border-amber-500/20 transition-colors shrink-0"
            >
              <X className="h-3.5 w-3.5" />
              <span className="text-[10px] font-mono hidden sm:inline">Esc</span>
            </button>
          </div>
        </div>
      ) : terminalMode === "search" ? (
        /* Search bar */
        <div className="border-t border-border px-2 md:px-4 py-2 md:py-3 bg-card/80 backdrop-blur-sm">
          <div className="flex items-center gap-1 md:gap-2">
            <div className="flex-1 flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 focus-within:border-amber-500/40 px-2 py-1.5 min-w-0">
              <Search className="h-3.5 w-3.5 text-amber-400/40 shrink-0" />
              <input
                ref={searchInputRef}
                placeholder="Search..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (searchQuery.trim()) {
                      handleSearch(searchQuery);
                    } else {
                      handleSearchAction("next");
                    }
                  } else if (e.key === "Enter" && e.shiftKey) {
                    e.preventDefault();
                    handleSearchAction("previous");
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    handleSearchAction("cancel");
                  }
                }}
                className="flex-1 bg-transparent text-sm font-mono text-foreground placeholder:text-muted-foreground/40 outline-none min-w-0"
              />
              {scrollInfo && (
                <span className="text-[10px] font-mono text-muted-foreground/40 tabular-nums shrink-0">
                  {scrollInfo.position}/{scrollInfo.total}
                </span>
              )}
            </div>

            {/* Nav + cancel — grouped */}
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => handleSearchAction("previous")}
                title="Previous match (Shift+Enter)"
                className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 transition-colors"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleSearchAction("next")}
                title="Next match (Enter)"
                className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-accent/60 transition-colors"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleSearchAction("cancel")}
                title="Cancel search (Esc)"
                className="h-8 w-8 rounded-md flex items-center justify-center text-amber-400/70 hover:text-amber-400 hover:bg-amber-500/10 transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {composerOpen && viewMode !== "attach" && !isEnded && (
        <InputBar
          key={sessionId}
          sessionId={sessionId}
          cwd={cwd}
          hidden={!composerVisible}
          onFocusChange={setComposerFocused}
          inputRef={composerRef}
        />
      )}
    </div>
  );
}
