import { useEffect, useReducer, useState } from "react";

type Read<T> = (signal: AbortSignal) => Promise<T>;

export function useLaunchCheck<T>(read: Read<T> | null, delay = 0) {
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  const [result, setResult] = useState<{
    read: Read<T>;
    attempt: number;
    data?: T;
    failed: boolean;
  }>();

  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(async () => {
      const timeout = setTimeout(() => controller.abort(), 12_000);
      try {
        const data = await read(controller.signal);
        if (active) setResult({ read, attempt, data, failed: false });
      } catch {
        if (active) setResult({ read, attempt, failed: true });
      } finally {
        clearTimeout(timeout);
      }
    }, delay);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [read, delay, attempt]);

  // A changed input must invalidate the previous result even before its effect runs.
  const current = result?.read === read && result.attempt === attempt ? result : undefined;
  return {
    data: current?.data,
    pending: read !== null && !current,
    failed: current?.failed ?? false,
    retry,
  };
}
