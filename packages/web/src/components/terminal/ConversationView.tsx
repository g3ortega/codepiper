import { toolTarget } from "@codepiper/core/src/history";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { MarkdownRenderer } from "@/components/markdown/MarkdownRenderer";
import { Button } from "@/components/ui/button";
import type { Direction } from "@/hooks/historyWindow";
import { useConversation } from "@/hooks/useHistoryPages";
import { holdPlace, type ReadingPlace, restorePlace } from "@/lib/readingPlace";
import {
  type ConversationMessage,
  parseTranscriptEvents,
  type Step,
  stepsTitle,
} from "./conversationHistory";

export function ConversationView({
  sessionId,
  sessionStatus,
}: {
  sessionId: string;
  sessionStatus?: string;
}) {
  const isEnded = sessionStatus === "STOPPED" || sessionStatus === "CRASHED";
  const isCrashed = sessionStatus === "CRASHED";
  // A finished conversation opens at its first message, a live one at the last.
  const [fromStart] = useState(isEnded);
  const [following, setFollowing] = useState(!fromStart);
  const { page, request, readingOn, failed, load, stop } = useConversation(
    sessionId,
    following,
    fromStart
  );
  const messages = useMemo(() => parseTranscriptEvents(page?.entries ?? []), [page?.entries]);
  const scrollRef = useRef<HTMLDivElement>(null);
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
        {page?.newer != null && (
          <Button
            type="button"
            variant="outline"
            disabled={!!request}
            className="h-11 w-full"
            onClick={() => {
              setFollowing(true);
              load("first");
            }}
          >
            Go to the last message
          </Button>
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
        {messages.map((msg) => {
          const time = <MessageTime sessionId={sessionId} id={msg.first} date={msg.timestamp} />;
          return (
            <div key={msg.first} data-row={msg.id}>
              {msg.command ? (
                <CommandBlock command={msg.command} time={time} />
              ) : msg.role === "user" ? (
                <UserMessage content={msg.content} time={time} />
              ) : msg.role === "assistant" ? (
                <AssistantMessage message={msg} time={time} />
              ) : (
                <SystemMessage content={msg.content} time={time} />
              )}
            </div>
          );
        })}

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

function Fold({
  title,
  children,
  className = "",
}: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`rounded-lg overflow-hidden border border-border bg-muted/30 ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent/50 transition-colors"
      >
        <ChevronRight
          aria-hidden
          className={`h-3 w-3 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
        />
        {title}
      </button>
      {open && <div className="border-t border-border p-3 space-y-2">{children}</div>}
    </div>
  );
}

function StepBlock({ step }: { step: Step }) {
  if ("thinking" in step)
    return (
      <Fold title="Thinking">
        <div className="text-xs text-muted-foreground/70 whitespace-pre-wrap max-h-40 overflow-auto">
          {step.thinking}
        </div>
      </Fold>
    );
  const { name, input, result } = step;
  return (
    <Fold
      title={
        <>
          <span className="font-medium text-primary font-mono">{name}</span>
          <span className="min-w-0 truncate font-mono text-muted-foreground">
            {toolTarget(input).slice(0, 200)}
          </span>
          {result?.isError && <span className="text-red-400 text-[10px]">(error)</span>}
        </>
      }
    >
      <Output
        label="Input"
        text={typeof input === "string" ? input : JSON.stringify(input ?? {}, null, 2)}
      />
      {result && <Output label="Output" text={result.text} isError={result.isError} />}
    </Fold>
  );
}

const OUTPUT_LENGTH = 2000;

function Output({ label, text, isError }: { label: string; text: string; isError?: boolean }) {
  return (
    <div>
      <div className="text-[10px] text-muted-foreground/60 mb-1 uppercase tracking-wider">
        {label}
      </div>
      <pre
        className={`text-xs p-2 rounded-md overflow-x-auto max-h-48 overflow-y-auto font-mono ${isError ? "bg-red-500/[0.05] text-red-300" : "bg-muted"}`}
      >
        {text.slice(0, OUTPUT_LENGTH)}
        {text.length > OUTPUT_LENGTH && "\n... (truncated)"}
      </pre>
    </div>
  );
}

function Steps({ steps }: { steps: Step[] }) {
  if (steps.length === 1) return <StepBlock step={steps[0]} />;
  return (
    <Fold title={stepsTitle(steps)}>
      {steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps are only added at the end.
        <StepBlock key={index} step={step} />
      ))}
    </Fold>
  );
}

