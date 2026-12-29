import type { ProviderInfo } from "../../../core";
import type { BundledModel } from "../../../core/src/launchModel";
import { daemonJson, getSocketPath } from "../lib/api";
import { commandValue } from "../lib/args";
import { colors, table } from "../lib/format";

type OutputFormat = "table" | "json";

export interface ProvidersOptions {
  socket: string;
  format: OutputFormat;
  models?: "codex";
}

const VALID_FORMATS: OutputFormat[] = ["table", "json"];

export function parseProvidersOptions(args: string[]): ProvidersOptions {
  let socket = getSocketPath();
  let format: OutputFormat = "table";
  let models: "codex" | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
      continue;
    }

    if (arg === "--models") {
      if (models || commandValue(args, i, arg) !== "codex")
        throw new Error("Use --models codex to list bundled Codex models.");
      models = "codex";
      i++;
    } else if (arg === "--format" || arg === "-f") {
      const formatValue = commandValue(args, i, arg);
      i++;
      if (!VALID_FORMATS.includes(formatValue as OutputFormat)) {
        throw new Error(
          `Invalid format: ${formatValue}. Valid options: ${VALID_FORMATS.join(", ")}`
        );
      }
      format = formatValue as OutputFormat;
    } else {
      throw new Error("Unknown argument. Check providers --help.");
    }
  }

  return { socket, format, ...(models && { models }) };
}

export async function listProviders(options: ProvidersOptions): Promise<ProviderInfo[]> {
  const data = await daemonJson<{ providers?: ProviderInfo[] }>("/providers", {
    socket: options.socket,
    method: "GET",
  });
  return data.providers ?? [];
}

function printProviderTable(providers: ProviderInfo[]): void {
  if (providers.length === 0) {
    console.log(`${colors.dim}No providers reported by daemon.${colors.reset}`);
    return;
  }

  function availability({ availability: tools }: ProviderInfo) {
    if (!tools) return "unknown";
    if (!(tools.tmuxOnPath || tools.onPath)) return `no tmux or ${tools.command}`;
    if (!tools.tmuxOnPath) return "no tmux";
    return tools.onPath ? "found" : `no ${tools.command}`;
  }

  const rows = providers.map((provider) => [
    provider.id,
    availability(provider),
    provider.runtime,
    provider.capabilities.nativeHooks ? "yes" : "no",
    provider.capabilities.policyChannel,
    provider.capabilities.metricsChannel,
    provider.launchHints?.model ? "yes" : "no",
    provider.capabilities.supportsDangerousMode ? "yes" : "no",
  ]);

  console.log(`${colors.bold}Supported Providers${colors.reset}\n`);
  console.log(
    table(
      ["ID", "DAEMON PATH", "RUNTIME", "HOOKS", "POLICY", "METRICS", "START MODEL", "DANGEROUS"],
      rows
    )
  );
  if (providers.some(({ availability: tools }) => tools && !(tools.onPath && tools.tmuxOnPath))) {
    console.log("\nRun codepiper doctor on the daemon host to check missing commands.");
  }
  for (const provider of providers) {
    if (provider.capabilities.interactiveOnly) {
      console.log(`\n${provider.label} supports new interactive terminals only.`);
    }
  }
}

export async function runProvidersCommand(args: string[]): Promise<void> {
  const options = parseProvidersOptions(args);
  if (options.models) {
    const { models } = await daemonJson<{ models: BundledModel[] }>("/providers/codex/models", {
      socket: options.socket,
    });
    console.log(
      options.format === "json"
        ? JSON.stringify(models, null, 2)
        : table(
            ["BUNDLED MODEL", "EFFORT", "DEFAULT", "REPLACED BY"],
            models.map((model) => [
              model.id,
              model.efforts.join(", "),
              model.defaultEffort ?? "—",
              model.replacedBy ?? "",
            ])
          )
    );
    return;
  }
  const providers = await listProviders(options);

  if (options.format === "json") {
    console.log(JSON.stringify(providers, null, 2));
    return;
  }

  printProviderTable(providers);
}
