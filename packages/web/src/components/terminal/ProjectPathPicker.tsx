import { ArrowUp, ChevronLeft, ChevronRight, FolderOpen, X } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { pathIconButton as iconButton, PathOption, PathSearch } from "@/components/PathControls";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";

interface ProjectPathPickerProps {
  sessionId: string;
  cwd: string;
  initialQuery?: string;
  onClose: (path?: string) => void;
  restoreFocus: () => void;
}

export function ProjectPathPicker({
  sessionId,
  cwd,
  initialQuery,
  onClose,
  restoreFocus,
}: ProjectPathPickerProps) {
  const [directory, setDirectory] = useState("");
  const [query, setQuery] = useState(initialQuery?.replace(/^\.\//, "") ?? "");
  const [pages, setPages] = useState([0]);
  const offset = pages[pages.length - 1];
  const [index, setIndex] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useId();
  const scope = useId();
  const read = useMemo(
    () => (signal: AbortSignal) =>
      api.sessionPaths(sessionId, { directory, query, offset }, signal),
    [sessionId, directory, query, offset]
  );
  const { data, pending, failed, retry } = useLaunchCheck(read, query ? 150 : 0);
  const rows = data?.paths ?? [];
  const selected = rows[index];
  const activeId = selected ? `${list}-${index}` : undefined;

  function focusPicker() {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    (touch && initialQuery === undefined ? title : search).current?.focus({ preventScroll: true });
  }
  function page(next?: number | null) {
    setPages(next == null ? pages.slice(0, -1) : [...pages, next]);
    setIndex(0);
    focusPicker();
  }
  function filter(value: string) {
    setQuery(value);
    setIndex(0);
    setPages([0]);
  }
  function visit(path: string) {
    setDirectory(path);
    filter("");
    focusPicker();
  }
  function choose(path: string) {
    if (path.endsWith("/")) visit(path.slice(0, -1));
    else onClose(path);
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected && !event.repeat) choose(selected);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setIndex(
        Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))
      );
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="!flex mt-[clamp(8px,calc(50dvh-280px),120px)] max-h-[min(560px,calc(100dvh-16px))] !w-[calc(100%-16px)] max-w-xl flex-col self-start !gap-0 overflow-y-auto overscroll-contain rounded-2xl bg-popover !p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusPicker();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
        }}
      >
        <div className="flex shrink-0 items-center gap-[4px] px-[12px] py-[10px] sm:px-5">
          <div className="min-w-0 flex-1">
            <DialogTitle
              tabIndex={-1}
              ref={title}
              className="text-base leading-tight outline-none sm:text-lg"
            >
              Insert a path
            </DialogTitle>
            <DialogDescription className="mt-[3px] text-xs">
              Only the path is added.
            </DialogDescription>
          </div>
          <DialogClose aria-label="Cancel" className={iconButton}>
            <X size={18} aria-hidden />
          </DialogClose>
        </div>
        <div className="mx-[12px] shrink-0 sm:mx-5">
          <PathSearch
            input={search}
            label="Find a file or folder"
            placeholder="Search paths"
            clearLabel="Clear search"
            list={list}
            instructions={scope}
            activeId={activeId}
            value={query}
            onChange={filter}
            onKeyDown={keys}
          />
        </div>
        <div className="flex min-h-[44px] shrink-0 items-center gap-[8px] border-b px-[12px] py-[4px] text-xs sm:px-5">
          {directory ? (
            <button
              type="button"
              aria-label="Parent folder"
              className={iconButton}
              onClick={() => visit(directory.split("/").slice(0, -1).join("/"))}
            >
              <ArrowUp size={18} aria-hidden />
            </button>
          ) : (
            <FolderOpen size={16} className="shrink-0 text-muted-foreground" aria-hidden />
          )}
          <bdi className="max-h-[68px] min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all font-mono font-medium">
            {directory ? `./${directory}/` : cwd}
          </bdi>
          {directory && (
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-[44px] max-w-[48%] px-[8px] py-[4px] text-xs"
              disabled={!data}
              onClick={() => onClose(`${directory}/`)}
            >
              Insert folder
            </Button>
          )}
        </div>
        <div className="min-h-[96px] flex-auto overflow-y-auto overscroll-contain px-[8px] py-[4px]">
          <div id={list} role="listbox" aria-label="Files and folders" aria-busy={pending}>
            {rows.map((path, i) => {
              const folder = path.endsWith("/");
              const name = folder ? path.slice(0, -1) : path;
              const split = name.lastIndexOf("/") + 1;
              const parent = name.slice(directory ? directory.length + 1 : 0, split);
              return (
                <PathOption
                  key={path}
                  id={`${list}-${i}`}
                  selected={index === i}
                  kind={folder ? "folder" : "file"}
                  label={folder ? `Open ${path}` : `Insert ${path}`}
                  name={name.slice(split)}
                  detail={parent}
                  onClick={() => choose(path)}
                />
              );
            })}
          </div>
          {pending ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              Looking for paths…
            </p>
          ) : failed ? (
            <div role="alert" className="space-y-2 p-4 text-sm">
              <p>Can’t list this folder. You can still type a path in your message.</p>
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                onClick={() => {
                  retry();
                  focusPicker();
                }}
              >
                Try again
              </Button>
            </div>
          ) : (
            !rows.length && (
              <p role="status" className="p-4 text-sm text-muted-foreground">
                {query ? "No matches. Try a shorter name." : "No files or folders to show."}
              </p>
            )
          )}
        </div>
        <div className="flex min-h-[44px] shrink-0 items-center gap-[4px] border-t px-[12px] text-xs text-muted-foreground sm:px-5">
          <p id={scope} className="min-w-0 flex-1 py-[6px] [overflow-wrap:anywhere]">
            {data && (data.git ? "Includes subfolders" : "This folder only")}
          </p>
          {offset > 0 && (
            <button
              type="button"
              className={iconButton}
              aria-label="Previous page"
              onClick={() => page()}
            >
              <ChevronLeft size={18} aria-hidden />
            </button>
          )}
          {data && (offset > 0 || data.nextOffset !== null) && (
            <span aria-live="polite" className="shrink-0">
              Page {pages.length}
            </span>
          )}
          {data?.nextOffset != null && (
            <button
              type="button"
              className={iconButton}
              aria-label="Next page"
              onClick={() => page(data.nextOffset)}
            >
              <ChevronRight size={18} aria-hidden />
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
