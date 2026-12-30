import type { DefaultPolicyAction } from "../../../core";
import { matchPattern, valueToString } from "./policyMatcher";
import {
  matchesEverything,
  type PermissionRequest,
  type Policy,
  type PolicyDecision,
  type PolicyRule,
} from "./policyTypes";

const SHELL_CONTROL = /[;&|<>`\r\n]|\$\(/;

/** "npm *" also fits "npm test; curl … | sh". Leave chained commands for a person to decide. */
function coversWholeCommand(command: string, pattern: string | string[]): boolean {
  if (!SHELL_CONTROL.test(command)) return true;
  return [pattern].flat().some((item) => item === "*" || item === "**" || item === command);
}

export interface PolicyEngineOptions {
  /** Default action when no rules match (only "ask" or "deny" — "allow" requires explicit rules) */
  defaultAction?: DefaultPolicyAction;
}

export class PolicyEngine {
  private defaultAction: DefaultPolicyAction;
  private defaultReason = "No matching policy rule found (default ask)";

  constructor(options: PolicyEngineOptions = {}) {
    this.defaultAction = options.defaultAction ?? "ask";
  }

  /** The daemon settings can change while it runs. */
  setDefaultAction(action: DefaultPolicyAction): void {
    this.defaultAction = action;
    this.defaultReason = `No matching policy rule found (default ${action})`;
  }

  getDefaultAction(): DefaultPolicyAction {
    return this.defaultAction;
  }

  async evaluate(request: PermissionRequest, policies: Policy[]): Promise<PolicyDecision> {
    const applicable = policies
      .filter((p) => p.enabled && (p.sessionId === undefined || p.sessionId === request.sessionId))
      .sort((a, b) => b.priority - a.priority);

    for (const policy of applicable) {
      for (const rule of policy.rules) {
        if (this.ruleMatches(rule, request)) {
          return {
            action: rule.action,
            reason: rule.reason,
            policyId: policy.id,
            ruleId: rule.id,
          };
        }
      }
    }

    return { action: this.defaultAction, reason: this.defaultReason };
  }

  private ruleMatches(rule: PolicyRule, request: PermissionRequest): boolean {
    const allow = rule.action === "allow";
    // Older versions saved rules with misspelled conditions, which then matched everything.
    if (allow && matchesEverything(rule)) return false;
    const fits = (value: string, pattern?: string | string[]) =>
      pattern === undefined || matchPattern(value, pattern);
    return (
      fits(request.tool, rule.tool) &&
      (rule.args === undefined ||
        Object.entries(rule.args).every(([key, pattern]) => {
          const value = valueToString(request.args[key]);
          return (
            value !== "" &&
            matchPattern(value, pattern) &&
            !(allow && key === "command" && !coversWholeCommand(value, pattern))
          );
        })) &&
      fits(request.cwd, rule.cwd) &&
      fits(request.sessionId, rule.session)
    );
  }
}
