import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export const ROOT_DIR = resolve(import.meta.dirname, "../..");

/** Returns a function that runs a command in `cwd`. `fail` must throw or exit. */
export function commandRunner({ cwd, fail }) {
  return (command, commandArgs, options = {}) => {
    const result = spawnSync(command, commandArgs, {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      ...options,
    });

    if (result.error) {
      fail(`failed to run '${command} ${commandArgs.join(" ")}': ${result.error.message}`);
    }

    if (result.status !== 0) {
      const stdout = result.stdout?.trim();
      const stderr = result.stderr?.trim();
      fail(
        [
          `command failed (${result.status}): ${command} ${commandArgs.join(" ")}`,
          stdout ? `stdout:\n${stdout}` : "",
          stderr ? `stderr:\n${stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n\n")
      );
    }

    return result;
  };
}
