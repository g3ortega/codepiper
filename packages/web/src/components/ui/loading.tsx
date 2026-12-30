import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Loading({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={cn("flex justify-center items-center", className)}>
      <div className="flex items-center gap-3 text-muted-foreground">
        <div className="w-4 h-4 border-2 border-cyan-500/30 border-t-cyan-500 rounded-full animate-spin" />
        <span className="text-sm">{children}</span>
      </div>
    </div>
  );
}
