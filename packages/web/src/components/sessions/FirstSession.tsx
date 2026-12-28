import {
  ArrowRight,
  CheckCircle2,
  CircleHelp,
  CircleMinus,
  RefreshCw,
  SquareTerminal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useProviderCatalog } from "@/lib/hooks/useProviderCatalog";
import { availability } from "@/lib/providerAvailability";
import { getProviderPresentation } from "@/lib/providerPresentation";
import { cn } from "@/lib/utils";
import type { ProviderInfo } from "@/types/api";
import { CreateSessionDialog } from "./CreateSessionDialog";

type SessionOpener = { onOpenChange: (open: boolean) => void };

function ProviderRow({ provider, onOpenChange }: SessionOpener & { provider: ProviderInfo }) {
  const state = availability(provider);
  const detected = state === "ready";
  const blocked = !detected && state !== "unknown";
  const { icon: Icon, className } = getProviderPresentation(provider.id);
  const Status = detected ? CheckCircle2 : blocked ? CircleMinus : CircleHelp;
  const missing =
    state === "both"
      ? "Missing command and tmux"
      : state === "tmux"
        ? "Missing tmux"
        : "Command not found";
  const description = provider.capabilities.supportsTranscriptTailing
    ? "Terminal, conversation and usage"
    : provider.capabilities.interactiveOnly
      ? "Standalone terminal"
      : "Terminal with input checks";
  const row = (
    <>
      <span className={cn("grid size-10 shrink-0 place-items-center rounded-lg border", className)}>
        <Icon size={19} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-semibold">{provider.label}</span>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{description}</span>
      </span>
      <span
        className={cn(
          "flex items-center gap-1.5 text-xs max-sm:col-start-2",
          detected ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"
        )}
      >
        <Status size={14} aria-hidden />
        {detected ? "Command found" : blocked ? missing : "Unchecked"}
      </span>
      <span className="flex w-5 items-center justify-center max-sm:col-start-3 max-sm:row-start-1 max-sm:row-span-2">
        {!blocked && <ArrowRight size={17} className="text-primary" aria-hidden />}
      </span>
    </>
  );
  const style =
    "grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-4 text-left sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:px-5";
  if (blocked) return <div className={cn(style, "bg-muted/35")}>{row}</div>;
  return (
    <CreateSessionDialog initialProvider={provider.id} onOpenChange={onOpenChange}>
      <button
        type="button"
        aria-label={`Start with ${provider.label}`}
        className={cn(
          style,
          "hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        )}
      >
        {row}
      </button>
    </CreateSessionDialog>
  );
}

export function FirstSession({ onOpenChange }: SessionOpener) {
  const { providers, pending, failed, retry } = useProviderCatalog();
  const missing = providers.filter((p) => p.availability && !p.availability.onPath);
  const missingTmux = providers.some((p) => p.availability && !p.availability.tmuxOnPath);
  const found = providers.filter((p) => availability(p) === "ready");
  const unknown = providers.some((p) => availability(p) === "unknown");
  const commands = [
    ...(missingTmux ? ["tmux"] : []),
    ...missing.map((p) => p.availability?.command),
  ];
  const sorted = [...providers].sort(
    (a, b) => Number(availability(b) === "ready") - Number(availability(a) === "ready")
  );
  return (
    <section
      aria-labelledby="first-session-title"
      className="min-w-0 overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
        <h2 id="first-session-title" className="flex items-center gap-2 text-base font-semibold">
          <SquareTerminal size={18} aria-hidden /> Start a session
        </h2>
        <Button
          type="button"
          variant="ghost"
          className="h-11 gap-2 px-2 text-xs"
          onClick={retry}
          disabled={pending}
        >
          <RefreshCw size={14} aria-hidden className={pending ? "motion-safe:animate-spin" : ""} />
          {pending ? "Checking…" : "Recheck"}
        </Button>
      </header>
      {pending ? (
        <p role="status" className="p-6 text-sm text-muted-foreground">
          Checking tools on the daemon host…
        </p>
      ) : (
        <>
          {!(found.length || unknown) && (
            <p role="status" className="border-b bg-amber-500/5 px-5 py-4 text-sm font-medium">
              {missingTmux
                ? "Install tmux to open a terminal."
                : "Install a coding tool on the daemon host to start."}
            </p>
          )}
          <ul className="divide-y" aria-label="Provider commands">
            {sorted.map((provider) => (
              <li key={provider.id}>
                <ProviderRow provider={provider} onOpenChange={onOpenChange} />
              </li>
            ))}
          </ul>
          <footer className="space-y-2 border-t bg-muted/35 px-4 py-4 text-xs leading-5 text-muted-foreground sm:px-5">
            {commands.length > 0 && (
              <p className="break-words">
                Missing from the daemon’s PATH:{" "}
                <code className="text-foreground">{commands.join(", ")}</code>. Run{" "}
                <code className="select-all text-foreground">codepiper doctor</code> on that
                machine, then recheck.
              </p>
            )}
            {(failed || unknown) && (
              <p role="status">
                Command availability is unknown. Check the daemon or try a provider.
              </p>
            )}
            {!!found.length && (
              <p>
                CodePiper checks for commands. Sign in to your provider in the terminal if prompted.
              </p>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
