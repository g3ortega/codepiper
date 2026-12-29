import {
  MAX_SESSION_QUERY_LENGTH,
  type SessionListQuery,
} from "@codepiper/core/src/sessionLibrary";
import { Search } from "lucide-react";
import { type Ref, useId } from "react";
import { activityLabels, statusLabels } from "../layout/sessionOrder";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

interface SessionFiltersProps {
  query: SessionListQuery;
  waiting: number;
  providerOptions: Array<{ value: string; label: string }>;
  tagOptions: string[];
  searchRef: Ref<HTMLInputElement>;
  onChange: (query: SessionListQuery) => void;
  onClear: () => void;
}

const selectClass =
  "min-w-0 w-full h-11 rounded-md border border-border bg-background px-2 text-base text-foreground sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function SessionFilters({
  query,
  waiting,
  providerOptions,
  tagOptions,
  searchRef,
  onChange,
  onClear,
}: SessionFiltersProps) {
  const searchId = useId();
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-[minmax(0,1fr)_9rem_9rem_9rem_auto_auto] items-end text-xs font-medium text-muted-foreground">
      <label
        htmlFor={searchId}
        className="grid gap-1.5 col-span-2 min-w-0 sm:col-span-4 xl:col-span-1"
      >
        Search sessions
        <span className="relative">
          <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4" />
          <Input
            id={searchId}
            ref={searchRef}
            type="search"
            placeholder="Name, ID, folder, model or tag"
            maxLength={MAX_SESSION_QUERY_LENGTH}
            value={query.q ?? ""}
            onChange={(e) => onChange({ ...query, q: e.target.value })}
            className="min-w-0 min-h-11 pl-9 border-border text-foreground text-base sm:text-sm"
          />
        </span>
      </label>
      <label className="grid gap-1.5 min-w-0">
        Status
        <select
          className={selectClass}
          value={query.status ?? ""}
          onChange={(e) => onChange({ ...query, status: e.target.value })}
        >
          <option value="">All statuses</option>
          <option value="waiting">Waiting ({waiting})</option>
          <option value="working">{activityLabels.working}</option>
          <option value="unknown">{activityLabels.unknown}</option>
          <option value="starting">{statusLabels.STARTING}</option>
          <option value="stopped">{statusLabels.STOPPED}</option>
          <option value="crashed">{statusLabels.CRASHED}</option>
        </select>
      </label>
      <label className="grid gap-1.5 min-w-0">
        Provider
        <select
          className={selectClass}
          value={query.provider ?? ""}
          onChange={(e) => onChange({ ...query, provider: e.target.value })}
        >
          <option value="">All providers</option>
          {providerOptions.map((provider) => (
            <option key={provider.value} value={provider.value}>
              {provider.label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1.5 min-w-0">
        Tag
        <select
          className={selectClass}
          value={query.tag ?? ""}
          onChange={(e) => onChange({ ...query, tag: e.target.value })}
        >
          <option value="">All tags</option>
          {tagOptions.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={!!query.kept}
          onChange={(e) => onChange({ ...query, kept: e.currentTarget.checked })}
        />
        Kept only
      </label>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 px-2 text-foreground"
        disabled={!Object.values(query).some(Boolean)}
        onClick={onClear}
      >
        Clear filters
      </Button>
    </div>
  );
}
