import { useState } from "react";
import { toast } from "sonner";
import { FolderPicker } from "@/components/FolderPicker";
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
import type { Workspace } from "@/types/api";

interface EditWorkspaceDialogProps {
  workspace: Workspace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => void;
}

export function EditWorkspaceDialog({
  workspace,
  open,
  onOpenChange,
  onUpdated,
}: EditWorkspaceDialogProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(workspace.name);
  const [path, setPath] = useState(workspace.path);

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error("Workspace name is required");
      return;
    }
    if (!path.trim()) {
      toast.error("Path is required");
      return;
    }

    try {
      setSaving(true);
      await api.updateWorkspace(workspace.id, {
        name: name.trim(),
        path,
      });
      toast.success("Workspace updated");
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update workspace");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-16px)] max-w-md overflow-y-auto border-border bg-popover">
        <DialogHeader>
          <DialogTitle>Edit Workspace</DialogTitle>
          <DialogDescription className="text-muted-foreground/60">
            Update workspace name or directory path.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div>
            <label
              htmlFor="edit-workspace-name"
              className="text-xs font-medium text-muted-foreground mb-1.5 block"
            >
              Name
            </label>
            <Input
              id="edit-workspace-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              className="min-h-[44px] bg-background border-border text-base sm:text-sm"
            />
          </div>
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="edit-workspace-path" className="text-sm font-medium">
                Directory path
              </label>
              <FolderPicker value={path} disabled={saving} onSelect={setPath} />
            </div>
            <Input
              id="edit-workspace-path"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              className="min-h-[44px] bg-background border-border font-mono text-base sm:text-sm"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving} className="min-h-[44px]">
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
