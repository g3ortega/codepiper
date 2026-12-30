import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface SettingsCardProps {
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
}

export function SettingsCard({ icon: Icon, title, description, children }: SettingsCardProps) {
  return (
    <div className="border border-border rounded-lg p-5">
      <div className="flex items-center gap-2 mb-1">
        <Icon className="h-4 w-4 text-cyan-400" />
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      <p className="text-xs text-muted-foreground mb-4 ml-6">{description}</p>

      {children}
    </div>
  );
}
