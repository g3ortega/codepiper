import { getSessionDefaultLabel, sessionProjectPath } from "@codepiper/core/src/sessionLibrary";
import { useMemo } from "react";
import { cn } from "../../lib/utils";
import type { Session } from "../../types/api";

function projectOptions(sessions: Session[], selected: string) {
  const paths = new Set(sessions.map(sessionProjectPath));
  if (selected) paths.add(selected);
  const counts = new Map<string, number>();
  for (const path of paths) {
    const name = getSessionDefaultLabel(path);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(paths, (path) => {
    const name = getSessionDefaultLabel(path);
    return { path, label: counts.get(name) === 1 ? name : path };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

interface ProjectFilterProps {
  sessions: Session[];
  value?: string;
  onChange: (project: string) => void;
  compact?: boolean;
}

export function ProjectFilter({ sessions, value = "", onChange, compact }: ProjectFilterProps) {
  const options = useMemo(() => projectOptions(sessions, value), [sessions, value]);
  if (options.length < 2 && !value) return null;
  return (
    <label className="grid min-w-0 flex-1 gap-1.5">
      <span className={compact ? "sr-only" : "sr-only sm:not-sr-only"}>Project</span>
      <select
        aria-label="Project"
        title={value || "All projects"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "h-[44px] w-full min-w-0 rounded-md border bg-background px-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:text-sm",
          value && "border-primary"
        )}
      >
        <option value="">All projects</option>
        {options.map(({ path, label }) => (
          <option key={path} value={path} title={path}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
