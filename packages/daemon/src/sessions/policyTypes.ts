import { isRecord, type PolicyAction, type PolicyRule } from "../../../core";

export type { PolicyAction, PolicyRule };

const patternFields = ["tool", "cwd", "session"] as const;
const ruleFields = new Set<string>(["id", "action", "args", "reason", ...patternFields]);

/** A rule without conditions matches every request. */
export const matchesEverything = (rule: PolicyRule) =>
  rule.tool === undefined &&
  rule.cwd === undefined &&
  rule.session === undefined &&
  Object.keys(rule.args ?? {}).length === 0;

const isPattern = (value: unknown) =>
  typeof value === "string" ||
  (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string"));

/** A misspelled condition is ignored by the engine, so an unchecked rule can approve too much. */
export function policyRulesError(rules: unknown): string | undefined {
  if (!Array.isArray(rules)) return "Field 'rules' must be an array";
  for (const [index, rule] of rules.entries()) {
    const at = `Rule ${index + 1}`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return `${at} must be an object`;
    const unknown = Object.keys(rule).filter((key) => !ruleFields.has(key));
    if (unknown.length)
      return `${at} has unknown fields: ${unknown.join(", ")}. Use ${[...ruleFields].join(", ")}.`;
    if (!["allow", "deny", "ask"].includes(rule.action))
      return `${at}: action must be allow, deny or ask`;
    for (const field of patternFields)
      if (rule[field] !== undefined && !isPattern(rule[field]))
        return `${at}: ${field} must be a pattern or a list of patterns`;
    const { args } = rule;
    if (args !== undefined && !(isRecord(args) && Object.values(args).every(isPattern)))
      return `${at}: args must map argument names to patterns`;
    if (rule.action === "allow" && matchesEverything(rule))
      return `${at} would allow every tool. Set tool to "*" if you want that.`;
  }
}

export interface Policy {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  /** Higher priority = evaluated first (more specific) */
  priority: number;
  /** Session ID this policy applies to (absent = all sessions) */
  sessionId?: string;
  /** Rules to evaluate in order */
  rules: PolicyRule[];
}

export interface PolicyDecision {
  action: PolicyAction;
  reason?: string;
  policyId?: string;
  ruleId?: string;
}

/** A permission request from Claude Code hooks */
export interface PermissionRequest {
  sessionId: string;
  tool: string;
  args: Record<string, unknown>;
  cwd: string;
}
