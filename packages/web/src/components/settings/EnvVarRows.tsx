import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface EnvVarRow {
  id: string;
  key: string;
  value: string;
}

let rowIdCounter = 0;
export function newRow(key = ""): EnvVarRow {
  return { id: `row-${++rowIdCounter}`, key, value: "" };
}

interface EnvVarRowsProps {
  rows: EnvVarRow[];
  onChange: (rows: EnvVarRow[]) => void;
  /** Names that already have a value on the daemon. */
  saved?: string[];
}

export function EnvVarRows({ rows, onChange, saved }: EnvVarRowsProps) {
  const updateRow = (index: number, change: Partial<EnvVarRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <div>
      <span className="text-xs font-medium text-muted-foreground mb-2 block">Variables</span>
      <div className="space-y-2">
        {rows.map((row, i) => (
          <div key={row.id} className="flex items-center gap-2">
            <Input
              placeholder="KEY"
              value={row.key}
              onChange={(e) => updateRow(i, { key: e.target.value })}
              className="bg-background border-border font-mono text-xs flex-[2]"
            />
            <span className="text-muted-foreground/40 text-xs">=</span>
            <Input
              type="password"
              placeholder={saved?.includes(row.key.trim()) ? "Unchanged" : "value"}
              value={row.value}
              onChange={(e) => updateRow(i, { value: e.target.value })}
              className="bg-background border-border font-mono text-xs flex-[3]"
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 shrink-0 text-muted-foreground hover:text-red-400"
              onClick={() => onChange(rows.filter((_, index) => index !== i))}
              disabled={rows.length <= 1}
            >
              <Minus className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() => onChange([...rows, newRow()])}
        className="mt-2 text-xs h-8 border-dashed"
      >
        <Plus className="h-3 w-3 mr-1" />
        Add Variable
      </Button>
    </div>
  );
}
