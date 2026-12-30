import { engines } from "../../../package.json";

export const requiredBun = engines.bun;

export function assertRuntime(version = Bun.version): void {
  if (
    !Bun.semver?.satisfies(version, requiredBun) ||
    typeof Promise.allKeyed !== "function" ||
    typeof Bun.diff?.createPatch !== "function" ||
    typeof Bun.Archive !== "function"
  ) {
    throw new Error(
      `CodePiper requires Bun ${requiredBun} (found ${version}). Upgrade Bun and restart the daemon.`
    );
  }
}
