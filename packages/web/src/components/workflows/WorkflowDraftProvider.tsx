import { createContext, type ReactNode, useContext, useState } from "react";
import type { DefinitionSource } from "./workflowDefinition";

export interface WorkflowDraft extends DefinitionSource {
  id: string;
  originalId?: string;
  /** Set when the draft replaces a saved workflow: the revision that it started from. */
  revision?: number;
  /** The texts of the saves whose reply was lost. The daemon can have any of them under this ID. */
  sent?: string[];
}

interface DraftState {
  draft: WorkflowDraft | null;
  setDraft: (value: WorkflowDraft | null) => void;
  saving: boolean;
  setSaving: (value: boolean) => void;
}

const DraftContext = createContext<DraftState | null>(null);

export function WorkflowDraftProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <DraftContext.Provider value={{ draft, setDraft, saving, setSaving }}>
      {children}
    </DraftContext.Provider>
  );
}

export function useWorkflowDraft() {
  const state = useContext(DraftContext);
  if (!state) throw new Error("Workflow editor requires WorkflowDraftProvider");
  return state;
}
