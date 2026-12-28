import { createContext, type ReactNode, useContext, useState } from "react";
import type { DefinitionSource } from "./workflowDefinition";

export interface WorkflowDraft extends DefinitionSource {
  id: string;
  originalId?: string;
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
