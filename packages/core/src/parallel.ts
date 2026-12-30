import type { LaunchModel } from "./launchModel";
import { type KnownProviderId, type SessionStatus, SUPPORTED_PROVIDERS } from "./types";

export {
  isLaunchId as isParallelLaunchId,
  LAUNCH_HEADER as PARALLEL_LAUNCH_HEADER,
} from "./sessionLaunch";

export interface ParallelRequest {
  cwd: string;
  providers: KnownProviderId[];
  models?: (LaunchModel | null)[];
  label?: string;
  base?: string;
}

export interface ParallelRun {
  id: string;
  label: string;
  baseCommit: string;
  createdAt: string;
  models?: (LaunchModel | null)[];
  providers: KnownProviderId[];
}

export interface ParallelSlot extends ParallelRun {
  index: number;
}

export interface ParallelMember {
  index: number;
  id: string;
  provider: KnownProviderId;
  status: SessionStatus;
  cwd: string;
  branch: string;
}

export interface ParallelRunSlot {
  index: number;
  provider: KnownProviderId;
  state: "starting" | "started" | "failed" | "interrupted" | "expired" | "unknown";
  /** Planned checkout identity. Only a matching member has a session. */
  id?: string;
  branch?: string;
  cwd?: string;
  checkout?: "available" | "missing" | "unverified";
}

export interface ParallelGroup extends ParallelRun {
  /** Correlates a client request with its recorded run, when supplied. */
  launchId?: string;
  repoRoot: string;
  members: ParallelMember[];
  slots?: ParallelRunSlot[];
}

export interface ParallelLaunch {
  group: ParallelGroup;
  failures: { index: number; branch: string; cwd: string }[];
  dirtySource: boolean;
}

/** Distinguish an all-failed launch with a durable run from an unrelated HTTP 500. */
export function isRecordedParallelFailure(value: unknown): value is ParallelLaunch {
  if (!value || typeof value !== "object") return false;
  const { group, failures, dirtySource } = value as Partial<ParallelLaunch>;
  if (!group || typeof group.id !== "string" || !/^[a-f0-9-]{36}$/.test(group.id)) return false;
  const { providers, members, slots } = group;
  return (
    typeof dirtySource === "boolean" &&
    typeof group.label === "string" &&
    typeof group.baseCommit === "string" &&
    typeof group.repoRoot === "string" &&
    typeof group.createdAt === "string" &&
    Array.isArray(members) &&
    members.length === 0 &&
    Array.isArray(providers) &&
    providers.length >= 2 &&
    providers.length <= 4 &&
    providers.every((provider) => SUPPORTED_PROVIDERS.includes(provider)) &&
    Array.isArray(failures) &&
    failures.length === providers.length &&
    failures.every(
      (entry, index) =>
        entry?.index === index && typeof entry.branch === "string" && typeof entry.cwd === "string"
    ) &&
    (slots === undefined ||
      (Array.isArray(slots) &&
        slots.length === providers.length &&
        slots.every(
          (slot, index) =>
            slot?.state === "failed" &&
            slot.index === index &&
            slot.provider === providers[index] &&
            slot.branch === failures[index]?.branch &&
            slot.cwd === failures[index]?.cwd
        )))
  );
}

export interface ParallelChange {
  path: string;
  origPath?: string;
  status: string;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface ParallelCandidate extends ParallelMember {
  head?: string;
  currentBranch?: string;
  files: ParallelChange[];
  untracked: string[];
  error?: string;
}

export type ParallelRetainedCandidate = Omit<ParallelCandidate, "status">;

export interface ParallelComparison extends ParallelGroup {
  members: ParallelCandidate[];
  retained?: ParallelRetainedCandidate[];
  overlaps: { path: string; indexes: number[] }[];
  capturedAt: string;
}

export interface ParallelPatch {
  path: string;
  left: string;
  right: string;
  patch: string;
  leftExists: boolean;
  rightExists: boolean;
}
