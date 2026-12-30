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
import { EnvVarRows, newRow } from "./EnvVarRows";

interface CreateEnvSetDialogProps {
  onCreated: () => void;
}

export function CreateEnvSetDialog({ onCreated }: CreateEnvSetDialogProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState([newRow()]);

  const handleCreate = async () => {
    if (!name.trim()) {
      toast.error("Name is required");
      return;
    }

    const vars: Record<string, string> = {};
    for (const row of rows) {
      if (row.key.trim()) {
        vars[row.key.trim()] = row.value;
      }
    }

    if (Object.keys(vars).length === 0) {
      toast.error("At least one variable is required");
      return;
    }

    try {
      setCreating(true);
      await api.createEnvSet({
        name: name.trim(),
        description: description.trim() || undefined,
        vars,
      });
      toast.success(`Env set "${name}" created`);
      setOpen(false);
      setName("");
      setDescription("");
      setRows([newRow()]);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create env set");
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="bg-cyan-600 hover:bg-cyan-700 text-white border-0">
          <Plus className="h-4 w-4 mr-1.5" />
          New Env Set
        </Button>
      </DialogTrigger>
      <DialogContent className="border-border bg-popover max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Create Env Set</DialogTitle>
          <DialogDescription className="text-muted-foreground/60">
            Define a named collection of environment variables.
          </DialogDescription>
        </DialogHeader>

        <div className="border border-amber-500/20 bg-amber-500/[0.04] rounded-lg px-3 py-2.5">
          <p className="text-[11px] text-amber-300/80 leading-relaxed">
            Variables are encrypted at rest. Not intended for critical production secrets.
          </p>
        </div>

        <div className="space-y-4 py-1">
          <div>
            <span className="text-xs font-medium text-muted-foreground mb-1.5 block">Name</span>
            <Input
              placeholder="dev-api-keys"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="bg-background border-border"
            />
          </div>
          <div>
            <span className="text-xs font-medium text-muted-foreground mb-1.5 block">
              Description (optional)
            </span>
            <Input
              placeholder="API keys for development environment"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="bg-background border-border"
            />
          </div>

          <EnvVarRows rows={rows} onChange={setRows} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleCreate}
            disabled={creating}
            className="bg-cyan-600 hover:bg-cyan-700 text-white border-0"
          >
            {creating ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
