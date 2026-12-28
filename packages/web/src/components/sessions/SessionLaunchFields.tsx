import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { availability, providerBlocker } from "../../lib/providerAvailability";
import { describeProvider, getProviderCapabilityLabels } from "../../lib/providerCapabilities";
import { getProviderPresentation } from "../../lib/providerPresentation";
import { cn } from "../../lib/utils";
import type {
  ProviderId,
  ProviderInfo,
  ValidateGitResult,
  ValidateSessionResult,
} from "../../types/api";

export const alertStyle = "text-sm [overflow-wrap:anywhere] text-red-700 dark:text-red-300";
export const warningStyle = "text-sm [overflow-wrap:anywhere] text-amber-800 dark:text-amber-300";
export const inputStyle = "min-h-[44px] min-w-0 !text-base sm:!text-sm";
export const selectStyle = cn(
  inputStyle,
  "w-full rounded-md border bg-background px-3 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
);
export const checkStyle = "flex min-h-[44px] cursor-pointer items-center gap-3 text-sm";
export const linkStyle =
  "min-h-[44px] rounded px-1 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";

const labels = {
  ready: "CLI found",
  unknown: "Not checked",
  cli: "CLI missing",
  tmux: "tmux missing",
  both: "CLI and tmux missing",
};

function providerHint(provider: ProviderInfo, dangerous: boolean) {
  const status = availability(provider);
  if (status === "unknown")
    return "The daemon did not report installed tools. You can still try to launch.";
  if (status === "ready") {
    return dangerous
      ? "Dangerous Mode is on. CodePiper policy checks are off for this launch."
      : describeProvider(provider);
  }
  return `${providerBlocker(provider)} Install the missing tools on the machine running CodePiper, then check again.`;
}

export function ProviderChoice({
  options,
  selected,
  dangerous,
  pending,
  failed,
  choose,
  retry,
}: {
  options: readonly ProviderInfo[];
  selected?: ProviderInfo;
  dangerous: boolean;
  pending: boolean;
  failed: boolean;
  choose: (id: ProviderId) => void;
  retry: () => void;
}) {
  const status = selected && availability(selected);
  const missing = status !== "ready" && status !== "unknown";
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-2 text-sm font-semibold">Provider</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5rem),1fr))] gap-2">
        {options.map((option) => {
          const { icon: Icon, className } = getProviderPresentation(option.id);
          const state = availability(option);
          const active = selected?.id === option.id;
          const label = pending ? "Checking…" : labels[state];
          return (
            <button
              type="button"
              key={option.id}
              aria-label={option.label}
              aria-description={label}
              aria-pressed={active}
              onClick={() => choose(option.id)}
              className={cn(
                "relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-xs font-semibold sm:text-sm [overflow-wrap:anywhere] transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                active ? "border-primary bg-primary/5" : "hover:bg-muted"
              )}
            >
              <span className={cn("rounded-lg border p-1.5", className)}>
                <Icon aria-hidden className="size-4" />
              </span>
              <span className="flex min-h-8 items-center sm:min-h-0">{option.label}</span>
              {active && (
                <CheckCircle2
                  aria-hidden
                  className="absolute right-1.5 top-1.5 size-3.5 text-primary"
                />
              )}
              <span
                className={cn(
                  "text-xs font-normal",
                  state === "ready" || state === "unknown"
                    ? "text-muted-foreground"
                    : "text-amber-800 dark:text-amber-300"
                )}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
      {pending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Checking the daemon for installed tools…
        </p>
      ) : (
        <>
          <p
            role={failed || missing ? "alert" : "status"}
            className={cn(
              "text-sm",
              failed || missing || dangerous ? warningStyle : "text-muted-foreground"
            )}
          >
            {failed
              ? "Couldn’t load providers from the daemon. Check the connection, then try again."
              : selected
                ? providerHint(selected, dangerous)
                : "This daemon doesn’t offer that provider. Choose one from the list."}
          </p>
          {(failed || missing || status === "unknown") && (
            <button type="button" className={linkStyle} onClick={retry}>
              Check providers again
            </button>
          )}
          {selected && !failed && !dangerous && (
            <div className="flex flex-wrap gap-1.5">
              {getProviderCapabilityLabels(selected).map((label) => (
                <span
                  key={label}
                  className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground"
                >
                  {label}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

export function CheckFeedback({
  check,
  kind,
}: {
  check: {
    data?: ValidateSessionResult | ValidateGitResult;
    pending: boolean;
    failed: boolean;
    retry: () => void;
  };
  kind: "directory" | "branch";
}) {
  const { data, pending, failed, retry } = check;
  if (pending)
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden /> Checking {kind}…
      </p>
    );
  if (!(failed || data)) return null;
  if (!data?.valid)
    return (
      <div role="alert" className={alertStyle}>
        <div className="flex gap-2">
          <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {data?.errors.join(" ") ||
              `Couldn’t check the ${kind}. Check the connection to the daemon.`}
          </span>
        </div>
        <button type="button" className={linkStyle} onClick={retry}>
          Retry {kind} check
        </button>
      </div>
    );
  return (
    <div role="status" className="space-y-1 text-sm">
      <p className="flex flex-wrap items-center gap-x-2 text-emerald-700 dark:text-emerald-300">
        <span className="inline-flex items-center gap-2">
          <CheckCircle2 aria-hidden className="size-4 shrink-0" />
          {kind === "directory" ? "Directory valid" : "Branch ready"}
        </span>
        {"isGitRepo" in data && data.isGitRepo && (
          <span className="min-w-0 break-all">
            · {data.gitInfo?.currentBranch || "Git repository"}
          </span>
        )}
      </p>
      {data.warnings.map((warning) => (
        <p className={warningStyle} key={warning}>
          {warning}
        </p>
      ))}
    </div>
  );
}
