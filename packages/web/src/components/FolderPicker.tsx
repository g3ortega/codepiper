import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderSymlink,
  House,
  Search,
  X,
} from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { cn } from "@/lib/utils";
import type { Session } from "@/types/api";

export function recentFolders(sessions: Session[], pathFor = (session: Session) => session.cwd) {
  const ordered = [...sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return [...new Set(ordered.map(pathFor))];
}

interface FolderPickerProps {
  value: string;
  recent?: string[];
  onSelect: (path: string) => void;
  disabled?: boolean;
}

const iconButton =
  "grid size-[44px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 aria-pressed:bg-primary/10 aria-pressed:text-primary";

export function FolderPicker({ value, onSelect, recent, disabled }: FolderPickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          className="min-h-[44px] shrink-0 gap-2 px-3"
          aria-label="Browse folders"
        >
          <FolderOpen size={16} aria-hidden /> Browse
        </Button>
      </DialogTrigger>
      {open && (
        <FolderBrowser
          value={value}
          recent={recent}
          onSelect={(path) => {
            setOpen(false);
            onSelect(path);
          }}
        />
      )}
    </Dialog>
  );
}

function folderSearch(folder: string, input: string) {
  if (input === "~") return { path: "~", query: "" };
  if (!input.includes("/")) return { path: folder, query: input };
  const full = input.startsWith("/") || input.startsWith("~/") ? input : child(folder, input);
  const slash = full.lastIndexOf("/");
  return { path: full.slice(0, slash) || "/", query: full.slice(slash + 1) };
}

function child(folder: string, name: string) {
  return folder === "/" ? `/${name}` : `${folder}/${name}`;
}

