import { Bookmark, BookmarkMinus, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { canResumeProviderSession } from "../../lib/providerCapabilities";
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
  onStatusChange: (sessionId: string, status: Session["status"]) => void;
}

export function SessionRowActions({ session, onStatusChange, onKeep }: SessionRowActionsProps) {
  const [loading, setLoading] = useState(false);

  const [confirm, setConfirm] = useState(false);
  const { id, kept } = session;
  const short = id.slice(0, 8);

  async function perform(action: "keep" | "release" | "stop" | "kill" | "resume" | "recover") {
    setLoading(true);
    try {
      if (action === "keep" || action === "release") {
        await onKeep(id, action === "keep");
        setConfirm(false);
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
            onSelect={() => (kept ? setConfirm(true) : void perform("keep"))}
            className="min-h-11 gap-2 text-sm"
          >
            {kept ? (
              <BookmarkMinus className="size-4" aria-hidden />
            ) : (
              <Bookmark className="size-4" aria-hidden />
            )}
            {kept ? "Stop keeping history…" : "Keep history"}
          </DropdownMenuItem>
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
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirm && !!kept} onOpenChange={setConfirm}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-md rounded-xl">
          <DialogTitle>Stop keeping history for {short}?</DialogTitle>
          <DialogDescription>
            This restores automatic cleanup on the daemon. If the session has already expired, the
            next cleanup can delete its messages and events. It won’t stop a running terminal.
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button className="min-h-11" variant="outline" disabled={loading}>
                Cancel
              </Button>
            </DialogClose>
            <Button className="min-h-11" onClick={() => void perform("release")} disabled={loading}>
              Allow cleanup
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
