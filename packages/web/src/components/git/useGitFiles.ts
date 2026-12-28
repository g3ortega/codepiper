import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import type { GitLogEntry } from "@/types/api";
import { comparisonFiles, type ReviewFile, type Status, workingFiles } from "./review";

export type Source = { kind: "changes"; base?: string } | { kind: "commits"; commit?: string };

export function useGitFiles(
  { sessionId, active }: { sessionId: string; active: boolean },
  source: Source,
  refresh: number
) {
  const [status, setStatus] = useState<Status>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<GitLogEntry[]>([]);
  const [logError, setLogError] = useState(false);
  const [comparison, setComparison] = useState<{
    id: string;
    files: ReviewFile[];
    error?: string;
  }>();
  const base = source.kind === "changes" ? source.base : undefined;
  const ref = source.kind === "commits" ? source.commit : base ? "HEAD" : undefined;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const loadStatus = async () => {
      try {
        const result = await api.getGitStatus(sessionId);
        if (cancelled) return;
        setStatus(result);
        setError(undefined);
      } catch (error) {
        if (!cancelled)
          setError(error instanceof Error ? error.message : "Could not read Git status.");
      } finally {
        if (!cancelled) {
          setLoading(false);
          timer = setTimeout(loadStatus, 5000);
        }
      }
    };
    if (refresh) setLoading(true);
    void loadStatus();
    void api.getGitBranches(sessionId).then(
      (result) => {
        if (!cancelled) setBranches(result.branches);
      },
      () => {
        if (!cancelled) setBranches([]);
      }
    );
    void api.getGitLog(sessionId, 100).then(
      (result) => {
        if (cancelled) return;
        setCommits(result.log);
        setLogError(false);
      },
      () => {
        if (!cancelled) setLogError(true);
      }
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sessionId, active, refresh]);

  const id = JSON.stringify([base, ref, base && status?.head, refresh]);
  const ready = !base || !!status;
  useEffect(() => {
    if (!(active && ref && ready)) return;
    let cancelled = false;
    void api
      .getGitDiffStat(sessionId, ref, base)
      .then((result) => {
        if (!cancelled) setComparison({ id, files: comparisonFiles(result, ref, base) });
      })
      .catch((error) => {
        if (!cancelled)
          setComparison({
            id,
            files: [],
            error: error instanceof Error ? error.message : "Comparison failed.",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, active, id, base, ref, ready]);

  const working = useMemo(() => (status ? workingFiles(status) : []), [status]);
  const pending = !!ref && comparison?.id !== id;
  return {
    status,
    branches,
    commits,
    logError,
    loading,
    error: error ?? (ref && !pending ? comparison?.error : undefined),
    pending,
    files: ref
      ? pending
        ? []
        : (comparison?.files ?? [])
      : source.kind === "changes"
        ? working
        : [],
  };
}
