import { BookmarkPlus, Plus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { FolderPicker } from "@/components/FolderPicker";
import { PathText } from "@/components/PathControls";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, mayHaveArrived } from "@/lib/api";
import type { Workspace } from "@/types/api";

interface CreateWorkspaceDialogProps {
  folder?: string;
  onCreated: (workspace: Workspace) => void;
}

export function CreateWorkspaceDialog({ folder, onCreated }: CreateWorkspaceDialogProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [customName, setCustomName] = useState<string>();
  const [typedPath, setPath] = useState("");
  const path = folder ?? typedPath;
  const nameId = useId();
  const pathId = useId();
  const name = customName ?? (path.split("/").filter(Boolean).pop() ?? "").slice(0, 100);

  function finish(workspace: Workspace) {
    toast.success(`Saved workspace “${workspace.name}”`);
    setOpen(false);
    setCustomName(undefined);
    setPath("");
    setChecking(false);
    onCreated(workspace);
  }

  async function save() {
    if (creating || !name.trim() || !path.trim()) return;
    setCreating(true);
    setError("");
    try {
      if (!checking) {
        try {
          const result = await api.createWorkspace(
            { name: name.trim(), path },
            AbortSignal.timeout(12_000)
          );
          finish(result.workspace);
          return;
        } catch (err) {
          if (!mayHaveArrived(err)) {
            setError(err instanceof Error ? err.message : "Could not save this workspace.");
            return;
          }
        }
      }
      // A lost response can hide a successful save. Only read until we know the outcome.
      const result = await api.getWorkspaces(AbortSignal.timeout(12_000));
      const found = result.workspaces.find((entry) => entry.name === name.trim());
      if (found?.path === path) return finish(found);
      setChecking(false);
      setError(
        found
          ? "Another folder uses this name. Choose a different name."
          : "This workspace isn’t in the list. You can try saving again."
      );
    } catch {
      setChecking(true);
      setError("Couldn’t confirm the save. Check the workspace list when you’re connected.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (creating) return;
        if (!(next || checking)) {
          setError("");
          if (folder) setCustomName(undefined);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        {folder ? (
          <Button
            type="button"
            variant="ghost"
            className="min-h-[44px] gap-1.5 px-1.5 text-primary"
          >
            <BookmarkPlus size={16} aria-hidden /> Save workspace
          </Button>
        ) : (
          <Button type="button" className="min-h-[44px]">
            <Plus className="h-4 w-4 mr-1.5" />
            New Workspace
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-16px)] !w-[calc(100%-16px)] max-w-md grid-cols-1 overflow-y-auto rounded-xl border-border bg-popover !p-4 [overflow-wrap:anywhere] sm:!p-6">
        <DialogHeader>
          <DialogTitle>{folder ? "Save workspace" : "Create Workspace"}</DialogTitle>
          <DialogDescription>
            {folder
              ? "Save this folder for future sessions. Your launch settings stay here."
              : "Bookmark a directory for quick access when creating sessions."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void save();
          }}
        >
          {folder && (
            <bdi className="block max-h-[24dvh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 font-mono text-sm [overflow-wrap:anywhere]">
              <PathText value={folder} />
            </bdi>
          )}
          <div>
            <label
              htmlFor={nameId}
              className="text-xs font-medium text-muted-foreground mb-1.5 block"
            >
              Name
            </label>
            <Input
              id={nameId}
              dir="auto"
              readOnly={creating || checking}
              placeholder="my-project"
              value={name}
              maxLength={100}
              onChange={(e) => {
                setError("");
                setCustomName(e.target.value);
              }}
              className="min-h-[44px] bg-background border-border text-base sm:text-sm"
            />
          </div>
          {!folder && (
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                <label htmlFor={pathId} className="text-sm font-medium">
                  Directory path
                </label>
                <FolderPicker
                  value={path}
                  disabled={creating || checking}
                  onSelect={(value) => {
                    setError("");
                    setPath(value);
                  }}
                />
              </div>
              <Input
                id={pathId}
                readOnly={creating || checking}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="/home/user/projects/my-project"
                value={path}
                onChange={(e) => {
                  setError("");
                  setPath(e.target.value);
                }}
                className="min-h-[44px] bg-background border-border font-mono text-base sm:text-sm"
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <DialogClose asChild>
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={creating}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={creating || !name.trim() || !path.trim()}
              className="h-auto min-h-[44px]"
            >
              {checking
                ? "Check saved workspaces"
                : creating
                  ? "Saving…"
                  : folder
                    ? "Save"
                    : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
