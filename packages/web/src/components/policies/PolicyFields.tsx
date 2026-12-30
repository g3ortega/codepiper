import { type Dispatch, type SetStateAction, useId } from "react";
import { Input } from "@/components/ui/input";
import type { PolicyRule } from "@/types/api";
import { RuleEditor } from "./RuleEditor";

export interface PolicyForm {
  name: string;
  description: string;
  priority: number;
  enabled: boolean;
  rules: PolicyRule[];
}

interface PolicyFieldsProps {
  form: PolicyForm;
  setForm: Dispatch<SetStateAction<PolicyForm>>;
  disabled: boolean;
  placeholders?: boolean;
}

export function PolicyFields({ form, setForm, disabled, placeholders }: PolicyFieldsProps) {
  const id = useId();

  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="grid grid-cols-1 gap-1.5">
          <label
            htmlFor={`${id}-name`}
            className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
          >
            Name *
          </label>
          <Input
            id={`${id}-name`}
            placeholder={placeholders ? "My Policy" : undefined}
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            className="min-h-11 border-border bg-muted/30 text-base sm:text-sm"
          />
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          <label
            htmlFor={`${id}-priority`}
            className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
          >
            Priority
          </label>
          <Input
            id={`${id}-priority`}
            type="number"
            value={form.priority}
            onChange={(e) =>
              setForm((f) => ({ ...f, priority: parseInt(e.target.value, 10) || 0 }))
            }
            className="min-h-11 border-border bg-muted/30 text-base sm:text-sm font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-1.5">
        <label
          htmlFor={`${id}-description`}
          className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
        >
          Description
        </label>
        <Input
          id={`${id}-description`}
          placeholder={placeholders ? "Optional description" : undefined}
          value={form.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          className="min-h-11 border-border bg-muted/30 text-base sm:text-sm"
        />
      </div>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id={`${id}-enabled`}
          checked={form.enabled}
          onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
          className="rounded border-border"
        />
        <label
          htmlFor={`${id}-enabled`}
          className="flex items-center min-h-11 text-sm text-muted-foreground"
        >
          Enabled
        </label>
      </div>

      <RuleEditor
        disabled={disabled}
        rules={form.rules}
        onChange={(rules) => setForm((f) => ({ ...f, rules }))}
      />
    </div>
  );
}