function UserMessage({ content, time }: { content: string; time: ReactNode }) {
  return (
    <div className="py-4">
      <div className="flex items-center gap-2 mb-2">
        <div className="w-6 h-6 rounded-full bg-primary/15 border border-primary/20 flex items-center justify-center">
          <span className="text-[10px] text-primary font-bold">U</span>
        </div>
        <span className="text-sm font-semibold text-primary">You</span>
        {time}
      </div>
      <div className="ml-8 text-sm whitespace-pre-wrap leading-relaxed">{content}</div>
    </div>
  );
}

function AssistantMessage({
  message: { content, steps, tokens, model },
  time,
}: {
  message: ConversationMessage;
  time: ReactNode;
}) {
  return (
    <div className={content ? "py-4" : "py-1"}>
      {content && (
        <div className="flex items-center gap-2 mb-2">
          <div className="w-6 h-6 rounded-full bg-violet-500/15 border border-violet-500/20 flex items-center justify-center">
            <span className="text-[10px] text-violet-400 font-bold">C</span>
          </div>
          <span className="text-sm font-semibold text-violet-400">Claude</span>
          {time}
          {model && (
            <span className="text-[10px] bg-muted/50 border border-border px-1.5 py-0.5 rounded font-mono">
              {model}
            </span>
          )}
        </div>
      )}
      <div className="ml-8 space-y-3">
        {content && <MarkdownRenderer content={content} />}
        {!!steps.length && <Steps steps={steps} />}
        {tokens && (
          <div className="flex gap-3 text-[11px] text-muted-foreground/50 font-mono">
            <span>{tokens.input.toLocaleString()} in</span>
            {!!tokens.cached && <span>{tokens.cached.toLocaleString()} cached</span>}
            <span>{tokens.output.toLocaleString()} out</span>
          </div>
        )}
      </div>
    </div>
  );
}

function SystemMessage({ content, time }: { content: string; time: ReactNode }) {
  if (content.length > 200)
    return (
      <Fold
        className="ml-8"
        title={
          <span className="truncate text-muted-foreground">system: {content.slice(0, 200)}</span>
        }
      >
        <div className="text-xs whitespace-pre-wrap max-h-96 overflow-auto">{content}</div>
      </Fold>
    );
  return (
    <div className="py-2 px-3 text-xs text-muted-foreground/60 flex items-center gap-2 border-l-2 border-amber-500/20 ml-8">
      <span className="font-medium text-amber-400/80 text-[10px] uppercase tracking-wider">
        system
      </span>
      <span>{content}</span>
      <span className="ml-auto">{time}</span>
    </div>
  );
}

function CommandBlock({
  command: { name, args, stdout, stderr },
  time,
}: {
  command: NonNullable<ConversationMessage["command"]>;
  time: ReactNode;
}) {
  return (
    <div className="py-2 ml-8">
      <div className="flex items-center gap-2">
        <ChevronRight className="h-3 w-3 text-muted-foreground/40" />
        <code className="text-sm font-mono font-semibold text-primary">{name}</code>
        {args && <span className="text-sm font-mono text-muted-foreground/70">{args}</span>}
        <span className="ml-auto">{time}</span>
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

/** The time of a message. It links to the same message in Logs. */
function MessageTime({ sessionId, id, date }: { sessionId: string; id: number; date: Date }) {
  const today = date.toDateString() === new Date().toDateString();
  return (
    <Link
      to={`/sessions/${sessionId}/logs?entry=${id}`}
      title={`${date.toLocaleString()}. Open in Logs`}
      className="text-[11px] text-muted-foreground/60 hover:underline"
    >
      {date.toLocaleString(undefined, {
        dateStyle: today ? undefined : "short",
        timeStyle: "medium",
      })}
    </Link>
  );
}
