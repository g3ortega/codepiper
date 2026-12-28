import type {
  ParallelChange,
  ParallelComparison,
  ParallelRetainedCandidate,
} from "@codepiper/core/src/parallel";

export function letter(index: number) {
  return String.fromCharCode(65 + index);
}

export function comparisonCheckouts(run: ParallelComparison) {
  return [...run.members, ...(run.retained ?? [])].sort((a, b) => a.index - b.index);
}

export interface FileRow {
  path: string;
  changes: Map<string, ParallelChange | "untracked" | "renamed">;
  selectable: boolean;
}

export function changedFiles(members: ParallelRetainedCandidate[]): FileRow[] {
  const map = new Map<string, FileRow>();
  function add(id: string, path: string, change: ParallelChange | "untracked" | "renamed") {
    const row: FileRow = map.get(path) ?? { path, changes: new Map(), selectable: false };
    if (change !== "untracked" && (typeof change === "string" || !change.binary))
      row.selectable = true;
    row.changes.set(id, change);
    map.set(path, row);
  }
  for (const member of members) {
    for (const path of member.untracked) add(member.id, path, "untracked");
    for (const change of member.files) {
      if (change.origPath) add(member.id, change.origPath, "renamed");
      add(member.id, change.path, change);
    }
  }
  return [...map.values()].sort(
    (a, b) => b.changes.size - a.changes.size || a.path.localeCompare(b.path)
  );
}

export function initialSides(members: ParallelRetainedCandidate[], row: FileRow) {
  const options = members.filter((member) => {
    const item = row.changes.get(member.id);
    return item && item !== "untracked" && (typeof item === "string" || !item.binary);
  });
  return {
    left: options.length >= 2 ? options[0].id : "base",
    right: options[1]?.id ?? options[0]?.id ?? "",
  };
}
