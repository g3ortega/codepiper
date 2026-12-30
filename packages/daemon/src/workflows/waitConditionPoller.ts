import { setTimeout as delay } from "node:timers/promises";
import type { Database } from "../db/db.ts";
import { claudePrompt } from "../sessions/claudeWaiting.ts";
import type { WaitCondition } from "./workflowTypes.ts";

export class WaitConditionPoller {
  private db: Database;
  private pollInterval: number;

  constructor(db: Database, pollInterval: number = 100) {
    this.db = db;
    this.pollInterval = pollInterval;
  }

  /**
   * Ends when any condition is met. Throws after the shortest timeout, or when the signal aborts.
   */
  async wait(sessionId: string, conditions: WaitCondition[], signal?: AbortSignal): Promise<void> {
    if (conditions.length === 0) {
      throw new Error("At least one wait condition is required");
    }

    const startTime = Date.now();
    const minTimeout = this.getMinTimeout(conditions);

    while (true) {
      signal?.throwIfAborted();
      if (minTimeout !== Infinity && Date.now() - startTime > minTimeout) {
        throw new Error(`Wait condition timeout after ${minTimeout}ms for session ${sessionId}`);
      }

      for (const condition of conditions) {
        if (this.checkCondition(sessionId, condition)) {
          return;
        }
      }
      this.assertRunning(sessionId);

      await delay(this.pollInterval, undefined, { signal });
    }
  }

  /** Nothing more can arrive after an API error or once the terminal is gone. */
  private assertRunning(sessionId: string) {
    const [failure] = this.db.getEventsBySessionId(sessionId, {
      source: "hook",
      type: "StopFailure",
      order: "desc",
      limit: 1,
    });
    const reason = (failure?.payload as { error?: unknown } | undefined)?.error;
    if (failure) throw new Error(`Claude stopped with an API error: ${reason ?? "unknown"}`);
    const status = this.db.getSession(sessionId)?.status;
    if (status === "STOPPED" || status === "CRASHED")
      throw new Error("The session ended before its wait condition was met.");
  }

  private getMinTimeout(conditions: WaitCondition[]): number {
    return Math.min(...conditions.map((condition) => condition.timeout ?? Infinity));
  }

  private checkCondition(sessionId: string, condition: WaitCondition): boolean {
    switch (condition.type) {
      case "idle_prompt":
        return this.checkNotification(sessionId, "idle_prompt");

      case "permission_prompt":
        return this.checkNotification(sessionId, "permission_prompt");

      case "stop":
        return this.checkStopEvent(sessionId);

      case "event":
        if (!condition.eventType) {
          throw new Error("eventType is required for event wait condition");
        }
        return this.checkCustomEvent(sessionId, condition.eventType);

      case "timeout":
        return false;

      default:
        throw new Error(`Unknown wait condition type: ${(condition as any).type}`);
    }
  }

  private checkNotification(sessionId: string, notificationType: string): boolean {
    const events = this.db.getEventsBySessionId(sessionId, {
      type: "Notification",
      order: "desc",
      limit: 10,
    });

    return events.some((event) => claudePrompt(event.payload) === notificationType);
  }

  private checkStopEvent(sessionId: string): boolean {
    const events = this.db.getEventsBySessionId(sessionId, {
      type: "Stop",
      limit: 1,
    });

    return events.length > 0;
  }

  private checkCustomEvent(sessionId: string, eventType: string): boolean {
    const events = this.db.getEventsBySessionId(sessionId, {
      type: eventType,
      limit: 1,
    });

    return events.length > 0;
  }
}
