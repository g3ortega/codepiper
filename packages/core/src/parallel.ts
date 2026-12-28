import type { KnownProviderId, SessionStatus } from "./types";

export interface ParallelRequest {
  cwd: string;
  providers: KnownProviderId[];
  label?: string;
  base?: string;
}

export interface ParallelRun {
  id: string;
  label: string;
  baseCommit: string;
  createdAt: string;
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

export interface ParallelGroup extends ParallelRun {
  repoRoot: string;
  members: ParallelMember[];
}

export interface ParallelLaunch {
  group: ParallelGroup;
  failures: { index: number; branch: string; cwd: string }[];
  dirtySource: boolean;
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

export interface ParallelComparison extends ParallelGroup {
  members: ParallelCandidate[];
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
