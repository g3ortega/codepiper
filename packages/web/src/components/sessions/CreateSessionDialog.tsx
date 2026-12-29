import { modelLabel } from "@codepiper/core/src/launchModel";
import { forkSource } from "@codepiper/core/src/providerSession";
import { ChevronDown, GitBranch, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { useLaunchCheck } from "../../lib/hooks/useLaunchCheck";
import { useProviderCatalog } from "../../lib/hooks/useProviderCatalog";
import { chooseProvider, providerBlocker } from "../../lib/providerAvailability";
import { cn } from "../../lib/utils";
import type { ProviderId, Session } from "../../types/api";
import { FolderPicker, recentFolders } from "../FolderPicker";
import { useInitialLibraryVisit, useSessionNavigation } from "../layout/SessionNavigation";
import { sessionPath } from "../layout/sessionOrder";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { ModelPicker, useModelPicker } from "./ModelPicker";
import { modelChoices } from "./modelChoice";
import {
  alertStyle,
  CheckFeedback,
  checkStyle,
  inputStyle,
  linkStyle,
  ProviderChoice,
  selectStyle,
  warningStyle,
} from "./SessionLaunchFields";
import { SessionLaunchNotice, useSessionLaunch } from "./SessionLaunchProvider";
import {
  creationFailure,
  defaultOptions,
  directoryIssue,
  type LaunchOptions,
  launchOutcomeUnknown,
  prepareLaunch,
} from "./sessionLaunch";

interface CreateSessionDialogProps {
  initialProvider?: ProviderId;
  resumeFrom?: Session;
  onOpenChange?: (open: boolean) => void;
  onSessionCreated?: () => void;
  children?: ReactNode;
}

const footerAction =
  "min-h-[44px] max-w-full !h-auto !px-[14px] !py-[8px] [overflow-wrap:anywhere]";
const loadWorkspaces = (signal: AbortSignal) => api.getWorkspaces(signal);
const loadEnvironments = (signal: AbortSignal) => api.getEnvSets(signal);

export function CreateSessionDialog({
  children,
  initialProvider,
  resumeFrom,
  onOpenChange,
  onSessionCreated,
}: CreateSessionDialogProps) {
  const [open, setOpen] = useState(false);
  const [previousId, setPreviousId] = useState<string>();
  const { attempt } = useSessionLaunch();
  const [creating, setCreating] = useState(false);
  function changeOpen(next: boolean) {
    if (next) setPreviousId(attempt?.id);
    setOpen(next);
    onOpenChange?.(next);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!creating) changeOpen(next);
      }}
    >
      <DialogTrigger asChild>
        {children ?? (
          <Button className="gap-1.5">
            <Plus aria-hidden className="size-4" /> New Session
          </Button>
        )}
      </DialogTrigger>
      {open && attempt && previousId === attempt.id ? (
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Previous launch</DialogTitle>
            <DialogDescription>
              {attempt.sending
                ? "Your request is still in progress."
                : "Check the existing request before starting another session."}
            </DialogDescription>
          </DialogHeader>
          <SessionLaunchNotice close={() => changeOpen(false)} />
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
        </DialogContent>
      ) : (
        open && (
          <SessionForm
            initialProvider={resumeFrom?.provider ?? initialProvider}
            resumeFrom={resumeFrom}
            creating={creating}
            setCreating={setCreating}
            onSessionCreated={() => {
              changeOpen(false);
              onSessionCreated?.();
            }}
          />
        )
      )}
    </Dialog>
  );
}

