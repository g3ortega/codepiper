import {
  MAX_SESSION_TAG_LENGTH,
  MAX_SESSION_TAGS,
  normalizeSessionTags,
} from "@codepiper/core/src/sessionLibrary";
import { type FormEvent, useId, useRef, useState } from "react";
import { toast } from "sonner";
import type { Session } from "../../types/api";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

export interface TagEdit {
  session: Session;
  name: string;
  trigger: HTMLButtonElement;
}

interface SessionTagEditorProps {
  edit: TagEdit;
  onSave: (id: string, tags: string[]) => Promise<void>;
  onClose: () => void;
  focusSearch: () => void;
}

export function SessionTagEditor({ edit, onSave, onClose, focusSearch }: SessionTagEditorProps) {
  const [draft, setDraft] = useState(() => edit.session.tags?.join(", ") ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError("");
    try {
      const tags = normalizeSessionTags(draft.trim() ? draft.split(",") : []);
      setSaving(true);
      await onSave(edit.session.id, tags);
      toast.success(tags.length ? "Tags saved" : "Tags cleared", {
        position: "top-center",
        duration: 1800,
      });
      onClose();
    } catch (err) {
      setSaving(false);
      setError(err instanceof Error ? err.message : "Could not save tags. Try again.");
      input.current?.focus();
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !(open || saving) && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto overscroll-contain border-border bg-popover"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (edit.trigger.isConnected) edit.trigger.focus();
          else focusSearch();
        }}
      >
        <DialogHeader className="min-w-0">
          <DialogTitle>Edit session tags</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            <bdi>{edit.name}</bdi> · {edit.session.id.slice(0, 8)}
          </DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={save}>
          <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <label htmlFor={id} className="text-sm font-medium">
                Tags separated by commas
              </label>
              <button
                type="button"
                className="min-h-11 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground disabled:opacity-50"
                disabled={saving || !draft}
                onClick={() => {
                  setDraft("");
                  setError("");
                  input.current?.focus();
                }}
              >
                Clear tags
              </button>
            </div>
            <Input
              id={id}
              ref={input}
              className="min-w-0 min-h-11 text-base"
              aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
              aria-invalid={Boolean(error)}
              value={draft}
              readOnly={saving}
              autoComplete="off"
              placeholder="release, needs review"
              onChange={(event) => {
                setDraft(event.target.value);
                setError("");
              }}
            />
            <p id={`${id}-hint`} className="text-sm text-muted-foreground">
              Use up to {MAX_SESSION_TAGS} tags of {MAX_SESSION_TAG_LENGTH} characters each. Tags
              are saved in lowercase. Leave the field empty to clear all tags.
            </p>
            {error && (
              <p id={`${id}-error`} role="alert" className="text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" className="min-h-11" disabled={saving}>
              {saving ? "Saving…" : "Save tags"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
