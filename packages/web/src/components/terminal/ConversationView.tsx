import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { MarkdownRenderer } from "@/components/markdown/MarkdownRenderer";
import { Button } from "@/components/ui/button";
import type { Direction } from "@/hooks/historyWindow";
import { useConversation } from "@/hooks/useHistoryPages";
import { holdPlace, type ReadingPlace, restorePlace } from "@/lib/readingPlace";
import { parseTranscriptEvents, type ToolUseBlock } from "./conversationHistory";

export function ConversationView({
  sessionId,
  sessionStatus,
}: {
  sessionId: string;
  sessionStatus?: string;
}) {
  const [following, setFollowing] = useState(true);
  const { page, request, readingOn, failed, load, stop } = useConversation(sessionId, following);
  const messages = useMemo(() => parseTranscriptEvents(page?.entries ?? []), [page?.entries]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());
  const place = useRef<ReadingPlace>(null);
  const loadMore = (direction: Direction) => {
    if (direction === "older") place.current = holdPlace(scrollRef.current, "first");
    if (direction === "newer") place.current = holdPlace(scrollRef.current, "last");
    load(direction);
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!(el && messages.length)) return;
    if (place.current) {
      restorePlace(el, place.current);
      if (!request) place.current = null;
      setFollowing(atEnd(el));
    } else if (following) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, following, request]);

  const toggleTool = (key: string) => {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const isEnded = sessionStatus === "STOPPED" || sessionStatus === "CRASHED";
  const isCrashed = sessionStatus === "CRASHED";

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-auto bg-background [overflow-anchor:none] [overflow-wrap:anywhere]"
      onScroll={(event) => setFollowing(atEnd(event.currentTarget))}
    >
      <div className="max-w-4xl mx-auto py-4 md:py-6 px-3 md:px-4 space-y-1">
        {failed && (
          <div
            role="alert"
            className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-md bg-muted px-3 text-sm"
          >
            Couldn’t load the conversation.
            <Button type="button" variant="link" className="h-11" onClick={() => loadMore(failed)}>
              Retry
            </Button>
          </div>
        )}
        {page?.older != null && (
          <Button
            type="button"
            variant="outline"
            disabled={!!request && !readingOn}
            className="h-11 w-full"
            onClick={readingOn ? stop : () => loadMore("older")}
          >
            {readingOn
              ? "Stop looking for earlier messages"
              : request === "older"
                ? "Loading earlier messages…"
                : "Load earlier messages"}
          </Button>
        )}
        {!(messages.length || failed) && (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            {request
              ? "Loading conversation…"
              : page?.older || page?.newer
                ? "No messages in this part of the session."
                : "No conversation data yet."}
          </p>
        )}
        {messages.map((msg) => (
          <div key={msg.id} data-row={msg.id}>
            {msg.role === "user" ? (
              <UserMessage content={msg.content} timestamp={msg.timestamp} />
            ) : msg.role === "assistant" ? (
              <AssistantMessage
                content={msg.content}
                thinkingContent={msg.thinkingContent}
                toolUses={msg.toolUses}
                tokens={msg.tokens}
                costUsd={msg.costUsd}
                model={msg.model}
                timestamp={msg.timestamp}
                expandedTools={expandedTools}
                onToggleTool={toggleTool}
                eventId={msg.id}
              />
            ) : msg.role === "command" ? (
              <CommandBlock
                commandName={msg.commandName || ""}
                commandArgs={msg.commandArgs}
                stdout={msg.commandStdout}
                stderr={msg.commandStderr}
                timestamp={msg.timestamp}
              />
            ) : (
              <SystemMessage content={msg.content} timestamp={msg.timestamp} />
            )}
          </div>
        ))}

        {page?.newer != null && (
          <Button
            type="button"
            variant="outline"
            disabled={!!request}
            className="h-11 w-full"
            onClick={() => loadMore("newer")}
          >
            Load newer messages
          </Button>
        )}
        {!page?.newer && isEnded && messages.length > 0 && (
          <div className="pt-6 pb-2">
            <div className="flex items-center gap-3">
              <div className="flex-1 h-px bg-border" />
              <span
                className={`text-xs font-mono px-3 py-1 rounded-full border ${
                  isCrashed
                    ? "text-red-400/70 border-red-500/20 bg-red-500/5"
                    : "text-muted-foreground/40 border-border bg-muted/30"
                }`}
              >
                {isCrashed ? "session crashed" : "session ended"}
              </span>
              <div className="flex-1 h-px bg-border" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function atEnd(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 60;
}

function UserMessage({ content, timestamp }: { content: string; timestamp: Date }) {
  return (
    <div className="py-4">
      <div className="flex items-center gap-2 mb-2">
        <div className="w-6 h-6 rounded-full bg-primary/15 border border-primary/20 flex items-center justify-center">
          <span className="text-[10px] text-primary font-bold">U</span>
        </div>
        <span className="text-sm font-semibold text-primary">You</span>
        <span className="text-[11px] text-muted-foreground/60">{formatTime(timestamp)}</span>
      </div>
      <div className="ml-8 text-sm whitespace-pre-wrap leading-relaxed">{content}</div>
    </div>
  );
}

function AssistantMessage({
  content,
  thinkingContent,
  toolUses,
  tokens,
  costUsd,
  model,
  timestamp,
  expandedTools,
  onToggleTool,
  eventId,
}: {
  content: string;
  thinkingContent?: string;
  toolUses: ToolUseBlock[];
  tokens?: { input: number; output: number };
  costUsd?: number;
  model?: string;
  timestamp: Date;
  expandedTools: Set<string>;
  onToggleTool: (key: string) => void;
  eventId: number;
}) {
  return (
    <div className="py-4">
      <div className="flex items-center gap-2 mb-2">
        <div className="w-6 h-6 rounded-full bg-violet-500/15 border border-violet-500/20 flex items-center justify-center">
          <span className="text-[10px] text-violet-400 font-bold">C</span>
        </div>
        <span className="text-sm font-semibold text-violet-400">Claude</span>
        <span className="text-[11px] text-muted-foreground/60">{formatTime(timestamp)}</span>
        {model && (
          <span className="text-[10px] bg-muted/50 border border-border px-1.5 py-0.5 rounded font-mono">
            {model}
          </span>
        )}
      </div>

      <div className="ml-8 space-y-3">
        {thinkingContent && (
          <details className="group">
            <summary className="text-xs text-muted-foreground/60 cursor-pointer hover:text-muted-foreground select-none flex items-center gap-1">
              <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
              Thinking...
            </summary>
            <div className="mt-2 text-xs text-muted-foreground/70 bg-muted/30 rounded-lg p-3 border-l-2 border-violet-500/20 whitespace-pre-wrap max-h-40 overflow-auto">
              {thinkingContent}
            </div>
          </details>
        )}

        {toolUses.map((tool, tIdx) => {
          const key = `${eventId}-tool-${tool.id || tIdx}`;
          const isExpanded = expandedTools.has(key);
          const matchingResult = tool.result;

          return (
            <div key={key} className="rounded-lg overflow-hidden border border-border bg-muted/30">
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => onToggleTool(key)}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent/50 transition-colors"
              >
                <ChevronRight
                  className={`h-3 w-3 text-muted-foreground transition-transform ${isExpanded ? "rotate-90" : ""}`}
                />
                <span className="font-medium text-primary font-mono">{tool.name}</span>
                {matchingResult?.isError && (
                  <span className="text-red-400 text-[10px]">(error)</span>
                )}
              </button>
              {isExpanded && (
                <div className="border-t border-border">
                  <div className="px-3 py-2">
                    <div className="text-[10px] text-muted-foreground/60 mb-1 uppercase tracking-wider">
                      Input
                    </div>
                    <pre className="text-xs bg-muted p-2 rounded-md overflow-x-auto max-h-48 overflow-y-auto font-mono">
                      {tool.input}
                    </pre>
                  </div>
                  {matchingResult && (
                    <div className="px-3 py-2 border-t border-border/60">
                      <div className="text-[10px] text-muted-foreground/60 mb-1 uppercase tracking-wider">
                        Output
                      </div>
                      <pre
                        className={`text-xs p-2 rounded-md overflow-x-auto max-h-48 overflow-y-auto font-mono ${matchingResult.isError ? "bg-red-500/[0.05] text-red-300" : "bg-muted"}`}
                      >
                        {truncateContent(matchingResult.content, 2000)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {content && <MarkdownRenderer content={content} />}

        {tokens && (
          <div className="flex gap-3 text-[11px] text-muted-foreground/50 font-mono">
            <span>{tokens.input.toLocaleString()} in</span>
            <span>{tokens.output.toLocaleString()} out</span>
            {costUsd !== undefined && costUsd > 0 && <span>${costUsd.toFixed(4)}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

function SystemMessage({ content, timestamp }: { content: string; timestamp: Date }) {
  return (
    <div className="py-2 px-3 text-xs text-muted-foreground/60 flex items-center gap-2 border-l-2 border-amber-500/20 ml-8">
      <span className="font-medium text-amber-400/80 text-[10px] uppercase tracking-wider">
        system
      </span>
      <span>{content}</span>
      <span className="ml-auto text-[10px]">{formatTime(timestamp)}</span>
    </div>
  );
}

function CommandBlock({
  commandName,
  commandArgs,
  stdout,
  stderr,
  timestamp,
}: {
  commandName: string;
  commandArgs?: string;
  stdout?: string;
  stderr?: string;
  timestamp: Date;
}) {
  return (
    <div className="py-2 ml-8">
      <div className="flex items-center gap-2">
        <ChevronRight className="h-3 w-3 text-muted-foreground/40" />
        <code className="text-sm font-mono font-semibold text-primary">{commandName}</code>
        {commandArgs && (
          <span className="text-sm font-mono text-muted-foreground/70">{commandArgs}</span>
        )}
        <span className="text-[10px] text-muted-foreground/40 ml-auto">
          {formatTime(timestamp)}
        </span>
      </div>
      {stdout && (
        <div className="ml-5 mt-1 text-sm text-muted-foreground/80 font-mono whitespace-pre-wrap border-l-2 border-border/40 pl-3">
          {stdout}
        </div>
      )}
      {stderr && (
        <div className="ml-5 mt-1 text-sm text-red-400/80 font-mono whitespace-pre-wrap border-l-2 border-red-500/30 pl-3">
          {stderr}
        </div>
      )}
    </div>
  );
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function truncateContent(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}\n... (truncated)`;
}
