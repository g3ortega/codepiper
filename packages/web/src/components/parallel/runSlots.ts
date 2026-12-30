import type {
  ParallelComparison,
  ParallelGroup,
  ParallelLaunch,
  ParallelMember,
  ParallelRunSlot,
} from "@codepiper/core/src/parallel";
import { sessionLabel, statusLabels } from "@/components/layout/sessionOrder";
import type { Session } from "@/types/api";

export const outcomes = {
  started: "Session unavailable",
  starting: "Starting",
  failed: "Didn’t start",
  interrupted: "Interrupted",
  expired: "History expired",
  unknown: "No record",
};

export type StatusReadings = ReadonlyMap<
  string,
  { revision: number; status: ParallelMember["status"] }
>;

export function memberStatus(member: ParallelMember, readings?: StatusReadings, revision = 0) {
  const update = readings?.get(member.id);
  return update && update.revision > revision ? update.status : member.status;
}

/** The label of the Sessions page, unless the list is older than this status. */
export function memberLabel(id: string, status: ParallelMember["status"], sessions: Session[]) {
  const session = sessions.find((session) => session.id === id);
  return session?.status === status ? sessionLabel(session) : statusLabels[status];
}

export function runProgress(run: ParallelGroup, readings?: StatusReadings, revision = 0) {
  const statuses = run.members.map((member) => memberStatus(member, readings, revision));
  const slots = run.slots ?? [];
  const total = run.providers.length;
  const failed = slots.filter((slot) => slot.state === "failed").length;
  const interrupted = slots.filter((slot) => slot.state === "interrupted").length;
  const pending = slots.some((slot) => slot.state === "starting");
  const live = statuses.filter((status) => status !== "STOPPED" && status !== "CRASHED").length;
  if (pending) return { text: `Starting · ${live} of ${total} live`, attention: false };
  if (interrupted) return { text: `${interrupted} of ${total} interrupted`, attention: true };
  if (failed) return { text: `${failed} of ${total} didn’t start`, attention: true };
  if (run.members.length !== total)
    return { text: `${run.members.length} of ${total} sessions on record`, attention: true };
  if (statuses.includes("CRASHED")) return { text: "Check stopped terminals", attention: true };
  if (!live) return { text: "Stopped", attention: false };
  return { text: `${live} of ${total} live`, attention: false };
}

export function runSlots(run: ParallelComparison, launch?: ParallelLaunch): ParallelRunSlot[] {
  return run.providers.map((provider, index) => {
    const recorded = run.slots?.find((item) => item.index === index);
    if (recorded) return recorded;
    const member = run.members.find((item) => item.index === index);
    if (member) return { ...member, state: "started" };
    const failure =
      launch?.group.id === run.id && launch.failures.find((item) => item.index === index);
    if (failure) return { ...failure, provider, state: "failed" };
    return { index, provider, state: "unknown" };
  });
}
