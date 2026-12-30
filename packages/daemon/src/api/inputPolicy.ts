import * as crypto from "node:crypto";
import type { EventBus, SessionHandle } from "../../../core";
import type { Database } from "../db/db";
import { getProviderDefinition } from "../providers/registry";
import type { PolicyEngine } from "../sessions/policyEngine";
import type { PermissionRequest, PolicyAction } from "../sessions/policyTypes";
import { isDangerousModeMetadata, type SessionManager } from "../sessions/sessionManager";

interface InputPolicyContext {
  sessionManager: Pick<SessionManager, "getSession">;
  db: Pick<
    Database,
    "getSession" | "getEffectivePolicies" | "insertEvent" | "insertPolicyDecision"
  >;
  eventBus: Pick<EventBus, "emit">;
  policyEngine: Pick<PolicyEngine, "evaluate" | "getDefaultAction">;
}

export type InputPolicyRequest =
  | {
      kind: "text";
      input: string;
      newline: boolean;
    }
  | {
      kind: "keys";
      keys: string[];
    };

export class InputPolicyBlockedError extends Error {
  readonly code = "policy_blocked";
  readonly status: number;
  readonly policyAction: PolicyAction;
  readonly provider: SessionHandle["provider"];

  constructor(block: {
    status: number;
    error: string;
    policyAction: PolicyAction;
    provider: SessionHandle["provider"];
  }) {
    super(block.error);
    this.name = "InputPolicyBlockedError";
    this.status = block.status;
    this.policyAction = block.policyAction;
    this.provider = block.provider;
  }
}

function hashString(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function buildPolicyRequest(
  session: SessionHandle,
  sessionId: string,
  request: InputPolicyRequest
): PermissionRequest {
  if (request.kind === "text") {
    return {
      sessionId,
      tool: "terminal_input",
      args: {
        input: request.input,
        newline: request.newline,
        provider: session.provider,
      },
      cwd: session.cwd,
    };
  }

  return {
    sessionId,
    tool: "terminal_keys",
    args: {
      keys: request.keys,
      provider: session.provider,
    },
    cwd: session.cwd,
  };
}

/** Checks input against the policies and throws InputPolicyBlockedError when they refuse it. */
export async function enforceInputPolicyPreflight(
  ctx: InputPolicyContext,
  sessionId: string,
  request: InputPolicyRequest
): Promise<void> {
  const session = ctx.sessionManager.getSession(sessionId) ?? ctx.db.getSession(sessionId);
  if (!session) {
    return;
  }

  const providerDefinition = getProviderDefinition(session.provider);
  if (providerDefinition.capabilities.policyChannel !== "input-preflight") {
    return;
  }

  if (
    providerDefinition.capabilities.supportsDangerousMode &&
    isDangerousModeMetadata(session.metadata)
  ) {
    return;
  }

  const policyRequest = buildPolicyRequest(session, sessionId, request);
  const policies = ctx.db.getEffectivePolicies(sessionId);
  const policyDecision = await ctx.policyEngine.evaluate(policyRequest, policies);

  let effectiveAction: "allow" | "deny";
  let responseStatus = 403;
  let responseMessage = policyDecision.reason || "Input blocked by policy";

  if (policyDecision.action === "allow") {
    effectiveAction = "allow";
  } else if (
    policyDecision.action === "ask" &&
    !policyDecision.policyId &&
    ctx.policyEngine.getDefaultAction() === "ask"
  ) {
    effectiveAction = "allow";
    responseMessage = "No matching policy rule found (default ask fallback for no-hook provider)";
  } else {
    effectiveAction = "deny";
    if (policyDecision.action === "ask") {
      responseStatus = 409;
      responseMessage =
        policyDecision.reason ||
        "Policy returned ask, but this provider does not support interactive policy approvals";
    }
  }

  const sizes =
    request.kind === "text"
      ? {
          newline: request.newline,
          inputBytes: Buffer.byteLength(request.input, "utf8"),
          inputHash: hashString(request.input),
        }
      : {
          keysCount: request.keys.length,
          keysHash: hashString(JSON.stringify(request.keys)),
        };
  const payload = {
    provider: session.provider,
    tool: policyRequest.tool,
    policyAction: policyDecision.action,
    effectiveAction,
    policyId: policyDecision.policyId,
    ruleId: policyDecision.ruleId,
    reason: responseMessage,
    ...sizes,
  };

  const eventId = ctx.db.insertEvent({
    sessionId,
    source: "pty",
    type: "InputPolicyDecision",
    payload,
  });

  ctx.eventBus.emit("session:event", {
    id: eventId,
    sessionId,
    type: "InputPolicyDecision",
    source: "pty",
    timestamp: new Date(),
    payload,
  });

  ctx.db.insertPolicyDecision({
    sessionId,
    eventId,
    policyId: policyDecision.policyId,
    toolName: policyRequest.tool,
    args: { provider: session.provider, ...sizes },
    decision: policyDecision.action,
    reason: policyDecision.reason,
  });

  if (effectiveAction === "deny") {
    throw new InputPolicyBlockedError({
      status: responseStatus,
      error: responseMessage,
      policyAction: policyDecision.action,
      provider: session.provider,
    });
  }
}
