import { GitBranch } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { refLabel } from "./review";

interface BranchSelectorProps {
  branches: string[];
  currentBranch: string;
  selectedBase?: string;
  onSelectBase: (branch: string | undefined) => void;
}

export function BranchSelector({
  branches,
  currentBranch,
  selectedBase,
  onSelectBase,
}: BranchSelectorProps) {
  const choices = branches
    .filter((b) => b !== currentBranch)
    .sort((a, b) => {
      const priority = (name: string) => Number(name === "main" || name === "master");
      return priority(b) - priority(a) || a.localeCompare(b);
    });
  if (selectedBase && !choices.includes(selectedBase)) choices.unshift(selectedBase);
  if (!choices.length) return null;

  return (
    <Select
      value={selectedBase ?? ""}
      onValueChange={(value) => onSelectBase(value === " " ? undefined : value)}
    >
      <SelectTrigger
        aria-label="Compare with a base branch"
        className="min-h-11 max-w-40 gap-0.5 px-1.5 text-xs sm:gap-1.5 sm:px-2 md:min-h-9"
      >
        <GitBranch className="size-4 shrink-0" />
        <span className="hidden min-w-0 truncate sm:block">
          {selectedBase ? `vs ${refLabel(selectedBase)}` : "Compare"}
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value=" ">Working tree</SelectItem>
        {choices.map((branch) => (
          <SelectItem
            key={branch}
            value={branch}
            className="max-w-[80vw] break-all font-mono text-xs"
          >
            {branch}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
