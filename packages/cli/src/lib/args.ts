import { getSocketPath } from "./api";

/** Options without a value. The word after any other option belongs to it. */
const switches = new Set(["--default", "--replace"]);

export function getFlag(args: string[], flag: string): boolean {
  return args.includes(`--${flag}`);
}

export function getOption(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${flag}` && i + 1 < args.length) {
      const value = args[i + 1];
      if (value !== undefined) {
        return value;
      }
    }
  }
  return undefined;
}

export function getOptionShort(args: string[], long: string, short?: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === `--${long}` || (short && args[i] === `-${short}`)) && i + 1 < args.length) {
      const value = args[i + 1];
      if (value !== undefined) {
        return value;
      }
    }
  }
  return undefined;
}

export function getAllOptions(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${flag}` && i + 1 < args.length) {
      const value = args[i + 1];
      if (value !== undefined) {
        values.push(value);
      }
    }
  }
  return values;
}

export function getPositional(args: string[], index: number): string | undefined {
  return parseSocketArgs(args, getSocketPath(), "skip").positionals[index];
}

export function getSocket(args: string[]): string {
  return parseSocketArgs(args, getSocketPath(), "skip").socket;
}

export function getRequiredValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function commandValue(
  args: string[],
  index: number,
  flag: string,
  allowNegative = false
): string {
  const value = getRequiredValue(args, index, flag);
  if (!value.trim() || (value.startsWith("-") && !(allowNegative && /^-\d/.test(value)))) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function socketPositionals(args: string[], socket = getSocketPath()) {
  return parseSocketArgs(args, socket, "reject");
}

function parseSocketArgs(
  args: string[],
  socket: string,
  otherFlags: "skip" | "reject"
): { socket: string; positionals: string[] } {
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg.startsWith("-")) {
      if (otherFlags === "reject")
        throw new Error("Unknown option. Check the command's --help for supported options.");
      if (!switches.has(arg)) i++;
    } else {
      positionals.push(arg);
    }
  }
  return { socket, positionals };
}
