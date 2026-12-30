import { Fragment, type ReactNode, type RefObject, useEffect, useReducer } from "react";
import type { getTerminalFeatureFlags } from "@/lib/terminalFeatureFlags";
import { websocketManager } from "@/lib/websocket";

export function createTransportTelemetry() {
  return {
    wsFramesReceived: 0,
    staleFramesDropped: 0,
    seqGapEvents: 0,
    fullFrameRepaints: 0,
    incrementalRepaints: 0,
    dispatches: { key: 0, text: 0, paste: 0 },
    keyToEchoMs: [] as number[],
    scrollToPaintMs: [] as number[],
    reconnectResyncMs: [] as number[],
  };
}

function lastAndP95(samples: number[]): string {
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(0.95 * (sorted.length - 1))];
  return `${formatLatency(samples[samples.length - 1])}/${formatLatency(p95)}`;
}

function formatLatency(valueMs: number | undefined): string {
  if (valueMs === undefined) {
    return "--";
  }
  if (valueMs >= 100) {
    return `${Math.round(valueMs)}ms`;
  }
  return `${valueMs.toFixed(1)}ms`;
}

function perOperation(counts: { pty_input: number; pty_key: number; pty_paste: number }): string {
  return `${counts.pty_input}/${counts.pty_key}/${counts.pty_paste}`;
}

interface TerminalDiagnosticsProps {
  sessionId: string;
  features: ReturnType<typeof getTerminalFeatureFlags>;
  // The refs themselves, because the terminal page does not render when their values change.
  telemetryRef: RefObject<ReturnType<typeof createTransportTelemetry>>;
  lastSeqRef: RefObject<number>;
  onClose: () => void;
}

export function TerminalDiagnostics({
  sessionId,
  features,
  telemetryRef,
  lastSeqRef,
  onClose,
}: TerminalDiagnosticsProps) {
  const [, refresh] = useReducer((ticks: number) => ticks + 1, 0);
  useEffect(() => {
    const interval = setInterval(refresh, 500);
    return () => clearInterval(interval);
  }, []);

  const terminal = telemetryRef.current;
  const { dispatches } = terminal;
  const ws = websocketManager.getTelemetrySnapshot();
  const queue = websocketManager.getSessionInputQueueDepth(sessionId);
  const groups: [label: string, value: ReactNode][][] = [
    [
      ["captured", new Date().toLocaleTimeString()],
      [
        "flags",
        `paste:${features.wsPtyPaste ? "on" : "off"} probes:${features.latencyProbes ? "on" : "off"}`,
      ],
      ["ws state", ws.connected ? "connected" : "disconnected"],
      ["ws reconnect attempts", ws.reconnectAttempts],
      ["ws parse errors", ws.parseErrors],
      ["session queue", queue.pendingInputRequests],
      ["paste queue active", queue.hasPendingPasteQueue ? "yes" : "no"],
    ],
    [
      ["dispatch key/text/paste", `${dispatches.key}/${dispatches.text}/${dispatches.paste}`],
      ["key→echo last/p95", lastAndP95(terminal.keyToEchoMs)],
      ["scroll→paint last/p95", lastAndP95(terminal.scrollToPaintMs)],
      ["reconnect→resync last/p95", lastAndP95(terminal.reconnectResyncMs)],
      ["ws frames", terminal.wsFramesReceived],
      ["repaints full/inc", `${terminal.fullFrameRepaints}/${terminal.incrementalRepaints}`],
      ["stale drops / seq gaps", `${terminal.staleFramesDropped}/${terminal.seqGapEvents}`],
      ["replay cursor", lastSeqRef.current],
    ],
    [
      ["pty sent in/keys/paste", perOperation(ws.sent)],
      ["pty ack in/keys/paste", perOperation(ws.acks)],
      ["pty err in/keys/paste", perOperation(ws.errors)],
      ["fallback in/keys/paste", perOperation(ws.fallbacks)],
    ],
  ];

  return (
    <div className="absolute left-3 right-3 bottom-3 z-30 pointer-events-none md:left-auto md:right-3 md:w-[420px]">
      <div className="pointer-events-auto rounded-lg border border-border/70 bg-card/90 shadow-xl shadow-black/30 backdrop-blur-sm">
        <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
          <div className="text-[11px] font-mono text-foreground/90">terminal diagnostics</div>
          <button
            type="button"
            onClick={onClose}
            className="text-[10px] font-mono text-muted-foreground/70 hover:text-foreground transition-colors"
            title="Hide diagnostics"
          >
            close
          </button>
        </div>
        <div className="max-h-[40vh] overflow-auto px-3 py-2 text-[10px] font-mono text-muted-foreground/80">
          {groups.map((rows, i) => (
            <Fragment key={rows[0][0]}>
              {i > 0 && <div className="my-2 h-px bg-border/60" />}
              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                {rows.map(([label, value]) => (
                  <Fragment key={label}>
                    <span>{label}</span>
                    <span className="text-right text-foreground/85">{value}</span>
                  </Fragment>
                ))}
              </div>
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
