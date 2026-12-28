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
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { PolicyRule } from "@/types/api";
import { RuleEditor } from "./RuleEditor";

interface CreatePolicyDialogProps {
  onCreated: () => void;
}

export function CreatePolicyDialog({ onCreated }: CreatePolicyDialogProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: "",
    description: "",
    priority: 0,
    enabled: true,
    rules: [] as PolicyRule[],
  });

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
      setForm({ name: "", description: "", priority: 0, enabled: true, rules: [] });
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

        <div className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="grid grid-cols-1 gap-1.5">
              <label
                htmlFor="create-policy-name"
                className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
              >
                Name *
              </label>
              <Input
                id="create-policy-name"
                placeholder="My Policy"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className="min-h-11 border-border bg-muted/30 text-base sm:text-sm"
              />
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              <label
                htmlFor="create-policy-priority"
                className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
              >
                Priority
              </label>
              <Input
                id="create-policy-priority"
                type="number"
                value={form.priority}
                onChange={(e) =>
                  setForm((f) => ({ ...f, priority: parseInt(e.target.value, 10) || 0 }))
                }
                className="min-h-11 border-border bg-muted/30 text-base sm:text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            <label
              htmlFor="create-policy-desc"
              className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
            >
              Description
            </label>
            <Input
              id="create-policy-desc"
              placeholder="Optional description"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              className="min-h-11 border-border bg-muted/30 text-base sm:text-sm"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="enabled"
              checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              className="rounded border-border"
            />
            <label
              htmlFor="enabled"
              className="flex items-center min-h-11 text-sm text-muted-foreground"
            >
              Enabled
            </label>
          </div>

          <RuleEditor
            disabled={creating}
            rules={form.rules}
            onChange={(rules) => setForm((f) => ({ ...f, rules }))}
          />
        </div>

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
