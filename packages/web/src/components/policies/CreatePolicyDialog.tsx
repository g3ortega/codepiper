import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { PolicyFields, type PolicyForm } from "./PolicyFields";

interface CreatePolicyDialogProps {
  onCreated: () => void;
}

const EMPTY_FORM: PolicyForm = { name: "", description: "", priority: 0, enabled: true, rules: [] };

export function CreatePolicyDialog({ onCreated }: CreatePolicyDialogProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);

  const handleCreate = async () => {
    if (!form.name.trim()) {
      toast.error("Policy name is required");
      return;
    }
    if (form.rules.length === 0) {
      toast.error("At least one rule is required");
      return;
    }

    try {
      setCreating(true);
      await api.createPolicy({
        id: crypto.randomUUID(),
        sessionId: null,
        name: form.name,
        description: form.description || undefined,
        priority: form.priority,
        enabled: form.enabled,
        rules: form.rules,
      });
      toast.success("Policy created");
      setOpen(false);
      setForm(EMPTY_FORM);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create policy");
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="min-h-11 bg-cyan-600 hover:bg-cyan-700 text-white border-0">
          <Plus className="h-4 w-4 mr-1.5" />
          New Policy
        </Button>
      </DialogTrigger>
      <DialogContent className="min-w-0 !max-w-2xl grid-cols-1 max-h-[94dvh] overflow-y-auto !gap-3 !p-4 sm:!p-5 border-border bg-popover">
        <DialogHeader>
          <DialogTitle>Create Policy</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            This global policy can apply to all sessions when enabled.
          </DialogDescription>
        </DialogHeader>

        <PolicyFields form={form} setForm={setForm} disabled={creating} placeholders />

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={creating}
            className="min-h-11 border-border"
          >
            Cancel
          </Button>
          <Button
            onClick={handleCreate}
            disabled={creating}
            className="min-h-11 bg-cyan-600 hover:bg-cyan-700 text-white border-0"
          >
            {creating ? "Creating..." : "Create Policy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
