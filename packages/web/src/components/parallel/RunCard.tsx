import type { LaunchModel } from "@codepiper/core/src/launchModel";
import { modelLabel } from "@codepiper/core/src/launchModel";
import type {
  ParallelCandidate,
  ParallelRetainedCandidate,
  ParallelRunSlot,
} from "@codepiper/core/src/parallel";
import { Copy, GitBranch, GitCommitHorizontal, SquareTerminal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { statusLabels } from "@/components/layout/sessionOrder";
import { ProviderBadge } from "@/components/sessions/ProviderBadge";
import { cn } from "@/lib/utils";
import { letter } from "./changeSet";
import { warningStyle } from "./LaunchForm";
import { memberStatus, outcomes } from "./runSlots";

const action =
  "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function reason(slot: ParallelRunSlot) {
  const name = letter(slot.index);
  switch (slot.state) {
    case "starting":
      return `Terminal ${name} is still starting. Wait for the daemon to finish.`;
    case "interrupted":
      return `The daemon stopped before it confirmed terminal ${name}.`;
    case "failed":
      return `Terminal ${name} did not start.`;
    case "expired":
      return "Session history expired. Git may still have the checkout.";
    case "unknown":
      return "This older run has no record for this terminal.";
    default:
      return "Session details are unavailable. Refresh to check again.";
  }
}

function PathDetails({ path, available }: { path: string; available: boolean }) {
  const [result, setResult] = useState<"copied" | "failed" | "pending">();
  async function copy() {
    setResult("pending");
    try {
      await navigator.clipboard.writeText(path);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }
  return (
    <details className="text-xs text-muted-foreground" onToggle={() => setResult(undefined)}>
      <summary className="cursor-pointer py-2">
        {available ? "Checkout path" : "Planned path"}
      </summary>
      <code className="block select-all break-all py-1 text-foreground">{path}</code>
      {available && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={action} onClick={copy} disabled={result === "pending"}>
            <Copy aria-hidden size={14} /> Copy path
          </button>
          <span role="status">
            {result === "copied"
              ? "Copied"
              : result === "failed"
                ? "Select the path above to copy it manually."
                : ""}
          </span>
        </div>
      )}
    </details>
  );
}

function Changes({ checkout }: { checkout: ParallelRetainedCandidate }) {
  const added = checkout.files.reduce((sum, file) => sum + file.additions, 0);
  const deleted = checkout.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm tabular-nums">
      <span>{checkout.files.length} tracked</span>
      <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>
      <span className="text-rose-700 dark:text-rose-400">−{deleted}</span>
      {checkout.untracked.length > 0 && (
        <span className="text-muted-foreground">{checkout.untracked.length} new</span>
      )}
    </div>
  );
}

export function RunCard({
  slot,
  model,
  member,
  retained,
  base,
  revision,
}: {
  slot: ParallelRunSlot;
  model?: LaunchModel | null;
  member?: ParallelCandidate;
  retained?: ParallelRetainedCandidate;
  base: string;
  revision: number;
}) {
  const { statuses } = useSessionNavigation();
  const checkout = member ?? retained;
  const status = member && memberStatus(member, statuses, revision);
  const stopped = status === "STOPPED" || status === "CRASHED";
  const link = member && `/sessions/${encodeURIComponent(member.id)}`;
  const name = letter(slot.index);
  const path = checkout?.cwd ?? slot.cwd;
  const branch = checkout?.currentBranch ?? checkout?.branch ?? slot.branch;
  const available =
    !!checkout && !checkout.error && slot.checkout !== "missing" && slot.checkout !== "unverified";
  const failed = slot.state === "failed" || slot.state === "interrupted";
  return (
    <article
      aria-label={`Terminal ${name}`}
      className="flex min-w-0 flex-col rounded-xl border bg-card"
    >
      <div className="flex flex-wrap items-center gap-2 p-4 pb-2">
        <span className="grid size-7 place-items-center rounded-md border bg-muted font-mono text-xs font-semibold">
          {name}
        </span>
        <ProviderBadge provider={slot.provider} />
        <span
          className={cn(
            "ml-auto text-xs",
            failed || status?.startsWith("NEEDS_") || status === "CRASHED"
              ? "font-medium text-amber-800 dark:text-amber-300"
              : "text-muted-foreground"
          )}
        >
          {status ? statusLabels[status] : outcomes[slot.state]}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-2 px-4 pb-3 pt-2">
        {modelLabel(model) && (
          <p className="text-xs break-all text-muted-foreground">Requested · {modelLabel(model)}</p>
        )}
        {!member && (
          <p role={failed ? "alert" : "status"} className="text-sm">
            {reason(slot)}
          </p>
        )}
        {branch && (
          <span className="break-all font-mono text-xs">
            {!available && "Planned branch · "}
            {branch}
          </span>
        )}
        {checkout?.currentBranch && checkout.currentBranch !== checkout.branch && (
          <p className={warningStyle}>Branch changed from {checkout.branch}</p>
        )}
        {checkout?.error && <p className={warningStyle}>{checkout.error}</p>}
        {!member && slot.state !== "starting" && (
          <p className="text-xs leading-5 text-muted-foreground">
            {available ? (
              "Checkout retained. Compare files below or open the path locally."
            ) : (
              <>
                {slot.checkout === "missing"
                  ? "No checkout was found. "
                  : slot.checkout === "unverified"
                    ? "Git couldn’t verify this checkout. "
                    : ""}
                Check <code className="select-all">git worktree list</code> in the source
                repository.
              </>
            )}
          </p>
        )}
        {available && <Changes checkout={checkout} />}
        {path && <PathDetails key={path} path={path} available={available} />}
      </div>
      {member && link && (
        <div className="mt-1 flex flex-wrap border-t p-1">
          <Link to={`${link}/terminal`} className={cn(action, "text-foreground")}>
            <SquareTerminal aria-hidden size={14} />
            {stopped ? "History" : "Terminal"}
          </Link>
          {available && (
            <>
              <Link className={action} to={`${link}/git`}>
                <GitBranch aria-hidden size={14} /> Working changes
              </Link>
              {member.head && member.head !== base && (
                <Link className={action} to={`${link}/git?base=${base}`}>
                  <GitCommitHorizontal aria-hidden size={14} /> Review commits
                </Link>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}
