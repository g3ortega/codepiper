import type { Editor as MonacoEditor } from "@monaco-editor/react";
import { CopyPlus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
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
import { useTheme } from "@/contexts/ThemeContext";
import { api } from "@/lib/api";
import type { Workflow } from "@/types/api";
import {
  formatDefinition,
  parseDefinition,
  starterDefinition,
  type WorkflowFormat,
  workflowError,
  workflowPayload,
} from "./workflowDefinition";

interface WorkflowEditorProps {
  original?: Workflow;
  workflows: Workflow[];
  onSaved: (workflow: Workflow) => void;
}

export function WorkflowEditor({ original, workflows, onSaved }: WorkflowEditorProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  function changeOpen(next: boolean) {
    if (saving || (!next && dirty && !window.confirm("Discard your unsaved workflow changes?")))
      return;
    setDirty(false);
    setOpen(next);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant={original ? "outline" : "default"} className="min-h-11 gap-2">
          {original ? (
            <CopyPlus aria-hidden="true" className="h-4 w-4" />
          ) : (
            <Plus aria-hidden="true" className="h-4 w-4" />
          )}
          {original ? "Edit as copy" : "New workflow"}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[95dvh] !max-w-3xl grid-cols-1 !gap-3 overflow-y-auto !p-4 sm:!p-5"
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{original ? "Edit a copy" : "New workflow"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {original
              ? `A new ID keeps ${original.id} and its runs unchanged.`
              : "Save a YAML or JSON definition, then run it separately."}{" "}
            The daemon stores this definition. Leave out secrets.
          </DialogDescription>
        </DialogHeader>
        <WorkflowDraft
          original={original}
          workflows={workflows}
          saving={saving}
          setSaving={setSaving}
          onChanged={() => setDirty(true)}
          onCancel={() => changeOpen(false)}
          onSaved={(workflow) => {
            setOpen(false);
            onSaved(workflow);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function WorkflowDraft({
  original,
  workflows,
  saving,
  setSaving,
  onChanged,
  onCancel,
  onSaved,
}: WorkflowEditorProps & {
  saving: boolean;
  setSaving: (value: boolean) => void;
  onChanged: () => void;
  onCancel: () => void;
}) {
  const { theme } = useTheme();
  const [id, setId] = useState(original ? `${original.id}-copy` : "");
  const [format, setFormat] = useState<WorkflowFormat>("yaml");
  const [text, setText] = useState(() => {
    if (!original) return formatDefinition(starterDefinition, "yaml");
    const definition: Workflow["definition"] = { ...original.definition, name: original.name };
    if (original.description !== undefined) definition.description = original.description;
    return formatDefinition(definition, "yaml");
  });
  const [error, setError] = useState("");
  const [plain, setPlain] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const [Editor, setEditor] = useState<typeof MonacoEditor | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (plain || Editor || unavailable) return;
    let active = true;
    // Configure bundled workers before mounting the React wrapper, which defaults to a CDN.
    import("@/lib/monacoSetup")
      .then(() => import("@monaco-editor/react"))
      .then(
        (module) => {
          if (active) setEditor(() => module.Editor);
        },
        () => {
          if (active) setUnavailable(true);
        }
      );
    return () => {
      active = false;
    };
  }, [plain, Editor, unavailable]);

  function updateText(value: string) {
    setText(value);
    setError("");
    onChanged();
  }

  function convert() {
    const next = format === "yaml" ? "json" : "yaml";
    try {
      updateText(formatDefinition(parseDefinition(text, format), next));
      setFormat(next);
    } catch (error) {
      setError(workflowError(error, "Could not convert the definition."));
    }
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const payload = workflowPayload(id.trim(), text, format, workflows);
      const { workflow } = await api.createWorkflow(payload);
      onSaved(workflow);
    } catch (error) {
      setError(
        workflowError(error, "Could not save the workflow. Check the definition and try again.")
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor="workflow-id" className="text-sm font-medium">
          Workflow ID
        </label>
        <Input
          id="workflow-id"
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            setError("");
            onChanged();
          }}
          className="min-h-11 font-mono !text-base"
          disabled={saving}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="workflow-id-hint"
          placeholder="review-changes"
        />
        <p id="workflow-id-hint" className="text-sm text-muted-foreground">
          Use letters, numbers, underscores and hyphens.
        </p>
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-x-3 mb-1">
          <span className="font-medium text-sm">Definition ({format.toUpperCase()})</span>
          <div className="flex flex-wrap items-center gap-x-3">
            {!unavailable && (
              <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={plain}
                  onChange={(event) => setPlain(event.target.checked)}
                />
                Plain text
              </label>
            )}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="min-h-11"
              onClick={convert}
              disabled={saving}
            >
              Convert to {format === "yaml" ? "JSON" : "YAML"}
            </Button>
          </div>
        </div>
        {unavailable && (
          <p role="status" className="mb-2 text-sm">
            The code editor could not load. You can still edit the text.
          </p>
        )}
        <div className="h-[clamp(10rem,calc(100dvh_-_25rem),24rem)] overflow-hidden rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
          {plain || unavailable ? (
            <textarea
              aria-label="Workflow definition"
              className="h-full w-full resize-none bg-background p-3 font-mono text-base focus:outline-none"
              value={text}
              onChange={(event) => updateText(event.target.value)}
              disabled={saving}
              spellCheck={false}
              autoCapitalize="off"
            />
          ) : Editor ? (
            <Editor
              language={format}
              theme={theme.monacoTheme}
              value={text}
              onChange={(value) => updateText(value ?? "")}
              options={{
                ariaLabel: "Workflow definition",
                readOnly: saving,
                tabFocusMode: true,
                automaticLayout: true,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: "on",
                tabSize: 2,
                links: false,
              }}
            />
          ) : (
            <p role="status" className="p-3 text-sm text-muted-foreground">
              Loading code editor…
            </p>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      <DialogFooter className="!flex-row flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={onCancel}
          disabled={saving}
        >
          Cancel
        </Button>
        <Button type="button" className="min-h-11" onClick={save} disabled={saving}>
          {saving ? "Saving…" : original ? "Save as new copy" : "Create workflow"}
        </Button>
      </DialogFooter>
    </>
  );
}
