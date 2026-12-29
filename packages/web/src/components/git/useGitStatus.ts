import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Status } from "./review";

type Result = { status: Status; error?: undefined } | { error: string };
type Listener = (result: Result) => void;

const polls = new Map<
  string,
  { listeners: Set<Listener>; load: (again?: boolean) => void; stop: () => void }
>();

function startPoll(sessionId: string) {
  const listeners = new Set<Listener>();
  let timer: ReturnType<typeof setTimeout>;
  let request: AbortController | undefined;
  const stop = () => {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  };
  const load = async (again = true) => {
    if (request && !again) return;
    stop();
    const current = new AbortController();
    request = current;
    timer = setTimeout(() => current.abort(new Error("Git took too long to answer.")), 15_000);
    const result = await api.getGitStatus(sessionId, current.signal).then(
      (status): Result => ({ status }),
      (error): Result => ({ error: error.message })
    );
    if (request !== current) return;
    stop();
    timer = setTimeout(load, 5000);
    for (const listener of listeners) listener(result);
  };
  return { listeners, load, stop };
}

/** One poll per session, shared by every part of the page that shows its Git status. */
export function useGitStatus(sessionId: string, active = true) {
  const [state, setState] = useState<{ status?: Status; error?: string; loading: boolean }>({
    loading: true,
  });
  useEffect(() => {
    if (!active) return;
    const poll = polls.get(sessionId) ?? startPoll(sessionId);
    polls.set(sessionId, poll);
    const listener: Listener = (result) =>
      setState((state) => ({ ...state, error: undefined, ...result, loading: false }));
    poll.listeners.add(listener);
    poll.load(false);
    return () => {
      setState((state) => ({ ...state, loading: true }));
      poll.listeners.delete(listener);
      if (poll.listeners.size) return;
      poll.stop();
      polls.delete(sessionId);
    };
  }, [sessionId, active]);
  const reload = useCallback(() => {
    setState((state) => ({ ...state, loading: true }));
    polls.get(sessionId)?.load();
  }, [sessionId]);
  return { ...state, reload };
}
