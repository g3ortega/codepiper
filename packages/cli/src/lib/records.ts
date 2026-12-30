import { daemonFetch, daemonJson, jsonRequest } from "./api";
import { getPositional, getSocket } from "./args";
import { success } from "./format";

export interface Named {
  id: string;
  name?: string | undefined;
}

const lists = {
  policy: ["/policies", "policies"],
  "policy set": ["/policy-sets", "policySets"],
  workspace: ["/workspaces", "workspaces"],
  "env set": ["/env-sets", "envSets"],
  workflow: ["/workflows", "workflows"],
} as const;

/** Find one row by its ID, at least four characters from the start of it, or its name. */
export function matchRecord(kind: string, ref: string, rows: readonly Named[]): string {
  const wanted = ref.trim().toLowerCase();
  const exact = rows.find((row) => row.id.toLowerCase() === wanted);
  const matches = exact
    ? [exact]
    : rows.filter(
        ({ id, name }) =>
          name?.trim().toLowerCase() === wanted ||
          (wanted.length >= 4 && id.toLowerCase().startsWith(wanted))
      );
  const [match] = matches;
  if (!match) throw new Error(`No ${kind} matches ${JSON.stringify(ref)}.`);
  if (matches.length > 1)
    throw new Error(
      `More than one ${kind} matches ${JSON.stringify(ref)}: ${matches.map((row) => row.id).join(", ")}`
    );
  return match.id;
}

/** Read the reference at a position, as the matching list command prints it. */
export async function recordId(kind: keyof typeof lists, args: string[], index = 0) {
  const ref = getPositional(args, index);
  if (!ref) throw new Error(`${kind} ID or name is required`);
  return encodeURIComponent(await findRecord(kind, ref, getSocket(args)));
}

export async function findRecord(kind: keyof typeof lists, ref: string, socket: string) {
  const [path, key] = lists[kind];
  const data = await daemonJson<Record<string, Named[]>>(path, { socket });
  return matchRecord(kind, ref, data[key] ?? []);
}

const label = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

export async function updateRecord(
  kind: keyof typeof lists,
  id: string,
  args: string[],
  body: Record<string, unknown>,
  emptyMessage: string
) {
  if (Object.keys(body).length === 0) throw new Error(emptyMessage);
  await daemonFetch(`${lists[kind][0]}/${id}`, {
    ...jsonRequest("PUT", body),
    socket: getSocket(args),
  });
  success(`${label(kind)} #${id} updated`);
}

export async function deleteRecord(kind: keyof typeof lists, args: string[]) {
  const id = await recordId(kind, args);
  await daemonFetch(`${lists[kind][0]}/${id}`, { method: "DELETE", socket: getSocket(args) });
  success(`${label(kind)} #${id} deleted`);
}
