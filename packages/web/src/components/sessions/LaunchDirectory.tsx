import { BookmarkCheck } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { FolderPicker } from "@/components/FolderPicker";
import { CreateWorkspaceDialog } from "@/components/settings/CreateWorkspaceDialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/api";
import { inputStyle, linkStyle, selectStyle, warningStyle } from "./SessionLaunchFields";

const loadWorkspaces = (signal: AbortSignal) => api.getWorkspaces(signal);

interface LaunchDirectoryProps {
  value: string;
  onChange: (path: string) => void;
  recent: string[];
  repositories?: string[];
  valid: boolean;
  children: ReactNode;
}

export function LaunchDirectory({
  value,
  onChange,
  recent,
  repositories,
  valid,
  children,
}: LaunchDirectoryProps) {
  const { data, failed, retry } = useLaunchCheck(loadWorkspaces);
  const [added, setAdded] = useState<Workspace[]>([]);
  const [selected, setSelected] = useState<Workspace>();
  const typed = useRef(value);
  const select = useRef<HTMLSelectElement>(null);
  const input = useId();
  const listId = useId();
  const list = repositories ? "parallel-paths" : listId;
  const label = repositories ? "Repository directory" : "Working directory";
  const workspaces = [...added, ...(data?.workspaces ?? [])];
  const paths = new Set([
    ...workspaces.map((item) => item.path),
    ...recent,
    ...(repositories ?? []),
  ]);
  const existing = workspaces.find(
    (item) => item.path.replace(/\/+$/, "") === value.replace(/\/+$/, "")
  );

  function choose(workspace?: Workspace) {
    if (!selected) typed.current = value;
    setSelected(workspace);
    const path = workspace?.path ?? typed.current;
    if (path !== value) onChange(path);
  }

  function save(workspace: Workspace) {
    setAdded((current) => [workspace, ...current]);
    choose(workspace);
    // Saving removes the trigger. Return the keyboard to the newly selected bookmark.
    requestAnimationFrame(() => select.current?.focus());
  }

  return (
    <section className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label htmlFor={selected ? undefined : input} className="text-sm font-semibold">
          {label}
        </label>
        <FolderPicker
          value={value}
          recent={recent}
          onSelect={(path) => {
            if (path === value) return;
            setSelected(undefined);
            onChange(path);
          }}
        />
      </div>
      {!!workspaces.length && (
        <select
          ref={select}
          className={selectStyle}
          aria-label="Saved workspace"
          value={selected?.id ?? ""}
          onChange={(event) => choose(workspaces.find((item) => item.id === event.target.value))}
        >
          <option value="">Type a path</option>
          {workspaces.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name} · {entry.path}
            </option>
          ))}
        </select>
      )}
      {failed && (
        <div role="status" className={warningStyle}>
          Saved workspaces couldn’t load. You can still enter a path.{" "}
          <button type="button" className={linkStyle} onClick={retry}>
            Retry workspaces
          </button>
        </div>
      )}
      {selected ? (
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <code className="break-all text-sm">{value}</code>
          <button type="button" className={linkStyle} onClick={() => choose()}>
            Use typed path
          </button>
        </div>
      ) : (
        <>
          <Input
            id={input}
            placeholder="/path/to/project"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={value}
            required={!!repositories}
            list={list}
            onChange={(event) => onChange(event.target.value)}
            className={cn(inputStyle, "font-mono")}
          />
          <datalist id={list}>
            {[...paths].map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        {children}
        {data &&
          valid &&
          !selected &&
          (existing ? (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <BookmarkCheck size={16} aria-hidden className="shrink-0" />
              <span className="break-all">
                Saved as <bdi>{existing.name}</bdi>
              </span>
            </span>
          ) : (
            <CreateWorkspaceDialog key={value} folder={value} onCreated={save} />
          ))}
      </div>
    </section>
  );
}
