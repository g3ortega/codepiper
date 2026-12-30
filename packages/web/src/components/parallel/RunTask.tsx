import type { ParallelMember } from "@codepiper/core/src/parallel";
import { PencilLine } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { statusLabels } from "@/components/layout/sessionOrder";
import { ProviderBadge } from "@/components/sessions/ProviderBadge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { getInputDraft, hasInputDraft, setInputText } from "@/lib/terminalInputDrafts";
import { letter } from "./changeSet";
import { memberStatus } from "./runSlots";

interface RunTaskProps {
  members: ParallelMember[];
  revision: number;
  stale: boolean;
}

export function RunTask({ members, revision, stale }: RunTaskProps) {
  const { statuses, tmuxUnavailable, error } = useSessionNavigation();
  const [selected, setSelected] = useState<string[]>([]);
  const [task, setTask] = useState("");
  const [open, setOpen] = useState(false);
  const offline = stale || tmuxUnavailable || !!error;
  function unavailable(member: ParallelMember) {
    const status = memberStatus(member, statuses, revision);
    if (status !== "RUNNING") return statusLabels[status];
    const { delivery } = getInputDraft(member.id);
    if (delivery === "check") return "Check previous send";
    if (delivery === "sending") return "Sending";
    if (hasInputDraft(member.id)) return "Draft in progress";
    return null;
  }

  function show(next: boolean) {
    if (next && !task)
      setSelected(members.filter((member) => !unavailable(member)).map((member) => member.id));
    setOpen(next);
  }

  // Recheck on save. A terminal can stop or finish an earlier send while this dialog is open.
  function recipients() {
    return members.filter((member) => selected.includes(member.id) && !unavailable(member));
  }
  function save() {
    const targets = recipients();
    if (offline || !task.trim() || !targets.length) return;
    for (const { id } of targets) setInputText(id, task);
    toast.success(
      `Saved in ${targets.map(({ index }) => letter(index)).join(", ")}. Nothing sent.`
    );
    setTask("");
    setOpen(false);
  }

  const count = open ? recipients().length : 0;
  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild>
        <Button className="gap-2" disabled={offline || members.length === 0}>
          <PencilLine size={15} aria-hidden /> Draft task
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent className="max-h-[95dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Draft a shared task</DialogTitle>
            <DialogDescription>
              Open each terminal in this tab to review and send. Existing drafts stay untouched.
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-2 text-sm font-medium">
            Task
            <textarea
              className="min-h-24 rounded-lg border border-input bg-background p-3 text-base font-normal"
              rows={4}
              value={task}
              onChange={(event) => setTask(event.target.value)}
              autoComplete="off"
            />
          </label>
          <fieldset className="min-w-0">
            <legend className="text-sm font-medium">Terminals</legend>
            {members.map((member) => {
              const reason = unavailable(member);
              return (
                <label key={member.id} className="flex min-h-11 flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    disabled={offline || !!reason}
                    checked={!reason && selected.includes(member.id)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, member.id]
                          : selected.filter((id) => id !== member.id)
                      )
                    }
                  />
                  <span className="font-mono text-sm">{letter(member.index)}</span>
                  <ProviderBadge provider={member.provider} compact />
                  {reason && (
                    <span className="ml-auto text-xs text-muted-foreground">{reason}</span>
                  )}
                </label>
              );
            })}
          </fieldset>
          {offline && <p role="alert">Refresh the comparison to check terminal status.</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline" className="min-h-11">
                Close
              </Button>
            </DialogClose>
            <Button
              className="min-h-11"
              disabled={!(task.trim() && count) || offline}
              onClick={save}
            >
              Save {count} {count === 1 ? "draft" : "drafts"}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
