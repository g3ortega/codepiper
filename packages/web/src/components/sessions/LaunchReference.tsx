import { Check, Copy } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";

export function LaunchReference({ id }: { id: string }) {
  const valueId = useId();
  const [state, setState] = useState<"pending" | "copied" | "failed">();
  async function copy() {
    setState("pending");
    try {
      await navigator.clipboard.writeText(id);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="min-w-0 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0">
          Launch reference{" "}
          <code id={valueId} className="select-all break-all text-foreground">
            {id}
          </code>
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-auto min-h-11 gap-2 text-xs"
          aria-describedby={valueId}
          disabled={state === "pending"}
          onClick={copy}
        >
          {state === "copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
          Copy reference
        </Button>
      </div>
      <p role="status">
        {state === "copied" && "Reference copied."}
        {state === "pending" && "Copying reference…"}
        {state === "failed" && "Couldn’t copy. Select the reference above and copy it manually."}
      </p>
      <p>Use this reference in Sessions → Find launch.</p>
    </div>
  );
}
