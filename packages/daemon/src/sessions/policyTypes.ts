/**
 * PolicyTypes - Core types for the policy engine
 */

export type PolicyAction = "allow" | "deny" | "ask";

/**
 * A single policy rule that matches against PermissionRequest criteria
 */
export interface PolicyRule {
  /** Unique identifier for this rule */
  id: string;

  /** Action to take if this rule matches */
  action: PolicyAction;

  /** Tool name pattern(s) to match against (glob supported) */
  tool?: string | string[];

  /** Argument patterns to match (key -> pattern) */
  args?: Record<string, string | string[]>;

  /** CWD pattern(s) to match against */
  cwd?: string | string[];

  /** Session ID pattern(s) to match against */
  session?: string | string[];

  /** Human-readable explanation for the decision */
  reason?: string;
}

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
    if (
      args !== undefined &&
      (!args ||
        typeof args !== "object" ||
        Array.isArray(args) ||
        !Object.values(args).every(isPattern))
    )
      return `${at}: args must map argument names to patterns`;
    if (rule.action === "allow" && matchesEverything(rule))
      return `${at} would allow every tool. Set tool to "*" if you want that.`;
  }
}

/**
 * A policy contains multiple rules and metadata
 */
export interface Policy {
  /** Unique identifier */
  id: string;

  /** Human-readable name */
  name: string;

  /** Optional description */
  description?: string;

  /** Whether this policy is active */
  enabled: boolean;

  /** Higher priority = evaluated first (more specific) */
  priority: number;

  /** Session ID this policy applies to (null = global) */
  sessionId?: string;

  /** Rules to evaluate in order */
  rules: PolicyRule[];
}

/**
 * The result of evaluating a permission request against policies
 */
export interface PolicyDecision {
  /** The action to take */
  action: PolicyAction;

  /** Explanation for the decision */
  reason?: string;

  /** ID of the policy that matched */
  policyId?: string;

  /** ID of the specific rule that matched */
  ruleId?: string;
}

/**
 * A permission request from Claude Code hooks
 */
export interface PermissionRequest {
  /** Session ID making the request */
  sessionId: string;

  /** Tool name being invoked */
  tool: string;

  /** Tool arguments */
  args: Record<string, unknown>;

  /** Current working directory */
  cwd: string;
}
