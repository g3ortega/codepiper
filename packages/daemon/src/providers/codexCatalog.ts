import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BundledModel,
  CODEX_EFFORTS,
  codexEfforts,
  isModelId,
  type LaunchModel,
} from "../../../core/src/launchModel";

const maxBuffer = 4 * 1024 * 1024;

export function bundledModels(data: unknown): BundledModel[] {
  if (!data || typeof data !== "object" || !("models" in data) || !Array.isArray(data.models))
    return [];
  // The raw catalog contains system prompts and hidden models. Only expose picker fields.
  const models = new Map<string, BundledModel>();
  const entries = [...data.models].sort((a, b) => (a?.priority ?? 0) - (b?.priority ?? 0));
  for (const entry of entries) {
    if (entry?.visibility !== "list" || !isModelId(entry.slug)) continue;
    const levels = entry.supported_reasoning_levels;
    const efforts = Array.isArray(levels)
      ? CODEX_EFFORTS.filter((level) => levels.some((item) => item?.effort === level))
      : [];
    const preferred = entry.default_reasoning_level;
    models.set(entry.slug, {
      id: entry.slug,
      efforts,
      ...(efforts.includes(preferred) && { defaultEffort: preferred }),
      ...(isModelId(entry.upgrade?.model) && { replacedBy: entry.upgrade.model }),
    });
  }
  return [...models.values()];
}

async function loadBundledModels(binary: string) {
  const home = await mkdtemp(join(await realpath(tmpdir()), "codepiper-catalog-"));
  try {
    const proc = Bun.spawn([binary, "debug", "models", "--bundled"], {
      cwd: home,
      env: { HOME: home, CODEX_HOME: home, PATH: process.env.PATH, DO_NOT_TRACK: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer,
    });
    const { bytes, exit } = await Promise.allKeyed({
      bytes: new Response(proc.stdout).bytes(),
      exit: proc.exited,
    });
    if (exit !== 0 || bytes.length > maxBuffer) return [];
    return bundledModels(JSON.parse(new TextDecoder().decode(bytes)));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const catalogLifetime = 30_000;
const failureLifetime = 5_000;
let cache: { key: string; expiresAt: number; models: Promise<BundledModel[]> } | undefined;

export async function codexCatalog(): Promise<BundledModel[]> {
  const binary = Bun.which("codex", { PATH: process.env.PATH ?? "" });
  if (!binary) return [];
  try {
    const path = await realpath(binary);
    const file = await stat(path, { bigint: true });
    const key = [path, file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");
    if (cache?.key === key && cache.expiresAt > performance.now()) return cache.models;

    const entry = { key, expiresAt: Infinity, models: loadBundledModels(binary).catch(() => []) };
    cache = entry;
    const models = await entry.models;
    entry.expiresAt = performance.now() + (models.length ? catalogLifetime : failureLifetime);
    return models;
  } catch {
    return [];
  }
}

export async function bundledEffortError(provider: string, choice?: LaunchModel | null) {
  if (provider !== "codex" || !choice?.effort) return;
  const models = choice.model ? await codexCatalog() : [];
  const match = models.find((entry) => entry.id === choice.model);
  if (codexEfforts(match).includes(choice.effort)) return;
  if (!match)
    return `Choose a model that the installed Codex lists with ${choice.effort} effort, or omit effort.`;
  const hint = match.efforts.length
    ? `Choose ${match.efforts.join(", ")} or omit effort.`
    : "Omit effort.";
  return `${match.id} does not support ${choice.effort} effort. ${hint}`;
}
