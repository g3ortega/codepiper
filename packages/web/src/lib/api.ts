import type { HistoryPage, HistoryQuery } from "@codepiper/core/src/history";
import type {
  BundledModel,
  LaunchModel,
  SessionModelDetails,
} from "@codepiper/core/src/launchModel";
import type {
  ParallelComparison,
  ParallelGroup,
  ParallelLaunch,
  ParallelPatch,
  ParallelRequest,
} from "@codepiper/core/src/parallel";
import { isRecordedParallelFailure, PARALLEL_LAUNCH_HEADER } from "@codepiper/core/src/parallel";
import type { RetainedWorktrees } from "@codepiper/core/src/retainedWorktrees";
import { isLaunchId, LAUNCH_HEADER, type SessionLaunch } from "@codepiper/core/src/sessionLaunch";
import type { SessionListQuery } from "@codepiper/core/src/sessionLibrary";
import type {
  CreateSessionRequest,
  DaemonSettings,
  DaemonTerminalFeaturesSettings,
  EnvSet,
  Event,
  EventsQuery,
  GitDiffStatEntry,
  GitLogEntry,
  GitStatusEntry,
  HealthStatus,
  NotificationListQuery,
  Policy,
  PolicyDecision,
  PolicySet,
  PolicySetSummary,
  ProviderInfo,
  PushDeliveryStatus,
  PushSubscriptionPayload,
  PushSubscriptionRecord,
  PushTestResult,
  SendKeysRequest,
  SendTextRequest,
  Session,
  SessionNotificationCounts,
  SessionNotificationPrefsRecord,
  SessionNotificationRecord,
  TerminalInfo,
  TerminalScreen,
  UpdateSessionNameRequest,
  ValidateGitRequest,
  ValidateGitResult,
  ValidateSessionRequest,
  ValidateSessionResult,
  Workflow,
  WorkflowExecution,
  WorkflowExecutionStep,
  WorkflowSource,
  WorkflowValidationError,
  Workspace,
} from "@/types/api";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public response?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Whether a failed request can have worked, such as a send whose text is in the terminal. */
export function mayHaveArrived(error: unknown) {
  if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) return true;
  return (error.response as { textDelivered?: boolean } | undefined)?.textDelivered === true;
}

export class LaunchOutcomeUnknown extends Error {
  constructor() {
    super("We couldn’t confirm the launch. Check your run history before starting another run.");
  }
}

export class ApiClient {
  private baseUrl: string;

  constructor(baseUrl = "/api") {
    this.baseUrl = baseUrl;
  }

