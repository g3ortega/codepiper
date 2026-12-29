import { Plus } from "lucide-react";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";

interface CreateWorkspaceDialogProps {
  onCreated: () => void;
}

export function CreateWorkspaceDialog({ onCreated }: CreateWorkspaceDialogProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [customName, setCustomName] = useState<string>();
  const [path, setPath] = useState("");
  const name = customName ?? (path.split("/").filter(Boolean).pop() ?? "").slice(0, 100);

  const handleCreate = async () => {
    if (!name.trim()) {
      toast.error("Workspace name is required");
      return;
    }
    if (!path.trim()) {
      toast.error("Path is required");
      return;
    }

    try {
      setCreating(true);
      await api.createWorkspace({ name: name.trim(), path });
      toast.success(`Workspace "${name}" created`);
      setOpen(false);
      setCustomName(undefined);
      setPath("");
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create workspace");
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="min-h-[44px]">
          <Plus className="h-4 w-4 mr-1.5" />
          New Workspace
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-16px)] max-w-md overflow-y-auto border-border bg-popover">
        <DialogHeader>
          <DialogTitle>Create Workspace</DialogTitle>
          <DialogDescription className="text-muted-foreground/60">
            Bookmark a directory for quick access when creating sessions.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div>
            <label
              htmlFor="new-workspace-name"
              className="text-xs font-medium text-muted-foreground mb-1.5 block"
            >
              Name
            </label>
            <Input
              id="new-workspace-name"
              placeholder="my-project"
              value={name}
              maxLength={100}
              onChange={(e) => setCustomName(e.target.value)}
              className="min-h-[44px] bg-background border-border text-base sm:text-sm"
            />
          </div>
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="new-workspace-path" className="text-sm font-medium">
                Directory path
              </label>
              <FolderPicker value={path} disabled={creating} onSelect={setPath} />
            </div>
            <Input
              id="new-workspace-path"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="/home/user/projects/my-project"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              className="min-h-[44px] bg-background border-border font-mono text-base sm:text-sm"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={handleCreate} disabled={creating} className="min-h-[44px]">
            {creating ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
