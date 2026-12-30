import { useCallback, useEffect, useRef, useState } from "react";

export function useComparisonRequest<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);

  const refresh = useCallback(() => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setLoading(true);
    const timeout = setTimeout(() => {
      if (current.current !== request || request.signal.aborted) return;
      request.abort();
      setLoading(false);
      setError("Timed out reading the comparison. Try again.");
    }, 30_000);
    load(request.signal)
      .then((value) => {
        if (request.signal.aborted) return;
        setData(value);
        setError("");
        setMissing(false);
      })
      .catch((reason) => {
        if (request.signal.aborted) return;
        if ([401, 403, 404, 410].includes(reason?.status)) setData(undefined);
        if (reason?.status === 404 || reason?.status === 410) setMissing(true);
        setError(reason instanceof Error ? reason.message : "Unable to read this run.");
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!request.signal.aborted) setLoading(false);
      });
  }, [load]);

  useEffect(() => {
    refresh();
    return () => current.current?.abort();
  }, [refresh]);

  return { data, error, missing, loading, refresh };
}