  private async request<T>(
    path: string,
    init?: RequestInit,
    read: (response: Response) => Promise<T> = (response) => response.json()
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;

    try {
      const response = await fetch(url, {
        ...init,
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...init?.headers,
        },
      });

      if (!response.ok) {
        let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
        let errorData: unknown;

        try {
          errorData = await response.json();
          if (errorData && typeof errorData === "object" && "error" in errorData) {
            errorMessage = String(errorData.error);
          }
        } catch {
          // Ignore JSON parse errors
        }

        throw new ApiError(errorMessage, response.status, errorData);
      }

      return await read(response);
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError(error instanceof Error ? error.message : "Network error", 0);
    }
  }

  // Health
  async getHealth(): Promise<HealthStatus> {
    return this.request("/health");
  }

  async getVersion(): Promise<{ version: string }> {
    return this.request("/version");
  }

  async getProviders(signal?: AbortSignal): Promise<{ providers: ProviderInfo[] }> {
    return this.request("/providers", { signal });
  }

  bundledModels(signal: AbortSignal): Promise<{ models: BundledModel[] }> {
    return this.request("/providers/codex/models", { signal });
  }

  sessionModel(id: string, signal: AbortSignal): Promise<SessionModelDetails> {
    return this.request(`/sessions/${encodeURIComponent(id)}/model`, { signal });
  }

  parallelGroups(signal: AbortSignal): Promise<{ groups: ParallelGroup[] }> {
    return this.request("/parallel", { signal });
  }

  async launchParallel(
    body: ParallelRequest,
    signal?: AbortSignal,
    launchId?: string
  ): Promise<ParallelLaunch> {
    try {
      const result = await this.request<ParallelLaunch>("/parallel", {
        method: "POST",
        headers: launchId ? { [PARALLEL_LAUNCH_HEADER]: launchId } : undefined,
        signal,
        body: JSON.stringify(body),
      });
      if (
        !(
          /^[a-f0-9-]{36}$/.test(result?.group?.id ?? "") &&
          Array.isArray(result.group.members) &&
          Array.isArray(result.failures)
        ) ||
        result.group.members.length + result.failures.length !== body.providers.length
      )
        throw new LaunchOutcomeUnknown();
      return result;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.status === 500 && isRecordedParallelFailure(err.response)) return err.response;
      if (
        err.status === 409 &&
        launchId &&
        typeof (err.response as { runId?: unknown })?.runId === "string"
      )
        throw new LaunchOutcomeUnknown();
      if (!err.status || err.status === 408 || err.status >= 500) throw new LaunchOutcomeUnknown();
      throw err;
    }
  }

  compareParallel(id: string, signal: AbortSignal): Promise<ParallelComparison> {
    return this.request(`/parallel/${encodeURIComponent(id)}`, { signal });
  }

  parallelPatch(
    id: string,
    params: { left: string; right: string; path: string },
    signal: AbortSignal
  ): Promise<ParallelPatch> {
    return this.request(`/parallel/${encodeURIComponent(id)}/diff?${new URLSearchParams(params)}`, {
      signal,
    });
  }

  async parallelReport(id: string): Promise<Blob> {
    const result = await fetch(`${this.baseUrl}/parallel/${encodeURIComponent(id)}/report.zip`, {
      cache: "no-store",
    });
    if (!(result.ok && result.headers.get("content-type")?.startsWith("application/zip")))
      throw new Error("Report unavailable. Refresh this run and try again.");
    return result.blob();
  }

  // Sessions
  async getSessions(
    query: SessionListQuery = {}
  ): Promise<{ sessions: Session[]; tmuxUnavailable?: true }> {
    const params = new URLSearchParams();
    for (const key of ["q", "tag", "provider", "status", "project"] as const) {
      const value = query[key];
      if (value) params.set(key, value);
    }
    if (query.kept) params.set("kept", "1");
    return this.request(params.size ? `/sessions?${params}` : "/sessions");
  }

  async setSessionKept(id: string, kept: boolean) {
    const saved = await this.request<{ kept: boolean }>(
      `/sessions/${encodeURIComponent(id)}/keep`,
      {
        method: "PUT",
        body: JSON.stringify({ kept }),
      }
    );
    if (saved?.kept !== kept)
      throw new Error("The daemon did not confirm the history setting. Refresh and try again.");
  }

  async deleteSession(id: string) {
    const saved = await this.request<{ deleted: true }>(`/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (saved?.deleted !== true)
      throw new Error("The daemon did not confirm the deletion. Refresh and check the session.");
  }

  async updateSessionTags(id: string, tags: string[]): Promise<{ tags: string[] }> {
    return this.request(`/sessions/${encodeURIComponent(id)}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags }),
    });
  }

  async getSession(
    id: string,
    signal?: AbortSignal
  ): Promise<{ session: Session; tmuxUnavailable?: true }> {
    return this.request(`/sessions/${id}`, { signal });
  }

  async updateSessionName(
    id: string,
    req: UpdateSessionNameRequest
  ): Promise<{ session: Session }> {
    return this.request(`/sessions/${id}/name`, {
      method: "PUT",
      body: JSON.stringify(req),
    });
  }

  async createSession(
    req: CreateSessionRequest,
    signal?: AbortSignal,
    launchId?: string
  ): Promise<{ session: Session }> {
    return this.request("/sessions", {
      method: "POST",
      headers: launchId ? { [LAUNCH_HEADER]: launchId } : undefined,
      signal,
      body: JSON.stringify(req),
    });
  }

  async lookupSessionLaunch(launchId: string, signal: AbortSignal): Promise<SessionLaunch | null> {
    if (!isLaunchId(launchId)) throw new Error("Invalid launch reference");
    try {
      const { launch } = await this.request<{ launch: SessionLaunch }>(
        `/session-launches/${launchId}`,
        { signal }
      );
      if (launch?.launchId === launchId) {
        if (launch.state === "registered" && isLaunchId(launch.sessionId)) return launch;
        if (["failed", "interrupted", "starting"].includes(launch.state)) return launch;
      }
      throw new Error("Unrecognized launch result");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  inspectRetainedWorktrees(cwd: string, signal: AbortSignal): Promise<RetainedWorktrees> {
    return this.request("/git/retained-worktrees", {
      method: "POST",
      signal,
      body: JSON.stringify({ cwd }),
    });
  }

  async stopSession(id: string): Promise<{ success: boolean }> {
    return this.request(`/sessions/${id}/stop`, { method: "POST" });
  }

  async killSession(id: string): Promise<{ success: boolean }> {
    return this.request(`/sessions/${id}/kill`, { method: "POST" });
  }

  async resumeSession(
    id: string,
    options: LaunchModel & { restart?: boolean } = {}
  ): Promise<{ session: Session }> {
    return this.request(`/sessions/${id}/resume`, {
      method: "POST",
      body: JSON.stringify(options),
    });
  }

  async recoverSession(id: string): Promise<{ session: Session }> {
    return this.request(`/sessions/${id}/recover`, { method: "POST" });
  }

  async sendText(id: string, req: SendTextRequest): Promise<void> {
    await this.request(`/sessions/${id}/send`, {
      method: "POST",
      body: JSON.stringify(req),
    });
  }

  uploadImage(sessionId: string, file: File): Promise<{ path: string; filename: string }> {
    const formData = new FormData();
    formData.append("image", file);

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${this.baseUrl}/sessions/${sessionId}/upload-image`, true);
      xhr.responseType = "json";
      // Keys for this terminal wait for the upload, so it must end.
      xhr.timeout = 120_000;

      xhr.onload = () => {
        const { response, status, statusText } = xhr;
        if (status < 200 || status >= 300) {
          reject(new ApiError(String(response?.error ?? `HTTP ${status}: ${statusText}`), status));
        } else if (response?.path) {
          resolve(response);
        } else {
          reject(new ApiError("No file path was returned.", status));
        }
      };

      xhr.onerror = () => reject(new ApiError("Network error during upload", 0));
      xhr.ontimeout = () => reject(new ApiError("The upload took too long", 0));

      xhr.send(formData);
    });
  }

  async transcribeAudio(
    sessionId: string,
    audioBlob: Blob,
    filename = "voice.webm",
    signal?: AbortSignal
  ): Promise<{ transcript: string; backend: string; durationMs: number }> {
    const url = `${this.baseUrl}/sessions/${sessionId}/terminal/transcribe`;
    const formData = new FormData();
    formData.append("audio", new File([audioBlob], filename, { type: audioBlob.type }));

    const response = await fetch(url, {
      method: "POST",
      body: formData,
      signal,
    });

    if (!response.ok) {
      let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
      try {
        const errorData = await response.json();
        if (errorData?.error) {
          errorMessage = String(errorData.error);
        }
      } catch {
        // Ignore JSON parse errors
      }
      throw new ApiError(errorMessage, response.status);
    }

    return await response.json();
  }

  async sendKeys(id: string, req: SendKeysRequest): Promise<void> {
    await this.request(`/sessions/${id}/keys`, {
      method: "POST",
      body: JSON.stringify(req),
    });
  }

  async resizeSession(id: string, cols: number, rows: number): Promise<{ success: boolean }> {
    return this.request(`/sessions/${id}/resize`, {
      method: "POST",
      body: JSON.stringify({ cols, rows }),
    });
  }

  async getSessionOutput(id: string): Promise<{ output: string }> {
    return this.request(`/sessions/${id}/output`);
  }

  async getHistory(id: string, query: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> {
    const page = await this.request<HistoryPage>(`/sessions/${id}/history`, {
      method: "POST",
      body: JSON.stringify(query),
      signal,
    });
    if (
      !(Array.isArray(page?.entries) && Number.isSafeInteger(page.scanned)) ||
      page.scanned < 0 ||
      !Number.isSafeInteger(page.head) ||
      page.head < 0 ||
      ![page.older, page.newer].every(
        (cursor) => cursor === null || (Number.isSafeInteger(cursor) && cursor > 0)
      )
    )
      throw new Error("The daemon returned an incomplete history page.");
    return page;
  }

  exportUrl(id: string, format: "md" | "json") {
    return `${this.baseUrl}/sessions/${encodeURIComponent(id)}/export?format=${format}`;
  }

  async getEvents(
    id: string,
    query?: EventsQuery,
    signal?: AbortSignal
  ): Promise<{ events: Event[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (query?.since !== undefined) params.append("since", String(query.since));
    if (query?.before) params.append("before", String(query.before));
    if (query?.limit) params.append("limit", String(query.limit));
    if (query?.source) params.append("source", query.source);
    if (query?.type) params.append("type", query.type);
    if (query?.order) params.append("order", query.order);

    const queryString = params.toString();
    const url = `/sessions/${id}/events${queryString ? `?${queryString}` : ""}`;

    return this.request(url, { signal });
  }

  // Policies
  async getPolicies(): Promise<{ policies: Policy[] }> {
    return this.request("/policies");
  }

  async getPolicy(id: string): Promise<{ policy: Policy }> {
    return this.request(`/policies/${id}`);
  }

  async createPolicy(
    policy: Omit<Partial<Policy>, "sessionId"> & { sessionId: string | null }
  ): Promise<{ policy: Policy }> {
    return this.request("/policies", {
      method: "POST",
      body: JSON.stringify(policy),
    });
  }

  async updatePolicy(id: string, policy: Partial<Policy>): Promise<{ policy: Policy }> {
    return this.request(`/policies/${id}`, {
      method: "PUT",
      body: JSON.stringify(policy),
    });
  }

  async deletePolicy(id: string): Promise<{ success: boolean }> {
    return this.request(`/policies/${id}`, { method: "DELETE" });
  }

  // Policy Sets
  async getPolicySets(): Promise<{ policySets: PolicySetSummary[] }> {
    return this.request("/policy-sets");
  }

  async getPolicySet(id: string): Promise<{ policySet: PolicySet }> {
    return this.request(`/policy-sets/${id}`);
  }

  async createPolicySet(set: {
    id: string;
    name: string;
    description?: string;
    isDefault?: boolean;
    policyIds?: string[];
  }): Promise<{ policySet: PolicySet }> {
    return this.request("/policy-sets", {
      method: "POST",
      body: JSON.stringify(set),
    });
  }

  async updatePolicySet(
    id: string,
    updates: { name?: string; description?: string; isDefault?: boolean }
  ): Promise<{ policySet: PolicySet }> {
    return this.request(`/policy-sets/${id}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    });
  }

  async deletePolicySet(id: string): Promise<{ success: boolean }> {
    return this.request(`/policy-sets/${id}`, { method: "DELETE" });
  }

  async addPolicyToSet(setId: string, policyId: string): Promise<{ success: boolean }> {
    return this.request(`/policy-sets/${setId}/policies`, {
      method: "POST",
      body: JSON.stringify({ policyId }),
    });
  }

  async removePolicyFromSet(setId: string, policyId: string): Promise<{ success: boolean }> {
    return this.request(`/policy-sets/${setId}/policies/${policyId}`, { method: "DELETE" });
  }

  // Session Policy Sets
  async getSessionPolicySets(sessionId: string): Promise<{ policySets: PolicySetSummary[] }> {
    return this.request(`/sessions/${sessionId}/policy-sets`);
  }

  async applyPolicySetToSession(
    sessionId: string,
    policySetId: string
  ): Promise<{ success: boolean }> {
    return this.request(`/sessions/${sessionId}/policy-sets`, {
      method: "POST",
      body: JSON.stringify({ policySetId }),
    });
  }

  async removePolicySetFromSession(
    sessionId: string,
    setId: string
  ): Promise<{ success: boolean }> {
    return this.request(`/sessions/${sessionId}/policy-sets/${setId}`, { method: "DELETE" });
  }

  async getEffectivePolicies(sessionId: string): Promise<{ policies: Policy[] }> {
    return this.request(`/sessions/${sessionId}/effective-policies`);
  }

  // Policy Decisions (Audit Log)
  async getPolicyDecisions(params?: {
    sessionId?: string;
    decision?: "allow" | "deny" | "ask";
    limit?: number;
  }): Promise<{ decisions: PolicyDecision[] }> {
    const searchParams = new URLSearchParams();
    if (params?.sessionId) searchParams.append("sessionId", params.sessionId);
    if (params?.decision) searchParams.append("decision", params.decision);
    if (params?.limit) searchParams.append("limit", String(params.limit));
    const qs = searchParams.toString();
    return this.request(`/policy-decisions${qs ? `?${qs}` : ""}`);
  }

  // Workflows
  async getWorkflows(): Promise<{ workflows: Workflow[] }> {
    return this.request("/workflows");
  }

  async createWorkflow(id: string, source: WorkflowSource): Promise<{ workflow: Workflow }> {
    return this.request("/workflows", {
      method: "POST",
      body: JSON.stringify({ id, source }),
    });
  }

  /** `revision` is the one that the person edited. The daemon refuses to replace another one. */
  async updateWorkflow(
    id: string,
    revision: number,
    source: WorkflowSource
  ): Promise<{ workflow: Workflow }> {
    return this.request(`/workflows/${id}`, {
      method: "PUT",
      body: JSON.stringify({ revision, source }),
    });
  }

  async validateWorkflow(
    source: WorkflowSource
  ): Promise<{ validationErrors: WorkflowValidationError[] }> {
    return this.request("/workflows/validate", {
      method: "POST",
      body: JSON.stringify({ source }),
    });
  }

  async executeWorkflow(
    id: string,
    variables?: Record<string, unknown>
  ): Promise<{ executionId: string; status: string }> {
    return this.request(`/workflows/${id}/execute`, {
      method: "POST",
      body: JSON.stringify({ variables }),
    });
  }

  async getWorkflowExecutions(id: string): Promise<{ executions: WorkflowExecution[] }> {
    return this.request(`/workflows/${id}/executions`);
  }

  async getWorkflowExecution(
    workflowId: string,
    execId: string
  ): Promise<{ execution: WorkflowExecution; steps: WorkflowExecutionStep[] }> {
    return this.request(`/workflows/${workflowId}/executions/${execId}`);
  }

  async cancelExecution(workflowId: string, execId: string): Promise<{ success: boolean }> {
    return this.request(`/workflows/${workflowId}/executions/${execId}/cancel`, {
      method: "POST",
    });
  }

  // Workspaces
  sessionPaths(
    id: string,
    params: { directory: string; query: string; offset: number },
    signal: AbortSignal
  ): Promise<{ paths: string[]; nextOffset: number | null; git: boolean }> {
    return this.request(`/sessions/${encodeURIComponent(id)}/paths`, {
      method: "POST",
      body: JSON.stringify(params),
      signal,
    });
  }

  async browseFolders(
    params: { path: string; query: string; hidden: boolean; offset: number },
    signal: AbortSignal
  ): Promise<{
    directory: string;
    folders: { name: string; linked: boolean }[];
    nextOffset: number | null;
  }> {
    return this.request("/workspaces/browse", {
      method: "POST",
      body: JSON.stringify(params),
      signal,
    });
  }

  async getWorkspaces(signal?: AbortSignal): Promise<{ workspaces: Workspace[] }> {
    return this.request("/workspaces", { signal });
  }

  async createWorkspace(
    params: { name: string; path: string },
    signal?: AbortSignal
  ): Promise<{ workspace: Workspace }> {
    return this.request("/workspaces", {
      method: "POST",
      body: JSON.stringify(params),
      signal,
    });
  }

  async updateWorkspace(
    id: string,
    params: { name?: string; path?: string }
  ): Promise<{ workspace: Workspace }> {
    return this.request(`/workspaces/${id}`, {
      method: "PUT",
      body: JSON.stringify(params),
    });
  }

  async deleteWorkspace(id: string): Promise<{ success: boolean }> {
    return this.request(`/workspaces/${id}`, { method: "DELETE" });
  }

  // Env Sets
  async getEnvSets(signal?: AbortSignal): Promise<{ envSets: EnvSet[] }> {
    return this.request("/env-sets", { signal });
  }

  async createEnvSet(params: {
    name: string;
    description?: string;
    vars: Record<string, string>;
  }): Promise<{ envSet: EnvSet }> {
    return this.request("/env-sets", {
      method: "POST",
      body: JSON.stringify(params),
    });
  }

  async updateEnvSet(
    id: string,
    params: {
      name?: string;
      description?: string;
      set?: Record<string, string>;
      unset?: string[];
    }
  ): Promise<{ envSet: EnvSet }> {
    return this.request(`/env-sets/${id}`, {
      method: "PUT",
      body: JSON.stringify(params),
    });
  }

  async deleteEnvSet(id: string): Promise<{ success: boolean }> {
    return this.request(`/env-sets/${id}`, { method: "DELETE" });
  }

  // Daemon Settings
  async getDaemonSettings(): Promise<{ settings: DaemonSettings }> {
    return this.request("/settings/daemon");
  }

  async updateDaemonSettings(params: {
    preserveSessions?: boolean;
    defaultPolicyAction?: "ask" | "deny";
    forwardSshAuthSock?: boolean;
    codexHostAccessProfileEnabled?: boolean;
    terminalFeatures?: Partial<DaemonTerminalFeaturesSettings>;
    notificationsEnabled?: boolean;
    systemNotificationsEnabled?: boolean;
    notificationSoundsEnabled?: boolean;
    notificationEventDefaults?: Record<string, boolean>;
    notificationSoundMap?: Record<string, string>;
  }): Promise<{ settings: DaemonSettings }> {
    return this.request("/settings/daemon", {
      method: "PUT",
      body: JSON.stringify(params),
    });
  }

  async restartDaemon(): Promise<{
    restarting: boolean;
    preserveSessions: boolean;
    message: string;
  }> {
    return this.request("/settings/daemon/restart", {
      method: "POST",
    });
  }

  // Notifications
  async getNotifications(
    query?: NotificationListQuery,
    signal?: AbortSignal
  ): Promise<{ notifications: SessionNotificationRecord[] }> {
    const params = new URLSearchParams();
    if (query?.sessionId) params.append("sessionId", query.sessionId);
    if (query?.eventType) params.append("eventType", query.eventType);
    if (typeof query?.unreadOnly === "boolean") {
      params.append("unreadOnly", query.unreadOnly ? "true" : "false");
    }
    if (typeof query?.before === "number") params.append("before", String(query.before));
    if (typeof query?.limit === "number") params.append("limit", String(query.limit));
    const qs = params.toString();
    return this.request(`/notifications${qs ? `?${qs}` : ""}`, { signal });
  }

  async getNotificationCounts(): Promise<{ counts: SessionNotificationCounts }> {
    return this.request("/notifications/counts");
  }

  async markNotificationRead(
    notificationId: number,
    readSource?: string
  ): Promise<{ success: true; changed: boolean }> {
    return this.request(`/notifications/${notificationId}/read`, {
      method: "POST",
      body: JSON.stringify(readSource ? { readSource } : {}),
    });
  }

  async markNotificationsRead(params?: {
    sessionId?: string;
    readSource?: string;
  }): Promise<{ success: true; updated: number }> {
    return this.request("/notifications/read", {
      method: "POST",
      body: JSON.stringify(params ?? {}),
    });
  }

  async getSessionNotificationPrefs(
    sessionId: string
  ): Promise<{ prefs: SessionNotificationPrefsRecord }> {
    return this.request(`/sessions/${sessionId}/notifications/prefs`);
  }

  async updateSessionNotificationPrefs(
    sessionId: string,
    enabled: boolean | null
  ): Promise<{ prefs: SessionNotificationPrefsRecord }> {
    return this.request(`/sessions/${sessionId}/notifications/prefs`, {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    });
  }

  async listPushSubscriptions(): Promise<{ subscriptions: PushSubscriptionRecord[] }> {
    return this.request("/notifications/push/subscriptions");
  }

  async getPushDeliveryStatus(): Promise<{ status: PushDeliveryStatus }> {
    return this.request("/notifications/push/status");
  }

  async sendTestPushNotification(params?: {
    title?: string;
    body?: string;
    sessionId?: string;
  }): Promise<{ result: PushTestResult }> {
    return this.request("/notifications/push/test", {
      method: "POST",
      body: JSON.stringify(params ?? {}),
    });
  }

  async upsertPushSubscription(
    subscription: PushSubscriptionPayload
  ): Promise<{ subscription: PushSubscriptionRecord }> {
    return this.request("/notifications/push/subscriptions", {
      method: "PUT",
      body: JSON.stringify(subscription),
    });
  }

  async deletePushSubscription(endpoint: string): Promise<{ success: true; deleted: boolean }> {
    return this.request("/notifications/push/subscriptions", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    });
  }

  // Validation
  async validateSession(
    req: ValidateSessionRequest,
    signal?: AbortSignal
  ): Promise<ValidateSessionResult> {
    return this.request("/sessions/validate", {
      method: "POST",
      signal,
      body: JSON.stringify(req),
    });
  }

  async validateGit(req: ValidateGitRequest, signal?: AbortSignal): Promise<ValidateGitResult> {
    return this.request("/sessions/validate-git", {
      method: "POST",
      signal,
      body: JSON.stringify(req),
    });
  }

  // Git
  async getGitStatus(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<{ status: GitStatusEntry[]; branch: string; head?: string }> {
    return this.request(`/sessions/${sessionId}/git/status`, { signal });
  }

  /** The status, with the hash of the file on disk for these paths. */
  async getGitVersions(
    sessionId: string,
    paths: string[]
  ): Promise<{ status: GitStatusEntry[]; branch: string; head?: string }> {
    return this.request(`/sessions/${sessionId}/git/versions`, {
      method: "POST",
      body: JSON.stringify({ paths }),
    });
  }

  async getGitLog(sessionId: string, limit = 50): Promise<{ log: GitLogEntry[] }> {
    return this.request(`/sessions/${sessionId}/git/log?limit=${limit}`);
  }

  async getGitFile(
    sessionId: string,
    ref: string,
    filePath: string
  ): Promise<{ content: string; hash: string; link?: boolean }> {
    const params = new URLSearchParams({ ref, path: filePath });
    return this.request(`/sessions/${sessionId}/git/file?${params}`);
  }

  async getGitFileRaw(sessionId: string, ref: string, filePath: string): Promise<Blob> {
    const params = new URLSearchParams({ ref, path: filePath });
    return this.request(`/sessions/${sessionId}/git/file-raw?${params}`, undefined, (response) =>
      response.blob()
    );
  }

  async getGitDiff(sessionId: string, params: Record<string, string>): Promise<{ diff: string }> {
    return this.request(`/sessions/${sessionId}/git/diff?${new URLSearchParams(params)}`);
  }

  async getGitBranches(sessionId: string): Promise<{ branches: string[]; currentBranch: string }> {
    return this.request(`/sessions/${sessionId}/git/branches`);
  }

  async getGitDiffStat(
    sessionId: string,
    ref: string,
    base?: string
  ): Promise<{ files: GitDiffStatEntry[]; originalRef?: string | null; modifiedRef?: string }> {
    const params = new URLSearchParams({ ref });
    if (base) params.append("base", base);
    return this.request(`/sessions/${sessionId}/git/diff-stat?${params}`);
  }

  /** `expected` has the hash of each file that was read. If one changed, nothing is staged. */
  async stageFiles(
    sessionId: string,
    paths: string[],
    expected: Record<string, string | null>
  ): Promise<{ success: boolean }> {
    return this.request(`/sessions/${sessionId}/git/stage`, {
      method: "POST",
      body: JSON.stringify({ paths, expected }),
    });
  }

  async unstageFiles(sessionId: string, paths: string[]): Promise<{ success: boolean }> {
    return this.request(`/sessions/${sessionId}/git/unstage`, {
      method: "POST",
      body: JSON.stringify({ paths }),
    });
  }

  // Terminal modes (scroll, search)
  async getTerminalInfo(sessionId: string): Promise<TerminalInfo> {
    return this.request(`/sessions/${sessionId}/terminal/info`);
  }

  async setTerminalMode(
    sessionId: string,
    mode: "interactive" | "scroll"
  ): Promise<Partial<TerminalScreen>> {
    return this.request(`/sessions/${sessionId}/terminal/mode`, {
      method: "POST",
      body: JSON.stringify({ mode }),
    });
  }

  async scrollTerminal(
    sessionId: string,
    params: {
      direction?: "up" | "down";
      lines?: number;
      page?: boolean;
      edge?: "top" | "bottom";
    }
  ): Promise<Partial<TerminalScreen>> {
    return this.request(`/sessions/${sessionId}/terminal/scroll`, {
      method: "POST",
      body: JSON.stringify(params),
    });
  }

  async searchTerminal(
    sessionId: string,
    params: { query?: string; action?: "next" | "previous" | "cancel" }
  ): Promise<Partial<TerminalScreen>> {
    return this.request(`/sessions/${sessionId}/terminal/search`, {
      method: "POST",
      body: JSON.stringify(params),
    });
  }
}

export const api = new ApiClient();
