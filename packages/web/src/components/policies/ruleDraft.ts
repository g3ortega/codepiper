import type { PolicyRule } from "@/types/api";

type Patterns = PolicyRule["tool"];

export function patternList(value: Patterns): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

// Commas can be part of a glob. Line breaks delimit individual patterns.
export function editPatterns(previous: Patterns, text: string): string | string[] {
  return Array.isArray(previous) || text.includes("\n") ? text.split("\n") : text;
}

export function toggleTool(previous: Patterns, name: string): string | string[] {
  const current = previous === "" ? [] : patternList(previous);
  const next = current.includes(name)
    ? current.filter((tool) => tool !== name)
    : [...current, name];
  if (!next.length) return "";
  return next.length === 1 && !Array.isArray(previous) ? next[0] : next;
}

export function moveRule(rules: PolicyRule[], from: number, to: number): PolicyRule[] {
  if (!(rules[from] && rules[to]) || from === to) return rules;
  const next = rules.slice();
  next.splice(from, 1);
  next.splice(to, 0, rules[from]);
  return next;
}

export function conditions(rule: PolicyRule): [string, string[]][] {
  const filters: [string, string[]][] = [];
  if (rule.cwd !== undefined) filters.push(["Working directory", patternList(rule.cwd)]);
  if (rule.session !== undefined) filters.push(["Session ID", patternList(rule.session)]);
  for (const [key, value] of Object.entries(rule.args ?? {})) {
    filters.push([`Argument “${key}”`, patternList(value)]);
  }
  return filters;
}

/** An old database can hold other actions, so add a fallback where you use it. */
export const decisionVariant = { allow: "success", deny: "destructive", ask: "warning" } as const;

const actions = { allow: "Allow", ask: "Require approval for", deny: "Deny" };

export function rulePreview(rule: PolicyRule): string {
  const tools = patternList(rule.tool).filter(Boolean);
  const included = tools.filter((tool) => !tool.startsWith("!"));
  const excluded = tools.filter((tool) => tool.length > 1 && tool.startsWith("!"));
  if (rule.tool !== undefined && !included.length) {
    return tools.length
      ? "Add a tool name or pattern. Exclusions alone match no tools."
      : "No named tools match yet. Choose a tool or enter a pattern.";
  }

  const quote = (pattern: string) => `“${pattern}”`;
  const subject =
    rule.tool === undefined || included.includes("*")
      ? "any tool"
      : `tools matching ${included.map(quote).join(" or ")}`;
  const except = excluded.length
    ? `, excluding ${excluded.map((tool) => quote(tool.slice(1))).join(" or ")}`
    : "";
  const when = conditions(rule).length ? " when all other conditions match" : "";
  return `${actions[rule.action]} ${subject}${except}${when}.`;
}
