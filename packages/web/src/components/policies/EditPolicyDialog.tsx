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
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { Policy } from "@/types/api";
import { PolicyFields, type PolicyForm } from "./PolicyFields";

interface EditPolicyDialogProps {
  policy: Policy;
  onClose: () => void;
  onSaved: () => void;
}

export function EditPolicyDialog({ policy, onClose, onSaved }: EditPolicyDialogProps) {
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<PolicyForm>({
    name: policy.name,
    description: policy.description || "",
    priority: policy.priority,
    enabled: policy.enabled,
    rules: policy.rules,
  });

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error("Policy name is required");
      return;
    }

    try {
      setSaving(true);
      await api.updatePolicy(policy.id, {
        name: form.name,
        description: form.description || undefined,
        priority: form.priority,
        enabled: form.enabled,
        rules: form.rules,
      });
      toast.success("Policy updated");
      onClose();
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update policy");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="min-w-0 !max-w-2xl grid-cols-1 max-h-[94dvh] overflow-y-auto !gap-3 !p-4 sm:!p-5 border-border bg-popover">
        <DialogHeader>
          <DialogTitle>Edit Policy</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {policy.sessionId ? (
              <>
                This policy applies only to session{" "}
                <bdi className="font-mono [overflow-wrap:anywhere]">{policy.sessionId}</bdi> when
                enabled.
              </>
            ) : (
              "This global policy can apply to all sessions when enabled."
            )}
          </DialogDescription>
        </DialogHeader>

        <PolicyFields form={form} setForm={setForm} disabled={saving} />

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="outline"
            onClick={onClose}
            disabled={saving}
            className="min-h-11 border-border"
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving}
            className="min-h-11 bg-cyan-600 hover:bg-cyan-700 text-white border-0"
          >
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
