export const LAUNCH_HEADER = "X-CodePiper-Launch-ID";

export function isLaunchId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}

/** A request reference carries no launch parameters. Only registered attempts have a session. */
export type SessionLaunch = { launchId: string } & (
  | { state: "registered"; sessionId: string }
  | { state: "starting" | "failed" | "interrupted" }
);