function SessionForm({
  initialProvider,
  resumeFrom,
  creating,
  setCreating,
  onSessionCreated,
}: {
  initialProvider?: ProviderId;
  resumeFrom?: Session;
  creating: boolean;
  setCreating: (busy: boolean) => void;
  onSessionCreated: () => void;
}) {
  const navigate = useNavigate();
  const { sessions, refresh } = useSessionNavigation();
  const { launch } = useSessionLaunch();
  const query = useInitialLibraryVisit()?.query;
  const [explicitProvider, setExplicitProvider] = useState(
    initialProvider ?? (query?.provider || undefined)
  );
  const [typedPath, setTypedPath] = useState(
    resumeFrom ? (resumeFrom.metadata?.worktree ? "" : resumeFrom.cwd) : (query?.project ?? "")
  );
  const [workspaceId, setWorkspaceId] = useState("");
  const [options, setOptions] = useState<LaunchOptions>(
    resumeFrom ? { ...defaultOptions, mode: "resume" } : defaultOptions
  );
  const [advanced, setAdvanced] = useState(!!resumeFrom);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<{ message: string; uncertain: boolean }>();
  const submitting = useRef(false);
  const mounted = useRef(true);
  const errorMessage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorMessage.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const pathList = useId();
  const branchList = useId();
  const resumeInput = useId();
  const branchInput = useId();
  const argsInput = useId();
  const fallbackInput = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const providerList = useProviderCatalog();
  const picker = useModelPicker(sessions);
  const workspaceList = useLaunchCheck(loadWorkspaces);
  const envList = useLaunchCheck(loadEnvironments);
  const { providers } = providerList;
  const selected = chooseProvider(providers, explicitProvider);
  const workspaces = workspaceList.data?.workspaces ?? [];
  const envSets = envList.data?.envSets ?? [];
  const workspace = workspaces.find((item) => item.id === workspaceId);
  const cwd = workspaceId ? (workspace?.path ?? "") : typedPath;
  const pathError = directoryIssue(cwd);
  const recentPaths = useMemo(() => recentFolders(sessions), [sessions]);
  const readDirectory = useMemo(
    () =>
      cwd && !pathError ? (signal: AbortSignal) => api.validateSession({ cwd }, signal) : null,
    [cwd, pathError]
  );
  const directory = useLaunchCheck(readDirectory, 300);
  const interactive = selected?.capabilities.interactiveOnly;
  const resuming = !interactive && options.mode !== "new";
  const canUseWorktree = !resuming && directory.data?.valid && directory.data.isGitRepo;
  const worktree = canUseWorktree ? options.worktree : undefined;
  const branch = worktree?.branch.trim();
  const createBranch = worktree?.createBranch;
  const readBranch = useMemo(
    () =>
      branch && createBranch !== undefined
        ? (signal: AbortSignal) => api.validateGit({ cwd, branch, createBranch }, signal)
        : null,
    [cwd, branch, createBranch]
  );
  const branchCheck = useLaunchCheck(readBranch, 300);
  const { request, argsError, modelError } = selected
    ? prepareLaunch(selected, cwd, { ...options, worktree })
    : {};
  const choice = options.choice ?? {};
  const modelIssue =
    modelError ?? (selected && modelChoices(selected, choice, picker.models).error);
  const parent =
    resumeFrom && resumeFrom.provider === selected?.id ? forkSource(resumeFrom) : undefined;
  const sameAsParent = !!parent && options.resumeId.trim().toLowerCase() === parent.toLowerCase();
  const ready = !!(
    request &&
    !providerList.pending &&
    !providerList.failed &&
    !providerBlocker(selected) &&
    directory.data?.valid &&
    (!worktree || branchCheck.data?.valid) &&
    !argsError &&
    !modelIssue &&
    (!resuming || (request.providerResume?.providerSessionId && !sameAsParent)) &&
    (!request.dangerousMode || accepted)
  );

  function edit(change: Partial<LaunchOptions>) {
    setAccepted(false);
    setError(undefined);
    if (
      selected &&
      ("choice" in change || "args" in change || "dangerous" in change || "mode" in change)
    ) {
      setExplicitProvider(selected.id);
    }
    setOptions((current) => ({ ...current, ...change }));
  }

  function choose(id: ProviderId) {
    if (selected?.id !== id) {
      edit({ ...defaultOptions, worktree });
      setAdvanced(false);
    }
    setExplicitProvider(id);
  }

  function switchWorkspace(id: string) {
    setWorkspaceId(id);
    edit({ worktree: undefined });
  }

  function changeDirectory(path: string) {
    if (path === cwd) return;
    setWorkspaceId("");
    setTypedPath(path);
    edit({ worktree: undefined });
  }

  function toggleEnv(id: string) {
    const ids = options.envSetIds;
    edit({ envSetIds: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id] });
  }

  async function create() {
    if (!(ready && request) || submitting.current || error?.uncertain) return;
    submitting.current = true;
    setCreating(true);
    setError(undefined);
    try {
      const session = await launch(request);
      if (!mounted.current) return;
      onSessionCreated();
      navigate(sessionPath(session));
      toast.success("Session created");
    } catch (reason) {
      if (mounted.current) {
        setError({ message: creationFailure(reason), uncertain: launchOutcomeUnknown(reason) });
        setAccepted(false);
      }
    } finally {
      if (mounted.current) {
        submitting.current = false;
        setCreating(false);
      }
    }
  }

  const resumeCommands = selected?.launchHints?.resumeCommands;
  const resumeTemplate = options.mode === "fork" ? resumeCommands?.fork : resumeCommands?.resume;
  const selectedEnvs = envSets.filter(({ id }) => options.envSetIds.includes(id));

  return (
    <DialogContent className="max-h-[calc(100dvh-16px)] !w-[calc(100%-16px)] max-w-xl grid-cols-1 grid-rows-[minmax(0,1fr)_auto] !gap-0 overflow-hidden rounded-2xl bg-popover !p-0">
      <div className="min-h-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b px-4 py-3 text-left sm:px-6">
          <div className="min-w-0">
            <DialogTitle>Create New Session</DialogTitle>
            <DialogDescription>
              Run a provider in a project on the CodePiper machine.
            </DialogDescription>
          </div>
          <DialogClose
            aria-label="Close session form"
            disabled={creating}
            className="grid size-[44px] shrink-0 place-items-center rounded-lg hover:bg-accent"
          >
            <X size={18} aria-hidden />
          </DialogClose>
        </DialogHeader>

        <fieldset
          disabled={creating || error?.uncertain}
          className="min-w-0 space-y-5 px-4 py-4 sm:px-6"
        >
          <ProviderChoice
            options={providers}
            selected={selected}
            dangerous={!!request?.dangerousMode}
            pending={providerList.pending}
            failed={providerList.failed}
            choose={choose}
            retry={() => {
              setAccepted(false);
              providerList.retry();
            }}
          />
          {selected &&
            !providerList.pending &&
            !providerList.failed &&
            !providerBlocker(selected) && (
              <ModelPicker
                key={selected.id}
                provider={selected}
                choice={choice}
                catalog={picker}
                onChange={(value) => edit({ choice: value })}
                error={modelIssue}
              />
            )}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h3 className="text-sm font-semibold">Working directory</h3>
              <FolderPicker value={cwd} recent={recentPaths} onSelect={changeDirectory} />
            </div>
            {!!workspaces.length && (
              <select
                className={selectStyle}
                aria-label="Saved workspace"
                value={workspaceId}
                onChange={(event) => switchWorkspace(event.target.value)}
              >
                <option value="">Type a path</option>
                {workspaces.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} · {entry.path}
                  </option>
                ))}
              </select>
            )}
            {workspaceList.failed && (
              <div role="status" className={warningStyle}>
                Saved workspaces couldn’t load. You can still enter a path.{" "}
                <button type="button" className={linkStyle} onClick={workspaceList.retry}>
                  Retry workspaces
                </button>
              </div>
            )}
            {workspaceId ? (
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <code className="break-all text-sm">{cwd}</code>
                <button type="button" className={linkStyle} onClick={() => switchWorkspace("")}>
                  Use typed path
                </button>
              </div>
            ) : (
              <>
                <Input
                  aria-label="Working directory"
                  placeholder="/path/to/project"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={typedPath}
                  list={pathList}
                  onChange={(event) => changeDirectory(event.target.value)}
                  className={cn(inputStyle, "font-mono")}
                />
                <datalist id={pathList}>
                  {recentPaths.map((path) => (
                    <option key={path} value={path} />
                  ))}
                </datalist>
              </>
            )}
            {pathError ? (
              <p role="alert" className={alertStyle}>
                {pathError}
              </p>
            ) : (
              <CheckFeedback check={directory} kind="directory" />
            )}
          </section>
          {selected && !interactive && !providerList.pending && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Session mode</h3>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1">
                {(["new", "resume"] as const).map((mode) => {
                  const active = mode === "new" ? !resuming : resuming;
                  return (
                    <button
                      type="button"
                      key={mode}
                      aria-pressed={active}
                      className={cn(
                        "min-h-[44px] rounded-md px-1 text-sm font-medium",
                        active ? "bg-background shadow-sm" : "text-muted-foreground"
                      )}
                      onClick={() => {
                        if (active) return;
                        edit({ mode, worktree: undefined, resumeId: "" });
                        if (mode === "resume") setAdvanced(true);
                      }}
                    >
                      {mode === "new" ? "New Session" : "Resume by ID"}
                    </button>
                  );
                })}
              </div>
              {resuming && (
                <>
                  <label htmlFor={resumeInput} className="block space-y-1 text-sm">
                    <span>Provider session ID</span>
                    <Input
                      id={resumeInput}
                      placeholder={resumeCommands?.idPlaceholder || "ID from your provider"}
                      value={options.resumeId}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      className={cn(inputStyle, "font-mono")}
                      onChange={(event) => edit({ resumeId: event.target.value })}
                    />
                  </label>
                  {parent ? (
                    <p
                      role={sameAsParent ? "alert" : undefined}
                      className={sameAsParent ? alertStyle : "text-xs text-muted-foreground"}
                    >
                      {sameAsParent
                        ? "That ID belongs to the original conversation. Enter the fork’s own ID."
                        : "Enter the fork’s own conversation ID. Its parent will not be reopened."}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Use the original provider’s ID. A CodePiper session ID is different.
                    </p>
                  )}
                  {resumeFrom?.metadata?.worktree != null && (
                    <p className="text-xs text-muted-foreground">
                      Choose a verified directory for this new session. The previous worktree may
                      have moved.
                    </p>
                  )}
                  <select
                    className={selectStyle}
                    aria-label="Resume strategy"
                    value={options.mode}
                    onChange={(event) =>
                      edit({ mode: event.target.value === "fork" ? "fork" : "resume" })
                    }
                  >
                    <option value="resume">Resume the conversation</option>
                    {resumeCommands?.fork && <option value="fork">Fork a new conversation</option>}
                  </select>
                </>
              )}
            </section>
          )}

          {canUseWorktree && (
            <section className="rounded-xl border px-3 py-1">
              <label className={checkStyle}>
                <input
                  type="checkbox"
                  checked={!!worktree}
                  onChange={(event) =>
                    edit({
                      worktree: event.target.checked
                        ? { branch: "", createBranch: false, keep: false }
                        : undefined,
                    })
                  }
                />
                <GitBranch size={16} aria-hidden />
                Use Git worktree
              </label>
              {worktree && (
                <div className="mb-2 space-y-1.5 border-t pt-3">
                  <label htmlFor={branchInput} className="block space-y-1 text-sm">
                    <span>Branch</span>
                    <Input
                      id={branchInput}
                      placeholder="feature/my-branch"
                      value={worktree.branch}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      className={cn(inputStyle, "font-mono")}
                      onChange={(event) =>
                        edit({ worktree: { ...worktree, branch: event.target.value } })
                      }
                      list={branchList}
                    />
                  </label>
                  <datalist id={branchList}>
                    {directory.data?.gitInfo?.branches?.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  <label className={checkStyle}>
                    <input
                      type="checkbox"
                      checked={worktree.createBranch}
                      onChange={(event) =>
                        edit({ worktree: { ...worktree, createBranch: event.target.checked } })
                      }
                    />
                    Create a new branch
                  </label>
                  <label className={checkStyle}>
                    <input
                      type="checkbox"
                      checked={!!worktree.keep}
                      onChange={(event) =>
                        edit({ worktree: { ...worktree, keep: event.target.checked } })
                      }
                    />
                    Keep even a clean checkout after stopping
                  </label>
                  <CheckFeedback check={branchCheck} kind="branch" />
                </div>
              )}
            </section>
          )}

          {envList.failed && (
            <div role="status" className={warningStyle}>
              Couldn’t load environment sets.{" "}
              <button type="button" className={linkStyle} onClick={envList.retry}>
                Retry environment sets
              </button>
            </div>
          )}
          {!!envSets.length && (
            <details className="rounded-xl border px-3 py-1">
              <summary className="cursor-pointer py-3 text-sm font-medium">
                Environment sets · {selectedEnvs.length} selected
              </summary>
              {envSets.map((entry) => (
                <label
                  key={entry.id}
                  className={cn(checkStyle, "[overflow-wrap:anywhere] border-t")}
                >
                  <input
                    type="checkbox"
                    checked={options.envSetIds.includes(entry.id)}
                    onChange={() => toggleEnv(entry.id)}
                  />
                  <span>
                    {entry.name}{" "}
                    <span className="text-muted-foreground">· {entry.varCount} variables</span>
                    {entry.description && (
                      <span className="block text-xs text-muted-foreground">
                        {entry.description}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </details>
          )}

          {selected && !interactive && !providerList.pending && (
            <section className="rounded-xl border px-3 py-1">
              <button
                type="button"
                className={cn(checkStyle, "w-full text-left font-semibold")}
                aria-expanded={advanced}
                onClick={() => setAdvanced(!advanced)}
              >
                <ChevronDown size={16} aria-hidden className={cn(advanced && "rotate-180")} />
                Advanced Options
                {!advanced &&
                  (options.args.trim() || options.fallbacks?.trim() || request?.dangerousMode) && (
                    <span
                      className={cn(
                        "ml-auto text-right text-xs font-medium",
                        request?.dangerousMode && warningStyle
                      )}
                    >
                      {request?.dangerousMode ? "Dangerous Mode on" : "Options set"}
                    </span>
                  )}
              </button>
              {advanced && (
                <div className="mb-2 space-y-3 border-t pt-3">
                  <label htmlFor={argsInput} className="block space-y-1 text-sm">
                    <span>Provider arguments</span>
                    <Input
                      id={argsInput}
                      value={options.args}
                      placeholder="Optional command options"
                      onChange={(event) => edit({ args: event.target.value })}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      className={cn(inputStyle, "font-mono")}
                    />
                  </label>
                  {selected.launchHints?.model?.fallbacks && (
                    <label htmlFor={fallbackInput} className="block space-y-1 text-sm">
                      <span>Fallback models</span>
                      <Input
                        id={fallbackInput}
                        value={options.fallbacks ?? ""}
                        placeholder="sonnet, haiku"
                        onChange={(event) => edit({ fallbacks: event.target.value })}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        className={cn(inputStyle, "font-mono")}
                      />
                      <span className="block text-xs text-muted-foreground">
                        Up to three. Claude Code tries them in order when the model is overloaded.
                      </span>
                    </label>
                  )}
                  {resuming && resumeTemplate && (
                    <div className="space-y-1 text-xs text-muted-foreground">
                      <p>Provider resume preview</p>
                      <code className="break-all">
                        {resumeTemplate
                          .split("{id}")
                          .join(options.resumeId.trim() || "<provider-session-id>")}
                      </code>
                    </div>
                  )}
                  {selected.capabilities.supportsDangerousMode && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                      <label className={cn(checkStyle, warningStyle)}>
                        <input
                          type="checkbox"
                          checked={options.dangerous}
                          onChange={(event) => edit({ dangerous: event.target.checked })}
                        />
                        Dangerous Mode
                      </label>
                      <p className="text-sm text-muted-foreground">
                        Skips CodePiper policy checks and enables the provider’s dangerous mode
                        flags.
                      </p>
                      <code className="break-all text-xs">
                        {selected.launchHints?.dangerousModeFlags?.join(" ")}
                      </code>
                    </div>
                  )}
                </div>
              )}
              {argsError && (
                <p role="alert" className={alertStyle}>
                  {argsError}. Edit provider arguments to continue.
                </p>
              )}
            </section>
          )}
        </fieldset>

        <div className="space-y-2 bg-muted/25 text-sm [overflow-wrap:anywhere]">
          {selected && request && cwd && !providerList.pending && (
            <section aria-label="Launch summary" className="space-y-1 border-t px-4 py-3 sm:px-6">
              <p className="font-semibold">
                {selected.label} ·{" "}
                {resuming ? (options.mode === "fork" ? "Fork" : "Resume") : "New session"}
              </p>
              {modelLabel(request) && (
                <p className="break-all">Requested · {modelLabel(request)}</p>
              )}
              <bdi className="block whitespace-pre-wrap break-all font-mono text-xs">{cwd}</bdi>
              {worktree && (
                <p>
                  {createBranch ? "New branch" : "Existing branch"} ·{" "}
                  {branch || "Enter a branch name"}
                </p>
              )}
              {selectedEnvs.length > 0 && (
                <p>Environment · {selectedEnvs.map((item) => item.name).join(", ")}</p>
              )}
              {!!request.args?.length && (
                <p>
                  {request.args.length} provider{" "}
                  {request.args.length === 1 ? "argument" : "arguments"}
                </p>
              )}
              {request.dangerousMode && (
                <label className={cn(checkStyle, warningStyle)}>
                  <input
                    type="checkbox"
                    checked={accepted}
                    disabled={creating || error?.uncertain}
                    onChange={(event) => setAccepted(event.target.checked)}
                  />
                  I confirm this launch can bypass policy checks.
                </label>
              )}
            </section>
          )}
          {error && (
            <div ref={errorMessage} role="alert" className={cn(alertStyle, "px-4 pb-2 sm:px-6")}>
              {error.message}
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-[8px] border-t px-[14px] py-[12px] sm:px-6">
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={creating} className={footerAction}>
            Cancel
          </Button>
        </DialogClose>
        {error?.uncertain ? (
          <DialogClose asChild>
            <Button
              type="button"
              className={footerAction}
              onClick={() => {
                void refresh();
                navigate("/sessions");
              }}
            >
              Check Sessions
            </Button>
          </DialogClose>
        ) : (
          <Button
            type="button"
            onClick={create}
            disabled={creating || !ready}
            className={footerAction}
          >
            {creating ? "Creating…" : "Create Session"}
          </Button>
        )}
      </div>
    </DialogContent>
  );
}
