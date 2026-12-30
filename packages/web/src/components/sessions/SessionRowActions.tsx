import { Bookmark, BookmarkMinus, Download, MoreHorizontal, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import {
  canResumeProviderSession,
  getProviderInfo,
  supportsSessionHistoryViews,
} from "../../lib/providerCapabilities";
import { isActiveSession } from "../../lib/utils";
import type { Session } from "../../types/api";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

interface SessionRowActionsProps {
  session: Session;
  onKeep: (sessionId: string, kept: boolean) => Promise<void>;
  onDelete: (sessionId: string) => Promise<void>;
  onStatusChange: (sessionId: string, status: Session["status"]) => void;
}

export function SessionRowActions({
  session,
  onStatusChange,
  onKeep,
  onDelete,
}: SessionRowActionsProps) {
  const [loading, setLoading] = useState(false);
  const [confirm, setConfirm] = useState<"release" | "delete">();
  const [exporting, setExporting] = useState(false);
  const { id, kept } = session;
  const short = id.slice(0, 8);

  async function perform(
    action: "keep" | "release" | "delete" | "stop" | "kill" | "resume" | "recover"
  ) {
    setLoading(true);
    try {
      if (action === "delete") {
        await onDelete(id);
        toast.success(`Deleted the saved history of ${short}.`);
        return;
      }
      if (action === "keep" || action === "release") {
        await onKeep(id, action === "keep");
        setConfirm(undefined);
        toast.success(
          action === "keep"
            ? `Automatic cleanup will skip ${short}.`
            : `Automatic cleanup applies to ${short} again.`
        );
        return;
      }
      if (action === "resume" || action === "recover") {
        const result =
          action === "resume" ? await api.resumeSession(id) : await api.recoverSession(id);
        onStatusChange(id, result.session.status);
      } else {
        if (action === "stop") await api.stopSession(id);
        else await api.killSession(id);
        onStatusChange(id, "STOPPED");
      }
      const result = { resume: "resumed", recover: "recovered", stop: "stopped", kill: "killed" };
      toast.success(`Session ${short} ${result[action]}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Couldn’t update session ${short}.`);
    } finally {
      setLoading(false);
    }
  }

  const active = isActiveSession(session);
  const canResume = canResumeProviderSession(session);
  const canRecover = session.status === "STOPPED" || session.status === "CRASHED";

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`More actions for session ${short}`}
            disabled={loading}
            className="min-h-11 min-w-11 hover:bg-accent"
          >
            <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="border-border bg-popover">
          <DropdownMenuItem
            onSelect={() => (kept ? setConfirm("release") : void perform("keep"))}
            className="min-h-11 gap-2 text-sm"
          >
            {kept ? (
              <BookmarkMinus className="size-4" aria-hidden />
            ) : (
              <Bookmark className="size-4" aria-hidden />
            )}
            {kept ? "Stop keeping history…" : "Keep history"}
          </DropdownMenuItem>
          {supportsSessionHistoryViews(getProviderInfo(session.provider).capabilities) && (
            <DropdownMenuItem
              onSelect={() => setExporting(true)}
              className="min-h-11 gap-2 text-sm"
            >
              <Download className="size-4" aria-hidden />
              Export conversation…
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {canResume && (
            <DropdownMenuItem onSelect={() => void perform("resume")} className="min-h-11 text-sm">
              Resume (Provider)
            </DropdownMenuItem>
          )}
          {canRecover && (
            <DropdownMenuItem onSelect={() => void perform("recover")} className="min-h-11 text-sm">
              Recover (Tmux)
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => void perform("stop")}
            disabled={!active || loading}
            className="min-h-11 text-sm"
          >
            Stop
          </DropdownMenuItem>
          <DropdownMenuSeparator className="bg-accent" />
          <DropdownMenuItem
            onSelect={() => void perform("kill")}
            disabled={!active || loading}
            className="min-h-11 text-destructive text-sm focus:text-destructive"
          >
            Kill
          </DropdownMenuItem>
          {canRecover && !kept && (
            <DropdownMenuItem
              onSelect={() => setConfirm("delete")}
              className="min-h-11 gap-2 text-destructive text-sm focus:text-destructive"
            >
              <Trash2 className="size-4" aria-hidden />
              Delete history…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={exporting} onOpenChange={setExporting}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-md rounded-xl">
          <DialogTitle>Export the conversation of {short}?</DialogTitle>
          <DialogDescription>
            The file has every message, command and tool output, so it can contain passwords and
            keys. Read it before you share it. Markdown is for reading and leaves thinking out. JSON
            has the whole transcript.
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button className="min-h-11" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            {(["json", "md"] as const).map((format) => (
              <DialogClose key={format} asChild>
                <a
                  href={api.exportUrl(id, format)}
                  download
                  className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  {format === "md" ? "Save Markdown" : "Save JSON"}
                </a>
              </DialogClose>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(undefined)}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-md rounded-xl">
          <DialogTitle>
            {confirm === "delete" ? "Delete" : "Stop keeping"} history for {short}?
          </DialogTitle>
          <DialogDescription>
            {confirm === "delete"
              ? "This removes its messages, events and usage from CodePiper, with what finished workflow runs read from it. It cannot be undone. Worktrees and the conversation files Claude, Codex or OpenCode saved stay on disk."
              : "If this daemon has a cleanup cutoff and the session is older, the next cleanup deletes its messages and events. It won’t stop a running terminal."}
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button className="min-h-11" variant="outline" disabled={loading}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              className="min-h-11"
              variant={confirm === "delete" ? "destructive" : "default"}
              onClick={() => confirm && void perform(confirm)}
              disabled={loading}
            >
              {confirm === "delete" ? "Delete history" : "Allow cleanup"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
