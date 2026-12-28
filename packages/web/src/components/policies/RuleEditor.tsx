import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  ChevronDown,
  CircleHelp,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { PolicyRule } from "@/types/api";
import {
  conditions,
  editPatterns,
  moveRule,
  patternList,
  rulePreview,
  toggleTool,
} from "./ruleDraft";

interface RuleEditorProps {
  rules: PolicyRule[];
  onChange: (rules: PolicyRule[]) => void;
  disabled?: boolean;
}

const decisions = [
  { value: "allow", label: "Allow", icon: Check },
  { value: "ask", label: "Ask", icon: CircleHelp },
  { value: "deny", label: "Deny", icon: Ban },
] as const;

function RuleFields({
  rule,
  update,
}: {
  rule: PolicyRule;
  update: (changes: Partial<PolicyRule>) => void;
}) {
  const id = useId();
  const patterns = patternList(rule.tool);
  const filters = conditions(rule);

  return (
    <div className="grid grid-cols-1 gap-3 border-t border-border p-3 text-sm">
      <fieldset className="min-w-0">
        <legend className="mb-1.5 font-medium">Decision</legend>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(4rem,100%),1fr))] gap-1.5">
          {decisions.map(({ value, label, icon: Icon }) => (
            <label key={value} className="relative cursor-pointer">
              <input
                className="peer sr-only"
                type="radio"
                name={`${id}-action`}
                value={value}
                checked={rule.action === value}
                onChange={() => update({ action: value })}
              />
              <span className="flex min-h-11 flex-wrap items-center justify-center gap-1 rounded-md border border-border px-1 font-medium hover:bg-accent peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                {label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="min-w-0">
        <legend className="mb-1.5 font-medium">Claude Code tools</legend>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(4.75rem,100%),1fr))] gap-1.5">
          {["Read", "Glob", "Grep", "Edit", "Write", "Bash"].map((name) => {
            const active = patterns.includes(name);
            return (
              <Button
                type="button"
                key={name}
                size="sm"
                variant="outline"
                aria-pressed={active}
                className="min-h-11 min-w-0 !px-1 gap-1 font-mono text-xs aria-pressed:border-primary aria-pressed:bg-primary/10"
                onClick={() => update({ tool: toggleTool(rule.tool, name) })}
              >
                {active && <Check aria-hidden="true" className="size-3.5" />}
                {name}
              </Button>
            );
          })}
        </div>
      </fieldset>

      <div className="grid grid-cols-1 gap-1.5">
        <label htmlFor={`${id}-patterns`} className="font-medium">
          Tool patterns
        </label>
        <textarea
          id={`${id}-patterns`}
          className="w-full min-h-11 resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-base focus-visible:outline-2 focus-visible:outline-ring sm:text-sm"
          rows={Math.min(5, Math.max(1, patterns.length))}
          spellCheck={false}
          autoCapitalize="none"
          value={patterns.join("\n")}
          placeholder={rule.tool === undefined ? "Any tool" : "Read*"}
          aria-describedby={`${id}-hint`}
          onChange={(event) => update({ tool: editPatterns(rule.tool, event.target.value) })}
        />
        <p
          id={`${id}-hint`}
          className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
        >
          Use one name or glob per line. Codex and OpenCode check only <code>terminal_input</code>{" "}
          and <code>terminal_keys</code>.
          {rule.action === "ask" && " On those inputs, an Ask rule blocks the request."}
        </p>
      </div>

      {filters.length > 0 && (
        <div className="grid grid-cols-1 gap-1.5 rounded-md bg-muted/50 p-3 [overflow-wrap:anywhere]">
          <p className="font-medium">Other conditions</p>
          <p className="text-xs text-muted-foreground">
            All must match. These filters stay unchanged when you save.
          </p>
          <dl className="grid grid-cols-1 gap-1.5 text-xs">
            {filters.map(([name, values]) => (
              <div key={name} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                <dt>{name}</dt>
                <dd className="font-mono">
                  <bdi>
                    {values.length
                      ? values.map((value) => JSON.stringify(value)).join(", ")
                      : "No patterns"}
                  </bdi>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="grid grid-cols-1 gap-1.5">
        <label htmlFor={`${id}-reason`} className="font-medium">
          Reason <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <Input
          id={`${id}-reason`}
          value={rule.reason ?? ""}
          className="min-h-11 text-base sm:text-sm"
          placeholder="Shown in the audit log"
          onChange={(event) => update({ reason: event.target.value })}
        />
      </div>
    </div>
  );
}

export function RuleEditor({ rules, onChange, disabled }: RuleEditorProps) {
  const id = useId();
  const [expanded, setExpanded] = useState<number | null>(rules.length ? 0 : null);
  const dragging = useRef<number | null>(null);

  function focusRule(index: number) {
    setExpanded(index < 0 ? null : index);
    const target = index < 0 ? `${id}-add` : `${id}-${index}`;
    requestAnimationFrame(() => document.getElementById(target)?.focus());
  }

  function addRule() {
    onChange([...rules, { id: crypto.randomUUID(), action: "allow", tool: "", reason: "" }]);
    focusRule(rules.length);
  }

  function removeRule(index: number) {
    const next = rules.filter((_, i) => i !== index);
    onChange(next);
    focusRule(Math.min(index, next.length - 1));
  }

  function reorder(from: number, to: number) {
    if (disabled || from === to) return;
    onChange(moveRule(rules, from, to));
    focusRule(to);
  }

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 border-t border-border pt-3">
      <legend className="sr-only">Policy rules</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">Rules</h3>
          <p className="text-xs text-muted-foreground">The first match wins, from top to bottom.</p>
        </div>
        <Button
          id={`${id}-add`}
          type="button"
          variant="outline"
          size="sm"
          onClick={addRule}
          className="min-h-11 gap-1.5"
        >
          <Plus aria-hidden="true" className="size-4" />
          Add rule
        </Button>
      </div>

      {!rules.length && (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
          Add a rule to choose which requests to allow, ask about or deny.
        </p>
      )}

      <ol className="space-y-2">
        {rules.map((rule, i) => {
          const open = expanded === i;
          const heading = `${id}-${i}`;
          return (
            <li
              key={rule.id ?? heading}
              className={cn(
                "rounded-lg border bg-card",
                open ? "border-primary/60" : "border-border"
              )}
              onDragOver={(event) => {
                if (dragging.current !== null) event.preventDefault();
              }}
              onDrop={(event) => {
                if (dragging.current === null) return;
                event.preventDefault();
                reorder(dragging.current, i);
                dragging.current = null;
              }}
            >
              <div className="flex flex-wrap items-center gap-x-1 px-2 py-1">
                <button
                  type="button"
                  id={heading}
                  aria-expanded={open}
                  aria-controls={`${heading}-fields`}
                  draggable={rules.length > 1 && !disabled}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("application/x-codepiper-rule", String(i));
                    dragging.current = i;
                  }}
                  onDragEnd={() => {
                    dragging.current = null;
                  }}
                  className="flex min-h-11 flex-1 items-center gap-1 rounded px-1 text-sm font-semibold hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => setExpanded(open ? null : i)}
                >
                  {rules.length > 1 && (
                    <GripVertical
                      aria-hidden="true"
                      className="size-4 shrink-0 cursor-grab text-muted-foreground"
                    />
                  )}
                  Rule {i + 1}
                  <ChevronDown
                    aria-hidden="true"
                    className={cn("size-4 shrink-0", open && "rotate-180")}
                  />
                </button>
                <div className="ml-auto flex flex-wrap [&>button]:!size-[max(44px,2rem)]">
                  {rules.length > 1 && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move rule ${i + 1} up`}
                        disabled={i === 0}
                        onClick={() => reorder(i, i - 1)}
                      >
                        <ArrowUp aria-hidden="true" className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move rule ${i + 1} down`}
                        disabled={i === rules.length - 1}
                        onClick={() => reorder(i, i + 1)}
                      >
                        <ArrowDown aria-hidden="true" className="size-4" />
                      </Button>
                    </>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="hover:text-destructive"
                    aria-label={`Remove rule ${i + 1}`}
                    onClick={() => removeRule(i)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>
              </div>
              <p
                role="status"
                aria-label={`Rule ${i + 1} preview`}
                className="px-3 pb-3 text-sm leading-relaxed [overflow-wrap:anywhere]"
              >
                <bdi>{rulePreview(rule)}</bdi>
              </p>
              <div id={`${heading}-fields`} hidden={!open}>
                {open && (
                  <RuleFields
                    rule={rule}
                    update={(changes) =>
                      onChange(rules.map((r, index) => (index === i ? { ...r, ...changes } : r)))
                    }
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </fieldset>
  );
}
