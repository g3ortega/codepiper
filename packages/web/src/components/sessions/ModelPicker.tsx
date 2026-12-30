import type { BundledModel, LaunchModel } from "@codepiper/core/src/launchModel";
import { modelLabel, requestedModel } from "@codepiper/core/src/launchModel";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import type { ProviderInfo, Session } from "@/types/api";
import { modelChoices } from "./modelChoice";
import { alertStyle, inputStyle, linkStyle, selectStyle } from "./SessionLaunchFields";

const aliases = [
  "default",
  "best",
  "opus",
  "sonnet",
  "haiku",
  "fable",
  "opusplan",
  "opus[1m]",
  "sonnet[1m]",
].map((id): BundledModel => ({ id, efforts: [] }));
const readModels = (signal: AbortSignal) => api.bundledModels(signal);
const none: BundledModel[] = [];

export function useModelPicker(sessions: Session[]) {
  const [requested, request] = useState(false);
  const check = useLaunchCheck(requested ? readModels : null);
  const recent = useMemo(() => {
    const names = new Map<string, Set<string>>();
    for (const session of sessions) {
      const id = requestedModel(session)?.model;
      if (!id) continue;
      const models = names.get(session.provider) ?? new Set<string>();
      if (models.size < 4) models.add(id);
      names.set(session.provider, models);
    }
    return names;
  }, [sessions]);
  return { recent, request, ...check, models: check.data?.models ?? none };
}

type Catalog = ReturnType<typeof useModelPicker>;

export function ModelPicker({
  provider,
  choice,
  catalog,
  onChange,
  slot,
  error,
}: {
  provider: ProviderInfo;
  choice: LaunchModel;
  catalog: Catalog;
  onChange: (choice: LaunchModel) => void;
  slot?: string;
  error?: string;
}) {
  const [typing, setTyping] = useState(false);
  const hints = provider.launchHints?.model;
  if (!(hints || error))
    return provider.id === "opencode" && !slot ? (
      <p className="text-sm text-muted-foreground">
        Choose a model with <code>/models</code> in the OpenCode terminal.
      </p>
    ) : null;

  const suffix = slot ? ` ${slot}` : "";
  const bundle = hints?.bundled;
  const entries = bundle ? catalog.models : aliases;
  const listed = new Set(entries.map(({ id }) => id));
  const recent = [...(catalog.recent.get(provider.id) ?? [])].filter((id) => !listed.has(id));
  const custom =
    typing ||
    (choice.model !== undefined && !listed.has(choice.model) && !recent.includes(choice.model));
  const { efforts, defaultEffort } = modelChoices(provider, choice, catalog.models);

  function reset() {
    setTyping(false);
    onChange({});
  }

  return (
    <div className="min-w-0">
      <details
        className="group min-w-0 rounded-lg border bg-background"
        onToggle={(event) => {
          if (event.currentTarget.open && bundle) catalog.request(true);
        }}
      >
        <summary
          className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
          aria-label={`Model and effort${suffix} · ${modelLabel(choice) || "Provider default"}`}
        >
          <SlidersHorizontal aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">Model</span>
          <span className="ml-auto min-w-0 text-right text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {modelLabel(choice) || "Provider default"}
          </span>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-open:rotate-180"
          />
        </summary>
        <div className="min-w-0 space-y-2 border-t px-3 pb-2 pt-3">
          {hints && (
            <>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
                <label className="min-w-0 space-y-1 text-xs font-medium">
                  <span>{provider.label} model</span>
                  <select
                    aria-label={`Model${suffix}`}
                    className={selectStyle}
                    value={custom ? ":custom" : (choice.model ?? "")}
                    onChange={(event) => {
                      const next = event.target.value;
                      setTyping(next === ":custom");
                      onChange(next ? { model: next === ":custom" ? "" : next } : {});
                    }}
                  >
                    <option value="">Provider default</option>
                    {entries.length > 0 && (
                      <optgroup label={bundle ? "Bundled with Codex" : "Claude aliases"}>
                        {entries.map(({ id, replacedBy }) => (
                          <option value={id} key={id}>
                            {replacedBy ? `${id} (Codex suggests ${replacedBy})` : id}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {recent.length > 0 && (
                      <optgroup label="Recent requests">
                        {recent.map((id) => (
                          <option value={id} key={id}>
                            {id}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <option value=":custom">Enter model ID…</option>
                  </select>
                </label>
                {(efforts.length > 0 || choice.effort) && (
                  <label className="min-w-0 space-y-1 text-xs font-medium">
                    <span>Reasoning effort</span>
                    <select
                      aria-label={`Reasoning effort${suffix}`}
                      className={selectStyle}
                      value={choice.effort ?? ""}
                      onChange={(event) =>
                        onChange({ ...choice, effort: event.target.value || undefined })
                      }
                    >
                      <option value="">
                        {defaultEffort ? `Default (${defaultEffort})` : "Provider default"}
                      </option>
                      {choice.effort && !efforts.includes(choice.effort) && (
                        <option value={choice.effort} disabled>
                          {choice.effort} (unavailable)
                        </option>
                      )}
                      {efforts.map((level) => (
                        <option value={level} key={level}>
                          {level}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {custom && (
                <Input
                  className={inputStyle}
                  aria-label={`Model ID${suffix}`}
                  placeholder="Provider model ID"
                  value={choice.model ?? ""}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => onChange({ model: e.target.value })}
                />
              )}
              {bundle && catalog.pending ? (
                <p role="status" className="text-xs text-muted-foreground">
                  Reading the local Codex list…
                </p>
              ) : bundle && catalog.failed ? (
                <div className="text-xs text-muted-foreground">
                  Couldn't read the local list. Enter a model ID or{" "}
                  <button className={linkStyle} type="button" onClick={catalog.retry}>
                    retry
                  </button>
                  .
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {bundle
                    ? "The local list may include models your account can't use."
                    : "Aliases follow your Claude settings. Enter a full ID to request a specific version."}
                </p>
              )}
            </>
          )}
          {(choice.model !== undefined || choice.effort) && (
            <button type="button" className={linkStyle} onClick={reset}>
              Use provider defaults
            </button>
          )}
        </div>
      </details>
      {error && (
        <p role="alert" className={alertStyle}>
          {error}
        </p>
      )}
    </div>
  );
}
