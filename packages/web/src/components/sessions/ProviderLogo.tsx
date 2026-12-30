import { Cpu } from "lucide-react";
import claude from "../../../../../assets/providers/claude.svg?no-inline";
import codex from "../../../../../assets/providers/codex.svg?no-inline";
import opencode from "../../../../../assets/providers/opencode.svg?no-inline";

const logos = new Map([
  ["claude-code", claude],
  ["codex", codex],
  ["opencode", opencode],
]);

export function ProviderLogo({ provider, size = 20 }: { provider: string; size?: number }) {
  const src = logos.get(provider);
  return src ? (
    <img src={src} alt="" width={size} height={size} className="shrink-0" />
  ) : (
    <Cpu size={size} aria-hidden className="shrink-0" />
  );
}
