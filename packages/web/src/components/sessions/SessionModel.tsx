import {
  type LaunchModel,
  modelLabel,
  previousModels,
  requestedModel,
} from "@codepiper/core/src/launchModel";
import { resumeTarget } from "@codepiper/core/src/providerSession";
import { ChevronDown, RefreshCw, X } from "lucide-react";
import { useCallback, useState } from "react";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { getProviderPresentation } from "@/lib/providerPresentation";
import { isActiveSession } from "@/lib/utils";
import type { ProviderInfo, Session } from "@/types/api";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { ModelPicker, useModelPicker } from "./ModelPicker";
import { modelChoices } from "./modelChoice";
import { ProviderBadge } from "./ProviderBadge";

const noSessions: Session[] = [];

interface Reopen {
  provider: ProviderInfo;
  busy: boolean;
  reopen: (choice: LaunchModel) => Promise<boolean>;
}

export function SessionModel({ session, ...actions }: { session: Session } & Reopen) {
  const [open, setOpen] = useState(false);
  const label = getProviderPresentation(session.provider).label;
  const reopenable = !!actions.provider.launchHints?.model && !!resumeTarget(session);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        type="button"
        className="inline-flex min-h-9 min-w-0 items-center gap-1 rounded-md text-muted-foreground hover:text-foreground"
        aria-label={`${label} model details`}
      >
        <ProviderBadge provider={session.provider} />
        <ChevronDown aria-hidden className="size-3.5" />
      </DialogTrigger>
      <DialogContent className="max-h-[88dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl p-5">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>{label} model</DialogTitle>
          <DialogClose
            className="grid size-11 place-items-center rounded-md hover:bg-accent"
            aria-label="Close model details"
          >
            <X size={16} aria-hidden />
          </DialogClose>
        </div>
        <DialogDescription>
          The provider can change models after launch. The latest reply may differ from the next
          one.
        </DialogDescription>
        <Observation session={session} />
        <p className="border-t pt-3 text-sm">
          To change models, type{" "}
          <code>{session.provider === "opencode" ? "/models" : "/model"}</code> at an empty prompt
          in the terminal.
        </p>
        {reopenable && <AnotherModel session={session} {...actions} done={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function AnotherModel({
  session,
  provider,
  busy,
  reopen,
  done,
}: { session: Session; done: () => void } & Reopen) {
  const [choice, setChoice] = useState<LaunchModel>({});
  const picker = useModelPicker(noSessions);
  const { error } = modelChoices(provider, choice, picker.models);
  const live = isActiveSession(session);
  return (
    <section className="space-y-2" aria-label={live ? "Restart" : "Resume"}>
      <p className="text-sm">
        {!live
          ? "Resume the conversation with another model."
          : provider.capabilities.nativeHooks
            ? "Or restart with another model. The terminal restarts and the conversation goes on. This is refused while a turn or a subagent is running or a question is open."
            : `Or restart with another model. The terminal restarts and the conversation goes on. CodePiper cannot see whether ${provider.label} is working, and a running turn stops.`}
      </p>
      <ModelPicker
        provider={provider}
        choice={choice}
        catalog={picker}
        onChange={setChoice}
        error={error}
      />
      <Button
        type="button"
        className="min-h-11"
        disabled={busy || !!error || !modelLabel(choice)}
        onClick={async () => {
          if (await reopen(choice)) done();
        }}
      >
        {live ? "Restart with this model" : "Resume with this model"}
      </Button>
    </section>
  );
}

function Observation({ session }: { session: Session }) {
  const read = useCallback(
    (signal: AbortSignal) => api.sessionModel(session.id, signal),
    [session.id]
  );
  const { data, failed, pending, retry } = useLaunchCheck(read);
  const previous = previousModels(data);
  const stamp = data?.observedAt && new Date(data.observedAt);
  return (
    <>
      <dl className="space-y-3 text-sm [overflow-wrap:anywhere]" aria-live="polite">
        <div>
          <dt className="text-xs text-muted-foreground">Requested at launch</dt>
          <dd className="font-medium">
            {modelLabel(data?.launch ?? requestedModel(session)) || "No request recorded"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last model in the transcript</dt>
          <dd className="font-medium">
            {pending
              ? "Checking…"
              : failed
                ? "Couldn’t read model details."
                : data?.source === "transcript"
                  ? data.model
                  : "No observation recorded"}
          </dd>
          {data?.source === "transcript" && stamp && Number.isFinite(stamp.getTime()) && (
            <dd className="text-xs text-muted-foreground">
              <time dateTime={data.observedAt}>{stamp.toLocaleString()}</time>
            </dd>
          )}
        </div>
        {data?.effort && (
          <div>
            <dt className="text-xs text-muted-foreground">Last reported effort</dt>
            <dd className="font-medium">{data.effort}</dd>
          </div>
        )}
      </dl>
      {previous.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer py-2 font-medium">Earlier replies</summary>
          <ol className="divide-y text-xs">
            {previous.map(({ model, observedAt, eventId }) => (
              <li
                key={eventId}
                className="flex flex-wrap items-baseline justify-between gap-1 py-2"
              >
                <span className="font-mono [overflow-wrap:anywhere]">{model}</span>
                <time className="text-muted-foreground" dateTime={observedAt}>
                  {new Date(observedAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ol>
        </details>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={retry}
        className="min-h-11 justify-self-start gap-2"
      >
        <RefreshCw aria-hidden size={14} />
        Refresh model
      </Button>
    </>
  );
}
