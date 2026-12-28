import { useCallback, useEffect, useRef, useState } from "react";

export function useComparisonRequest<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const current = useRef<AbortController | undefined>(undefined);

  const refresh = useCallback(() => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setLoading(true);
    setError("");
    load(request.signal)
      .then((value) => {
        if (!request.signal.aborted) setData(value);
      })
      .catch((reason) => {
        if (!request.signal.aborted)
          setError(reason instanceof Error ? reason.message : "Unable to read this run.");
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
  }, [load]);

  useEffect(() => {
    refresh();
    return () => current.current?.abort();
  }, [refresh]);

  return { data, error, loading, refresh };
}
