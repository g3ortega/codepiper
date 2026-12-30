import { ApiError, api } from "@/lib/api";
import type { Workflow } from "@/types/api";
import type { WorkflowDraft } from "./WorkflowDraftProvider";

/** The saved workflow in the way of this save. */
export function storedWorkflow(error: unknown): Workflow | undefined {
  if (error instanceof ApiError && error.status === 409)
    return (error.response as { workflow?: Workflow } | undefined)?.workflow;
}

/**
 * Saves a draft once. When the replies to earlier saves were lost, the daemon can have one of the
 * texts that were sent then, so this save replaces it and does not make a second workflow.
 */
export async function saveWorkflow({
  id,
  revision,
  sent,
  text,
  format,
}: WorkflowDraft): Promise<Workflow> {
  const source = { text, format };
  try {
    const { workflow } = revision
      ? await api.updateWorkflow(id, revision, source)
      : await api.createWorkflow(id, source);
    return workflow;
  } catch (error) {
    const stored = storedWorkflow(error);
    if (!stored?.source) throw error;
    if (stored.source.text === text) return stored;
    if (!sent?.includes(stored.source.text)) throw error;
    return (await api.updateWorkflow(id, stored.revision, source)).workflow;
  }
}
