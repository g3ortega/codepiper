import {
  type BundledModel,
  codexEfforts,
  type LaunchModel,
  launchModelError,
  launchModelFields,
} from "@codepiper/core/src/launchModel";
import type { ProviderInfo } from "@/types/api";

export function modelChoices(
  provider: ProviderInfo,
  choice: LaunchModel,
  bundled: readonly BundledModel[]
) {
  const hints = provider.launchHints?.model;
  const match = hints?.bundled ? bundled.find((entry) => entry.id === choice.model) : undefined;
  const levels = hints?.efforts ?? [];
  const efforts = hints?.bundled
    ? codexEfforts(match).filter((level) => levels.includes(level))
    : levels;
  const unsupported = choice.model !== undefined || choice.effort !== undefined;
  const error =
    !hints && unsupported
      ? "This daemon cannot apply the saved model settings."
      : (launchModelError(provider.id, choice) ??
        (choice.effort && !efforts.includes(choice.effort)
          ? "Choose an effort this model supports."
          : undefined));
  return { efforts, defaultEffort: match?.defaultEffort, error };
}

export function parallelModels(choices: readonly (LaunchModel | null)[], count: number) {
  const models = Array.from({ length: count }, (_, i) => {
    const choice = choices[i];
    return choice && (choice.model || choice.effort) ? launchModelFields(choice) : null;
  });
  return models.some(Boolean) ? { models } : {};
}
