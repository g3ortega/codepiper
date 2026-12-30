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
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import type { EnvSet } from "@/types/api";
import { EnvVarRows, newRow } from "./EnvVarRows";
import { envSetChanges } from "./envSetChanges";

interface EditEnvSetDialogProps {
  envSet: EnvSet;
  onClose: () => void;
  onUpdated: () => void;
}

export function EditEnvSetDialog({ envSet, onClose, onUpdated }: EditEnvSetDialogProps) {
  const saved = Object.keys(envSet.maskedVars);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(envSet.name);
  const [description, setDescription] = useState(envSet.description || "");
  const [rows, setRows] = useState(() =>
    saved.length > 0 ? saved.map((key) => newRow(key)) : [newRow()]
  );

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error("Name is required");
      return;
    }

    const { set, unset, missing } = envSetChanges(saved, rows);
    if (missing.length > 0) {
      toast.error(`Enter a value for ${missing.join(", ")}`);
      return;
    }

    try {
      setSaving(true);
      await api.updateEnvSet(envSet.id, {
        name: name.trim(),
        description: description.trim() || undefined,
        set,
        unset,
      });
      toast.success("Env set updated");
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update env set");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="border-border bg-popover max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Env Set</DialogTitle>
          <DialogDescription className="text-muted-foreground/60">
            Saved values are not shown. Leave a value empty to keep it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div>
            <span className="text-xs font-medium text-muted-foreground mb-1.5 block">Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="bg-background border-border"
            />
          </div>
          <div>
            <span className="text-xs font-medium text-muted-foreground mb-1.5 block">
              Description
            </span>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="bg-background border-border"
            />
          </div>

          <EnvVarRows rows={rows} onChange={setRows} saved={saved} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-cyan-600 hover:bg-cyan-700 text-white border-0"
          >
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
