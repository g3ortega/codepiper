import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import {
  clearAttempt,
  launchStateMessage,
  newReference,
  readAttempt,
  storeAttempt,
} from "@/lib/sessionAttempt";
import type { CreateSessionRequest, Session } from "@/types/api";
import { useSessionNavigation } from "../layout/SessionNavigation";
import { Button } from "../ui/button";
import { LaunchReference } from "./LaunchReference";
import { launchOutcomeUnknown } from "./sessionLaunch";

interface Attempt {
  id: string;
  sending: boolean;
  saved: boolean;
}

interface SessionLaunchContext {
  attempt?: Attempt;
  launch: (request: CreateSessionRequest) => Promise<Session>;
  dismiss: (id: string) => void;
}

const Context = createContext<SessionLaunchContext | null>(null);

function restore() {
  const id = readAttempt();
  return id ? { id, sending: false, saved: true } : undefined;
}

export function SessionLaunchProvider({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState<Attempt | undefined>(restore);
  const current = useRef(attempt?.id);
  const { upsertCreatedSession } = useSessionNavigation();

  const dismiss = useCallback((id: string) => {
    if (current.current !== id) return;
    current.current = undefined;
    clearAttempt(id);
    setAttempt(undefined);
  }, []);

  const launch = useCallback(
    async (request: CreateSessionRequest) => {
      if (current.current) throw new Error("Check the previous launch");
      const id = newReference();
      current.current = id;
      const saved = storeAttempt(id);
      setAttempt({ id, sending: true, saved });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45_000);
      try {
        const { session } = await api.createSession(request, controller.signal, id);
        if (typeof session?.id !== "string" || !/^[a-z0-9-]{1,128}$/i.test(session.id)) {
          throw new Error("Missing session identity");
        }
        upsertCreatedSession(session);
        dismiss(id);
        return session;
      } catch (reason) {
        if (launchOutcomeUnknown(reason)) setAttempt({ id, sending: false, saved });
        else dismiss(id);
        throw reason;
      } finally {
        clearTimeout(timeout);
      }
    },
    [dismiss, upsertCreatedSession]
  );

  const value = useMemo(() => ({ attempt, launch, dismiss }), [attempt, launch, dismiss]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSessionLaunch() {
  const value = useContext(Context);
  if (!value) throw new Error("Session launch requires SessionLaunchProvider");
  return value;
}

export function SessionLaunchNotice({ close }: { close?: () => void }) {
  const { attempt, dismiss } = useSessionLaunch();
  const navigate = useNavigate();
  const { refresh } = useSessionNavigation();
  const [confirm, setConfirm] = useState(false);
  const id = attempt?.id;
  const read = useMemo(
    () =>
      id && !attempt?.sending ? (signal: AbortSignal) => api.lookupSessionLaunch(id, signal) : null,
    [id, attempt?.sending]
  );
  const { data, pending, failed, retry } = useLaunchCheck(read);
  if (!(id && attempt) || attempt.sending) return null;

  const sessionId = data?.state === "registered" ? data.sessionId : undefined;
  const detail = pending
    ? "Checking the launch reference…"
    : failed
      ? "The launch check failed. A terminal may already be running."
      : !data
        ? "No matching record yet. The request may still be in flight, history may have expired, or the daemon may be older."
        : launchStateMessage(data);

  return (
    <section aria-label="Session launch recovery" className="rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">
        {sessionId ? "Found your session" : "Check your last session launch"}
      </h2>
      <p role="status" className="mt-1 text-muted-foreground">
        {detail}
      </p>
      <div className="mt-2">
        <LaunchReference key={id} id={id} />
      </div>
      {!attempt.saved && (
        <p className="mt-1 text-amber-800 dark:text-amber-300">
          Tab storage is unavailable. Save this reference before reloading.
        </p>
      )}
      {confirm && !pending && !sessionId && (
        <p className="mt-3 font-medium">
          Forget this reference? The existing request may still finish. A separate launch can start
          a second terminal.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {sessionId ? (
          <>
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                dismiss(id);
                close?.();
                void refresh();
                navigate(`/sessions/${sessionId}/terminal`);
              }}
            >
              Open matched session
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => dismiss(id)}
            >
              Dismiss
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              disabled={pending}
              className="min-h-11"
              onClick={() => {
                setConfirm(false);
                retry();
                void refresh();
              }}
            >
              {pending ? "Checking…" : "Check again"}
            </Button>
            {!pending && data?.state !== "starting" && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  if (confirm) {
                    setConfirm(false);
                    dismiss(id);
                  } else setConfirm(true);
                }}
              >
                {confirm ? "Forget reference" : "Set aside"}
              </Button>
            )}
            {confirm && (
              <Button
                type="button"
                variant="ghost"
                className="min-h-11"
                onClick={() => setConfirm(false)}
              >
                Keep checking
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
