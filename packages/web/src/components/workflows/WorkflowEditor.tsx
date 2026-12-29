import type { Editor as MonacoEditor } from "@monaco-editor/react";
import { CopyPlus, FilePenLine, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
import { ApiError, api, mayHaveArrived } from "@/lib/api";
import type { Workflow } from "@/types/api";
import { saveWorkflow, storedWorkflow } from "./saveWorkflow";
import { useWorkflowDraft, type WorkflowDraft } from "./WorkflowDraftProvider";
import { StepTree } from "./WorkflowSequence";
import {
  convertDefinition,
  formatDefinition,
  isWorkflowId,
  type PlannedStep,
  parseDefinition,
  starterDefinition,
  workflowError,
  workflowPlan,
} from "./workflowDefinition";

interface WorkflowEditorProps {
  original?: Workflow;
  /** Saves the original under another ID. */
  copy?: boolean;
  /** Whether the saved workflows are on the page. */
  loaded: boolean;
  onSaved: (workflow: Workflow) => void;
  /** Another save got there first. */
  onChanged: (workflow: Workflow) => void;
}

function initialDraft(original?: Workflow, copy?: boolean): WorkflowDraft {
  if (!original)
    return { id: "", format: "yaml", text: formatDefinition(starterDefinition, "yaml") };
  const { id, name, description, definition, source, revision } = original;
  const saved = { ...definition, name, description: description ?? definition.description };
  return {
    ...(source ?? { format: "yaml", text: formatDefinition(saved, "yaml") }),
    ...(copy ? { id: `${id}-copy`, originalId: id } : { id, revision }),
  };
}

export function WorkflowEditor(props: WorkflowEditorProps) {
  const { original, copy, loaded, onSaved } = props;
  const [open, setOpen] = useState(false);
  const { draft, setDraft, saving } = useWorkflowDraft();
  if (!(loaded || draft)) return null;
  if (original && draft && !open) return null;
  const Icon = draft || (original && !copy) ? FilePenLine : original ? CopyPlus : Plus;
  const action = original ? (copy ? "Edit as copy" : "Edit") : "New workflow";

  function close() {
    if (!saving) setOpen(false);
  }

  function discard() {
    if (saving || (draft && !window.confirm("Discard your unsaved workflow changes?"))) return;
    setDraft(null);
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={original ? "outline" : "default"}
          className="min-h-11 gap-2"
          disabled={saving}
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
          {saving ? "Saving…" : draft ? "Resume draft" : action}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[95dvh] !max-w-3xl grid-cols-1 !gap-3 overflow-y-auto !p-4 sm:!p-5"
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        {open && (
          <DraftForm
            {...props}
            onPause={close}
            onDiscard={discard}
            onSaved={(workflow) => {
              setDraft(null);
              setOpen(false);
              onSaved(workflow);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DraftForm({
  original,
  copy,
  loaded,
  onPause,
  onDiscard,
  onSaved,
  onChanged,
}: WorkflowEditorProps & { onPause: () => void; onDiscard: () => void }) {
  const { theme } = useTheme();
  const { draft, setDraft, saving, setSaving } = useWorkflowDraft();
  const [initial] = useState(() => draft ?? initialDraft(original, copy));
  const current = draft ?? initial;
  const { id, originalId, revision, text, format, original: previous } = current;
  const [planned, setPlanned] = useState<{
    text: string;
    steps: PlannedStep[];
    checked: boolean;
  }>();
  const plan = planned?.text === text ? planned : undefined;
  const feedback = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [outdated, setOutdated] = useState(false);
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

  useEffect(() => {
    if (error || plan) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [error, plan]);

  function edit(value: WorkflowDraft) {
    if (saving) return;
    setError("");
    setOutdated(false);
    setDraft(value);
  }

  function updateText(value: string) {
    if (value !== text) edit({ ...current, text: value });
  }

  function changeSource(restore = false) {
    if (
      previous &&
      text !== current.converted &&
      !window.confirm(
        restore
          ? `Discard the ${format.toUpperCase()} edits and restore the original ${previous.format.toUpperCase()}?`
          : `Convert these edits? This replaces the original ${previous.format.toUpperCase()}, including its comments.`
      )
    )
      return;
    try {
      const source = restore && previous ? previous : convertDefinition(current);
      edit({ ...current, original: undefined, converted: undefined, ...source });
    } catch (error) {
      setError(workflowError(error, "Could not convert the definition."));
    }
  }

  async function preview() {
    setError("");
    const check = await api.validateWorkflow({ text, format }).catch(() => undefined);
    if (check?.validationErrors.length) return setError(workflowError({ response: check }, ""));
    try {
      const steps = workflowPlan(parseDefinition(text, format).steps);
      setPlanned({ text, steps, checked: !!check });
    } catch (error) {
      setError(workflowError(error, "Could not read the steps."));
    }
  }

  async function save() {
    if (saving || !loaded) return;
    if (!(revision || isWorkflowId(id)))
      return setError(
        "Use letters, numbers, underscores and hyphens in the workflow ID. The ID executions is reserved."
      );
    if (!revision && id === originalId)
      return setError("This workflow ID is already in use. Choose another ID.");
    setSaving(true);
    setError("");
    setOutdated(false);
    try {
      onSaved(await saveWorkflow(current));
    } catch (error) {
      const unconfirmed = mayHaveArrived(error);
      if (unconfirmed) setDraft({ ...current, sent: [...(current.sent ?? []), text] });
      const stored = storedWorkflow(error);
      if (stored) onChanged(stored);
      const replaced = !!revision && error instanceof ApiError && [404, 409].includes(error.status);
      setOutdated(replaced);
      setError(
        replaced
          ? "The saved workflow changed or was deleted after you opened it. Nothing was saved. Edit your draft as a copy to keep both."
          : workflowError(
              error,
              unconfirmed
                ? "Could not confirm the save. Your draft is still here. Save again: this never makes a second workflow."
                : "Could not save the workflow. Check the definition and try again."
            )
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {revision ? "Edit workflow" : originalId ? "Edit a copy" : "New workflow"}
        </DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {revision
            ? `Saving replaces ${id}. Runs that already started keep their own steps.`
            : originalId
              ? `A new ID keeps ${originalId} and its runs unchanged.`
              : "Saving stores the steps on the daemon. Run them separately."}{" "}
          Leave out secrets.
        </DialogDescription>
      </DialogHeader>
      {!revision && (
        <div className="space-y-1.5">
          <label htmlFor="workflow-id" className="text-sm font-medium">
            Workflow ID
          </label>
          <Input
            id="workflow-id"
            value={id}
            onChange={(event) =>
              edit({ ...current, id: event.target.value.trim(), sent: undefined })
            }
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
      )}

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
              onClick={() => changeSource()}
              disabled={saving}
            >
              Convert to {format === "yaml" ? "JSON" : "YAML"}
            </Button>
          </div>
        </div>
        {previous && text !== current.converted && (
          <button
            type="button"
            className="min-h-11 text-sm text-primary underline"
            disabled={saving}
            onClick={() => changeSource(true)}
          >
            Restore original {previous.format.toUpperCase()}
          </button>
        )}
        {unavailable && (
          <p role="status" className="mb-2 text-sm">
            The code editor could not load. You can still edit the text.{" "}
            <button
              type="button"
              className="min-h-11 text-primary underline"
              onClick={() => {
                setPlain(false);
                setUnavailable(false);
              }}
            >
              Try the editor again
            </button>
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

      <div ref={feedback} className="min-w-0 space-y-2 text-sm">
        {error && (
          <p role="alert" className="whitespace-pre-wrap text-destructive [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
        {outdated && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() =>
              edit({
                ...current,
                id: `${id}-copy`,
                originalId: id,
                revision: undefined,
                sent: undefined,
              })
            }
          >
            Edit as copy
          </Button>
        )}
        {plan && (
          <section
            aria-label="Draft steps"
            className="max-h-48 space-y-2 overflow-auto rounded-md border p-3"
          >
            <p role="status" className="text-muted-foreground">
              {plan.checked
                ? "These steps are valid."
                : "Could not reach the daemon. It checks the steps when you save."}
            </p>
            <StepTree steps={plan.steps} />
          </section>
        )}
        {previous?.format === "yaml" && format === "json" && (
          <p className="text-muted-foreground">
            JSON cannot hold comments. Saving this text leaves out the ones in the YAML.
          </p>
        )}
        {!loaded && (
          <p role="status">
            You can still edit and preview. To save, pause this draft and choose Try again on the
            Workflows page.
          </p>
        )}
        {draft && (
          <p className="text-muted-foreground">
            Closing pauses this draft in this tab. Reloading or signing out clears it.
          </p>
        )}
      </div>
      <DialogFooter className="!flex-row flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          className="me-auto min-h-11"
          onClick={onDiscard}
          disabled={saving}
        >
          {draft ? "Discard" : "Cancel"}
        </Button>
        {draft && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={onPause}
            disabled={saving}
          >
            Pause
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          aria-expanded={!!plan}
          onClick={() => (plan ? setPlanned(undefined) : preview())}
          disabled={saving}
        >
          {plan ? "Hide steps" : "Preview steps"}
        </Button>
        <Button type="button" className="min-h-11" onClick={save} disabled={saving || !loaded}>
          {saving
            ? "Saving…"
            : revision
              ? "Save changes"
              : originalId
                ? "Save as new copy"
                : "Create workflow"}
        </Button>
      </DialogFooter>
    </>
  );
}
