import { isLaunchId } from "@codepiper/core/src/sessionLaunch";
import { ArrowRight, Search, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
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
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { launchStateMessage } from "@/lib/sessionAttempt";

async function findRun(reference: string, signal: AbortSignal) {
  const { groups } = await api.parallelGroups(signal);
  const matches = groups.filter((group) => group.launchId === reference);
  if (!matches.length) return null;
  const [run] = matches;
  if (matches.length !== 1 || !run || !isLaunchId(run.id) || typeof run.label !== "string") {
    throw new Error("Could not verify the run for this reference.");
  }
  return run;
}

const linkStyle =
  "inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-primary underline underline-offset-4";

function Lookup() {
  const inputId = useId();
  const [value, setValue] = useState("");
  const [submitted, setSubmitted] = useState("");
  const reference = value.trim().toLowerCase();
  const valid = isLaunchId(reference);
  const invalid = !!value && !valid;
  const lookupSession = useMemo(
    () => (submitted ? (signal: AbortSignal) => api.lookupSessionLaunch(submitted, signal) : null),
    [submitted]
  );
  const lookupRun = useMemo(
    () => (submitted ? (signal: AbortSignal) => findRun(submitted, signal) : null),
    [submitted]
  );
  const session = useLaunchCheck(lookupSession);
  const run = useLaunchCheck(lookupRun);
  const pending = session.pending || run.pending;
  const noMatch = session.data === null && run.data === null;
  const sessionId = session.data?.state === "registered" ? session.data.sessionId : undefined;

  return (
    <DialogContent className="max-h-[calc(100dvh-24px)] !w-[calc(100%-24px)] grid-cols-1 overflow-y-auto overscroll-contain rounded-xl p-4 sm:p-6">
      <DialogHeader className="flex-row items-start justify-between gap-2 text-left">
        <div className="space-y-2 pt-2">
          <DialogTitle>Find a launch</DialogTitle>
          <DialogDescription>
            Paste the reference from another tab or the CLI. This checks sessions and parallel runs
            on this daemon without starting anything.
          </DialogDescription>
        </div>
        <DialogClose asChild>
          <Button variant="ghost" className="size-11 shrink-0 !mt-0" aria-label="Close lookup">
            <X size={18} aria-hidden />
          </Button>
        </DialogClose>
      </DialogHeader>
      <form
        className="grid min-w-0 grid-cols-1 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || pending) return;
          if (submitted === reference) {
            session.retry();
            run.retry();
          } else setSubmitted(reference);
        }}
      >
        <label className="text-sm font-semibold" htmlFor={inputId}>
          Launch reference
        </label>
        <textarea
          id={inputId}
          rows={2}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          placeholder="xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx"
          className="field-sizing-content min-h-11 max-h-32 w-full min-w-0 resize-none break-all rounded-md border border-input bg-background px-3 py-2 font-mono text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-sm"
          aria-invalid={invalid}
          aria-describedby={invalid ? `${inputId}-error` : undefined}
          value={value}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (valid && !pending) event.currentTarget.form?.requestSubmit();
          }}
          onChange={(event) => {
            setValue(event.target.value);
            setSubmitted("");
          }}
        />
        {invalid && (
          <p id={`${inputId}-error`} className="text-sm text-destructive" role="alert">
            Use the full UUID v4 from the launch, including hyphens.
          </p>
        )}
        <Button type="submit" className="min-h-11 mt-1" disabled={!valid || pending}>
          {pending ? "Checking…" : "Check reference"}
        </Button>
      </form>
      {submitted && (
        <section
          aria-label="Launch results"
          aria-live="polite"
          className="space-y-3 border-t pt-4 text-sm"
        >
          {pending && (
            <p role="status" className="text-muted-foreground">
              {session.pending && run.pending
                ? "Checking sessions and runs…"
                : session.pending
                  ? "Checking sessions…"
                  : "Checking parallel runs…"}
            </p>
          )}
          {noMatch && (
            <p>
              No match on this daemon yet. The launch may still be in progress, or the record may
              have expired. Check again before starting another terminal.
            </p>
          )}
          {session.failed && (
            <p className="text-amber-800 dark:text-amber-300">
              Couldn’t verify the session. Check the connection and try again.
            </p>
          )}
          {run.failed && (
            <p className="text-amber-800 dark:text-amber-300">
              Couldn’t verify the parallel run. Check the connection and try again.
            </p>
          )}
          {session.data && (
            <div>
              <p>{launchStateMessage(session.data)}</p>
              {sessionId && (
                <Link className={linkStyle} to={`/sessions/${sessionId}/terminal`}>
                  Open session <ArrowRight size={16} aria-hidden />
                </Link>
              )}
            </div>
          )}
          {run.data && (
            <div>
              <p className="break-words">
                Parallel run <bdi className="font-semibold">{run.data.label}</bdi> ·{" "}
                <code>{run.data.id.slice(0, 8)}</code>
              </p>
              <Link className={linkStyle} to={`/parallel?run=${run.data.id}`}>
                Review run <ArrowRight size={16} aria-hidden />
              </Link>
            </div>
          )}
        </section>
      )}
    </DialogContent>
  );
}

export function FindLaunch() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="min-h-11 gap-2 px-3">
          <Search size={16} aria-hidden /> Find launch
        </Button>
      </DialogTrigger>
      {open && <Lookup />}
    </Dialog>
  );
}
