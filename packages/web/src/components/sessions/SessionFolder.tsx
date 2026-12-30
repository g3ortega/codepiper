import { sessionProject } from "@codepiper/core/src/sessionLibrary";
import { Check, ChevronDown, Copy, FolderOpen, GitBranch, X } from "lucide-react";
import { useState } from "react";
import { PathText } from "@/components/PathControls";
import { isActiveSession, truncate } from "@/lib/utils";
import type { Session } from "@/types/api";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

export function SessionFolder({ session, branch }: { session: Session; branch?: string }) {
  return (
    <Dialog>
      <DialogTrigger
        type="button"
        aria-label="Session folder and ID"
        title="View and copy the session folder and ID"
        className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md text-muted-foreground hover:text-foreground max-md:order-last max-md:ml-auto max-md:size-[44px] max-md:justify-center"
      >
        <FolderOpen size={16} aria-hidden />
        <span className="font-mono text-[11px] max-md:hidden">{truncate(session.id, 8)}</span>
        <ChevronDown size={14} className="max-md:hidden" aria-hidden />
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-16px)] !w-[calc(100%-16px)] max-w-md grid-cols-1 gap-3 overflow-y-auto rounded-xl bg-popover !p-4 [overflow-wrap:anywhere] sm:!p-5">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>Session folder and ID</DialogTitle>
          <DialogClose
            className="grid size-[44px] shrink-0 place-items-center rounded-md hover:bg-accent"
            aria-label="Close session details"
          >
            <X size={18} aria-hidden />
          </DialogClose>
        </div>
        <DialogDescription>
          {isActiveSession(session)
            ? "Paths on the machine running CodePiper."
            : "These paths were recorded at launch. The folders may have been removed."}
        </DialogDescription>
        {branch && (
          <p className="flex min-w-0 items-center gap-1.5 text-sm">
            <GitBranch size={16} className="shrink-0" aria-hidden />
            <span className="sr-only">Branch</span>
            <bdi>{branch === "HEAD" ? "Detached HEAD" : branch}</bdi>
          </p>
        )}
        <SessionPaths session={session} />
      </DialogContent>
    </Dialog>
  );
}

function SessionPaths({ session }: { session: Session }) {
  const [copy, setCopy] = useState<{ label: string; state: "pending" | "copied" | "failed" }>();
  const { root } = sessionProject(session);
  const worktree = root && root !== session.cwd;
  const items = [{ label: worktree ? "Worktree folder" : "Working directory", value: session.cwd }];
  if (worktree) items.push({ label: "Original repository", value: root });
  items.push({ label: "Session ID", value: session.id });

  async function copyValue(label: string, value: string) {
    setCopy({ label, state: "pending" });
    try {
      await navigator.clipboard.writeText(value);
      setCopy({ label, state: "copied" });
    } catch {
      setCopy({ label, state: "failed" });
    }
  }

  return (
    <dl className="divide-y border-t">
      {items.map(({ label, value }) => {
        const current = copy?.label === label ? copy.state : undefined;
        const action = label === "Session ID" ? "Copy session ID" : `Copy ${label.toLowerCase()}`;
        return (
          <div
            key={label}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 py-3 last:pb-0"
          >
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="col-start-1 mt-1">
              <bdi className="block select-all whitespace-pre-wrap font-mono text-sm [overflow-wrap:anywhere]">
                <PathText value={value} />
              </bdi>
            </dd>
            <dd className="col-start-2 row-span-2 row-start-1">
              <button
                type="button"
                aria-label={action}
                title={action}
                disabled={copy?.state === "pending"}
                onClick={() => copyValue(label, value)}
                className="grid size-[44px] place-items-center rounded-lg border text-muted-foreground hover:bg-accent disabled:opacity-60"
              >
                {current === "copied" ? (
                  <Check size={17} aria-hidden />
                ) : (
                  <Copy size={17} aria-hidden />
                )}
              </button>
            </dd>
            <dd className="col-span-2 text-sm text-muted-foreground" role="status">
              {current === "failed" && "Select the text above to copy it manually."}
              {current === "copied" && `${label} copied`}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