function Breadcrumbs({ directory, visit }: { directory: string; visit: (path: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const parts = directory.split("/").filter(Boolean);
  const crumbs = [{ name: "/", path: "/" }];
  let path = directory.startsWith("~") ? "" : "/";
  for (const name of parts) {
    path = path ? child(path, name) : name;
    crumbs.push({ name, path });
  }
  const current = crumbs[crumbs.length - 1];
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, []);

  return (
    <div className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        className={iconButton}
        onClick={() => visit("~")}
        aria-label="Home folder"
        title="Home folder"
      >
        <House size={17} aria-hidden />
      </button>
      <button
        type="button"
        className={iconButton}
        aria-label="Parent folder"
        title="Up one folder"
        disabled={current.path === "/" || current.path === "~"}
        onClick={() => visit(crumbs[crumbs.length - 2].path)}
      >
        <ArrowUp size={18} aria-hidden />
      </button>
      <select
        aria-label="Jump to folder"
        value={current.path}
        onChange={(event) => visit(event.target.value)}
        className="h-[44px] min-w-0 flex-1 truncate rounded-md bg-popover px-1 text-base font-medium sm:hidden"
      >
        {crumbs.map((crumb) => (
          <option key={crumb.path} value={crumb.path}>
            {crumb === current ? crumb.name : crumb.path}
          </option>
        ))}
      </select>
      <div ref={strip} className="hidden min-w-0 items-center overflow-x-auto text-sm sm:flex">
        {crumbs.map((crumb, index) => (
          <button
            type="button"
            key={crumb.path}
            aria-label={!index ? "Filesystem root" : undefined}
            onClick={() => visit(crumb.path)}
            aria-current={crumb === current ? "location" : undefined}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 whitespace-pre px-2 text-muted-foreground hover:underline aria-[current]:font-medium aria-[current]:text-foreground"
          >
            {index > 1 && <ChevronRight size={14} aria-hidden />}
            <bdi>{crumb.name}</bdi>
          </button>
        ))}
      </div>
    </div>
  );
}

function FolderBrowser({ value, recent: paths = [], onSelect }: FolderPickerProps) {
  const [recent] = useState(() => paths.slice(0, 50));
  const [folder, setFolder] = useState(() =>
    value.startsWith("/") || value.startsWith("~/") ? value : "~"
  );
  const [text, setText] = useState("");
  const [showRecent, setShowRecent] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [offset, setOffset] = useState(0);
  const [index, setIndex] = useState(-1);
  const search = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const list = useId();
  const instructions = useId();
  const { path, query } = folderSearch(folder, text);
  const read = useMemo(
    () =>
      showRecent
        ? null
        : (signal: AbortSignal) => api.browseFolders({ path, query, hidden, offset }, signal),
    [showRecent, path, query, hidden, offset]
  );
  const { data, pending, failed, retry } = useLaunchCheck(read, text ? 150 : 0);
  const directory = data?.directory ?? path;
  const rows = showRecent
    ? recent
        .filter((item) => item.toLowerCase().includes(text.toLowerCase()))
        .map((item) => ({
          path: item,
          name: item.split("/").filter(Boolean).pop() || "/",
          linked: false,
        }))
    : (data?.folders ?? []).map((item) => ({ ...item, path: child(directory, item.name) }));
  const active = index < 0 && text && (showRecent || query) ? 0 : index;
  const selected = rows[active];
  const target = selected?.path ?? (!(query || showRecent) && data?.directory);
  const optionId = selected ? `${list}-${active}` : undefined;

  useLayoutEffect(() => {
    if (optionId) document.getElementById(optionId)?.scrollIntoView({ block: "nearest" });
  }, [optionId]);

  function changePage(start = 0) {
    setOffset(start);
    setIndex(-1);
  }
  function focusBrowser() {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    (touch ? title : search).current?.focus({ preventScroll: true });
  }
  function visit(next: string, recents = false) {
    setFolder(next);
    setShowRecent(recents);
    setText("");
    changePage();
    focusBrowser();
  }
  function type(next: string) {
    changePage();
    setText(next);
    const directPath = next.startsWith("/") || next === "~" || next.startsWith("~/");
    if (directPath) setShowRecent(false);
    if (
      (!showRecent || directPath) &&
      folderSearch(folder, next).query.startsWith(".") &&
      !query.startsWith(".")
    ) {
      setHidden(true);
    }
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        if (target) onSelect(target);
      } else if (selected) visit(selected.path);
      else if (data && !query && text) visit(directory);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!rows.length) return;
      const first = query || showRecent ? 0 : -1;
      setIndex(
        Math.max(first, Math.min(rows.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)))
      );
    }
  }

  return (
    <DialogContent
      className="!flex h-[min(620px,calc(100dvh-16px))] !w-[calc(100%-16px)] max-w-xl flex-col !gap-0 overflow-y-auto overscroll-contain rounded-2xl bg-popover !p-0"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        focusBrowser();
      }}
    >
      <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2 sm:px-5">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <DialogTitle tabIndex={-1} ref={title} className="outline-none">
            Choose a folder
          </DialogTitle>
          <DialogDescription className="text-xs">On the CodePiper machine</DialogDescription>
        </div>
        {recent.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            aria-pressed={showRecent}
            className="min-h-[44px] min-w-[44px] shrink-0 gap-1.5 px-2 aria-pressed:bg-accent"
            title="Recent folders"
            onClick={() => visit(folder, !showRecent)}
          >
            <Clock3 size={17} aria-hidden /> <span className="sr-only sm:not-sr-only">Recent</span>
          </Button>
        )}
        <DialogClose aria-label="Close folder picker" className={iconButton}>
          <X size={18} aria-hidden />
        </DialogClose>
      </div>
      <div className="shrink-0 border-b px-3 pb-2 sm:px-5">
        {showRecent ? (
          <button
            type="button"
            className="flex min-h-[44px] items-center gap-2 text-sm"
            onClick={() => visit(folder)}
          >
            <ChevronLeft size={16} aria-hidden /> Back to folders
          </button>
        ) : (
          <Breadcrumbs key={directory} directory={directory} visit={visit} />
        )}
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              size={16}
              aria-hidden
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={search}
              className={cn("min-h-[44px] pl-9 text-base sm:text-sm", text && "pr-11")}
              aria-label="Find a folder"
              aria-describedby={instructions}
              placeholder={showRecent ? "Filter recent folders" : "Filter or paste a path"}
              role="combobox"
              aria-controls={list}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-activedescendant={optionId}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={text}
              onChange={(event) => type(event.target.value)}
              onKeyDown={keys}
            />
            {text && (
              <button
                type="button"
                aria-label="Clear filter"
                className={cn(iconButton, "absolute right-0 top-0")}
                onClick={() => {
                  type("");
                  search.current?.focus();
                }}
              >
                <X size={16} aria-hidden />
              </button>
            )}
          </div>
          {!showRecent && (
            <button
              type="button"
              aria-pressed={hidden}
              aria-label="Show hidden folders"
              title="Show hidden folders"
              className={iconButton}
              onClick={() => {
                changePage();
                setHidden(!hidden);
              }}
            >
              {hidden ? <Eye size={18} aria-hidden /> : <EyeOff size={18} aria-hidden />}
            </button>
          )}
        </div>
      </div>
      <div className="min-h-[132px] flex-1 overflow-y-auto overscroll-contain px-2 py-1">
        <div
          id={list}
          role="listbox"
          aria-label={showRecent ? "Recent folders" : "Folders"}
          aria-busy={pending}
        >
          {rows.map((item, i) => {
            const Icon = item.linked ? FolderSymlink : Folder;
            return (
              <button
                key={item.path}
                type="button"
                role="option"
                id={`${list}-${i}`}
                tabIndex={-1}
                aria-selected={i === active}
                onClick={() => visit(item.path)}
                className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted/60 aria-selected:bg-primary/10 aria-selected:shadow-[inset_3px_0_hsl(var(--primary))]"
              >
                <Icon className="shrink-0 text-primary" size={18} aria-hidden />
                <span className="min-w-0 flex-1">
                  <bdi className="block whitespace-pre-wrap break-all font-medium">{item.name}</bdi>
                  {showRecent && (
                    <bdi className="block whitespace-pre-wrap break-all text-xs text-muted-foreground">
                      {item.path}
                    </bdi>
                  )}
                </span>
                {item.linked && <span className="text-xs text-muted-foreground">Link</span>}
                <ChevronRight className="shrink-0 text-muted-foreground" size={16} aria-hidden />
              </button>
            );
          })}
        </div>
        {pending ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading folders…
          </p>
        ) : failed ? (
          <div role="alert" className="space-y-2 p-4 text-sm">
            <p className="break-all">
              Couldn’t open <bdi className="font-mono">{path}</bdi>.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={retry}>
                Try again
              </Button>
              {!text && path !== "~" && path !== "/" && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={() => type(path.replace(/\/+$/, ""))}
                >
                  Find in parent
                </Button>
              )}
            </div>
          </div>
        ) : (
          !rows.length && (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              {query || showRecent ? "No matching folders." : "No subfolders here."}
            </p>
          )
        )}
      </div>
      {data && (offset > 0 || data.nextOffset !== null) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t px-3 text-sm">
          <Button
            type="button"
            variant="ghost"
            className="min-h-[44px] px-2"
            disabled={!offset}
            onClick={() => changePage(Math.max(0, offset - 50))}
          >
            Previous
          </Button>
          {rows.length > 0 && (
            <span>
              {offset + 1}–{offset + rows.length}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            className="min-h-[44px] px-2"
            disabled={data.nextOffset === null}
            onClick={() => changePage(data.nextOffset ?? 0)}
          >
            Next
          </Button>
        </div>
      )}
      <div className="shrink-0 space-y-3 border-t bg-muted/20 px-4 py-3 sm:px-5">
        <div
          aria-live="polite"
          className="max-h-[4.5rem] min-h-4 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs"
        >
          {target && <bdi>{target}</bdi>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p
            id={instructions}
            className="sr-only text-xs text-muted-foreground sm:not-sr-only sm:mr-auto"
          >
            Enter opens · Ctrl or ⌘ + Enter selects
          </p>
          <DialogClose asChild>
            <Button type="button" variant="outline" className="min-h-[44px]">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className="min-h-[44px]"
            disabled={!target}
            onClick={() => target && onSelect(target)}
          >
            Use folder
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}
