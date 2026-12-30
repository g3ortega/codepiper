import {
  ChevronRight,
  CornerDownLeft,
  FileText,
  Folder,
  FolderSymlink,
  Search,
  X,
} from "lucide-react";
import { Fragment, type KeyboardEventHandler, type RefObject, useLayoutEffect } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export const pathIconButton =
  "grid size-[44px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 aria-pressed:bg-primary/10 aria-pressed:text-primary";

// Prefer a break between folders without adding characters to a manually copied path.
export function PathText({ value }: { value: string }) {
  return Array.from(value.matchAll(/[^/]*\/|[^/]+$/g), (part) => (
    <Fragment key={part.index}>
      {part[0]}
      <wbr />
    </Fragment>
  ));
}

interface PathSearchProps {
  input: RefObject<HTMLInputElement | null>;
  label: string;
  placeholder?: string;
  clearLabel: string;
  list: string;
  instructions: string;
  activeId?: string;
  value: string;
  onChange: (text: string) => void;
  onKeyDown: KeyboardEventHandler<HTMLInputElement>;
}

export function PathSearch({
  input,
  list,
  instructions,
  activeId,
  label,
  placeholder = label,
  clearLabel,
  value,
  onChange,
  onKeyDown,
}: PathSearchProps) {
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <div className="relative min-w-0 flex-1">
      <Search
        size={16}
        aria-hidden
        className="absolute left-[12px] top-1/2 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={input}
        className={cn("min-h-[44px] pl-[36px] text-base sm:text-sm", value && "pr-[44px]")}
        aria-label={label}
        aria-describedby={instructions}
        placeholder={placeholder}
        role="combobox"
        aria-controls={list}
        aria-expanded="true"
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {value && (
        <button
          type="button"
          aria-label={clearLabel}
          className={cn(pathIconButton, "absolute right-0 top-0")}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}

interface PathOptionProps {
  id: string;
  selected: boolean;
  kind: "folder" | "link" | "file";
  label?: string;
  name: string;
  detail?: string;
  onClick: () => void;
}

export function PathOption({ id, selected, kind, name, detail, label, onClick }: PathOptionProps) {
  const Icon = kind === "link" ? FolderSymlink : kind === "folder" ? Folder : FileText;
  return (
    <button
      type="button"
      id={id}
      role="option"
      aria-label={label}
      aria-selected={selected}
      tabIndex={-1}
      onClick={onClick}
      className="flex min-h-[44px] w-full items-center gap-[12px] rounded-lg px-[12px] py-[8px] text-left text-sm hover:bg-muted/60 aria-selected:bg-primary/10 aria-selected:shadow-[inset_3px_0_hsl(var(--primary))]"
    >
      <Icon
        className={cn("shrink-0", kind === "file" ? "text-muted-foreground" : "text-primary")}
        size={18}
        aria-hidden
      />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
        <bdi className="block font-medium">{name}</bdi>
        {detail && <bdi className="block text-xs text-muted-foreground">{detail}</bdi>}
      </span>
      {kind === "link" && <span className="text-xs text-muted-foreground">Link</span>}
      {kind !== "file" ? (
        <ChevronRight className="shrink-0 text-muted-foreground" size={16} aria-hidden />
      ) : (
        selected && <CornerDownLeft size={16} className="shrink-0 text-primary" aria-hidden />
      )}
    </button>
  );
}
