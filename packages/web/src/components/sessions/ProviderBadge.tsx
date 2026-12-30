import { ProviderLogo } from "@/components/sessions/ProviderLogo";
import { getProviderInfo } from "@/lib/providerCapabilities";
import { cn } from "@/lib/utils";

interface ProviderBadgeProps {
  provider: string;
  compact?: boolean;
  className?: string;
}

export function ProviderBadge({ provider, compact = false, className }: ProviderBadgeProps) {
  const { label } = getProviderInfo(provider);
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs font-medium text-foreground",
        !compact && "rounded-md border bg-card px-2 py-1",
        className
      )}
    >
      <ProviderLogo provider={provider} size={compact ? 16 : 18} />
      <bdi className="truncate">{label}</bdi>
    </span>
  );
}
