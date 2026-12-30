import type { ReactNode } from "react";

export interface ReopenActions {
  canResume: boolean;
  reopening?: "recover" | "resume";
  onResume: () => void;
  onRecover: () => void;
  manualResume?: ReactNode;
}

export function SessionEndedSplash({
  status,
  canResume,
  manualResume,
  onResume,
  onRecover,
  reopening,
  canReviewConversation,
}: ReopenActions & {
  status: string;
  canReviewConversation: boolean;
}) {
  const isCrashed = status === "CRASHED";
  const resuming = reopening === "resume";
  const recovering = reopening === "recover";

  return (
    <div className="h-full w-full flex items-center justify-center px-4 bg-background">
      <div className="max-h-full overflow-auto py-3 text-center">
        <pre
          className={`text-[10px] md:text-xs leading-tight font-mono select-none mb-4 md:mb-6 hidden sm:block ${
            isCrashed ? "text-red-500/60" : "text-muted-foreground/25"
          }`}
        >
          {isCrashed
            ? `
    ██╗  ██╗
    ╚██╗██╔╝
     ╚███╔╝
     ██╔██╗
    ██╔╝ ██╗
    ╚═╝  ╚═╝`
            : `
    ███████╗████████╗ ██████╗ ██████╗
    ██╔════╝╚══██╔══╝██╔═══██╗██╔══██╗
    ███████╗   ██║   ██║   ██║██████╔╝
    ╚════██║   ██║   ██║   ██║██╔═══╝
    ███████║   ██║   ╚██████╔╝██║
    ╚══════╝   ╚═╝    ╚═════╝ ╚═╝`}
        </pre>
        {/* Mobile: simple icon instead of ASCII art */}
        <div className="sm:hidden mb-4">
          <div
            className={`w-12 h-12 rounded-full mx-auto flex items-center justify-center ${
              isCrashed
                ? "bg-red-500/10 border border-red-500/20"
                : "bg-muted/30 border border-border"
            }`}
          >
            <span
              className={`text-lg ${isCrashed ? "text-red-400/60" : "text-muted-foreground/30"}`}
            >
              {isCrashed ? "!" : "\u25A0"}
            </span>
          </div>
        </div>
        <p
          className={`text-sm font-mono mb-2 ${isCrashed ? "text-red-400/70" : "text-muted-foreground/40"}`}
        >
          {isCrashed ? "Session crashed unexpectedly" : "Session has ended"}
        </p>
        {!canResume && (
          <p className="mx-auto max-w-xs text-sm text-muted-foreground">
            {manualResume
              ? "The conversation ID is unconfirmed. Provide the ID to resume in a new session, or recover a terminal that’s still running."
              : "Recover reconnects to a running tmux session. If it has exited, start a new terminal in the same project."}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {manualResume}
          {canResume && (
            <button
              type="button"
              onClick={onResume}
              disabled={resuming || recovering}
              className="px-4 py-1.5 rounded-md text-xs font-mono text-primary border border-primary/30 bg-primary/10 hover:bg-primary/15 disabled:opacity-40 transition-colors"
            >
              {resuming ? "Resuming..." : "Resume"}
            </button>
          )}
          <button
            type="button"
            onClick={onRecover}
            disabled={resuming || recovering}
            className="min-h-11 px-4 py-1.5 rounded-md text-sm font-medium text-primary border border-primary/30 bg-primary/10 hover:bg-primary/15 disabled:opacity-40 transition-colors"
          >
            {recovering ? "Recovering..." : "Recover"}
          </button>
        </div>
        {canReviewConversation && (
          <p className="text-xs text-muted-foreground/25 font-mono mt-3">
            Switch to Conversation view to review the transcript
          </p>
        )}
      </div>
    </div>
  );
}
