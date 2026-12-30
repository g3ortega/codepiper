export interface ProviderSession {
  mode?: "resume" | "fork";
  id?: string;
  parentId?: string;
  source?: string;
}

interface RecordedSession {
  id?: string;
  provider: string;
  metadata?: Record<string, unknown>;
}

export function forkSource(session: RecordedSession): string | undefined {
  const info = session.metadata?.providerSession as ProviderSession | undefined;
  if (info?.mode !== "fork") return;
  // Older daemons saved the parent as `id`. It is never a target for reopening.
  const parent = info.parentId ?? info.id;
  return typeof parent === "string" ? parent : undefined;
}

export function resumeTarget(session: RecordedSession): string | undefined {
  const info = session.metadata?.providerSession as ProviderSession | undefined;
  if (info?.mode === "fork") return;
  if (typeof info?.id === "string" && info.id.trim()) return info.id.trim();
  // New Claude sessions are launched with --session-id, including on older daemons.
  if (!info && session.provider === "claude-code") return session.id;
}
