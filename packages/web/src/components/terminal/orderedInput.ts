import { toast } from "sonner";

const MAX_PENDING = 256;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();

interface Job {
  send: () => Promise<unknown>;
  size: number;
  settle: (sent: boolean) => void;
}

interface Batch {
  jobs: Job[];
  bytes: number;
  stopped: boolean;
}

// A paste can span many frames. A later Enter must never run if the paste failed.
export class OrderedInput {
  private readonly pending = new Map<string, Batch>();

  constructor(private readonly report: (sessionId: string) => void) {}

  /** Answers false if the input was dropped. A `send` that shows its own failure returns false. */
  enqueue(sessionId: string, text: string, send: () => Promise<unknown>): Promise<boolean> {
    return new Promise((settle) => {
      const prior = this.pending.get(sessionId);
      if (prior?.stopped) return settle(false);
      const size = text.length > MAX_QUEUED_BYTES ? text.length : encoder.encode(text).byteLength;
      const batch: Batch = prior ?? { jobs: [], bytes: 0, stopped: false };
      if (batch.jobs.length >= MAX_PENDING || batch.bytes + size > MAX_QUEUED_BYTES) {
        if (!prior) {
          this.pending.set(sessionId, batch);
          queueMicrotask(() => this.forget(sessionId, batch));
        }
        this.stop(sessionId, batch);
        return settle(false);
      }
      batch.bytes += size;
      batch.jobs.push({ send, size, settle });
      if (prior) return;
      this.pending.set(sessionId, batch);
      void this.drain(sessionId, batch);
    });
  }

  /** Nothing that still waits may reach a terminal after sign-out. */
  clear() {
    for (const batch of this.pending.values()) this.drop(batch);
    this.pending.clear();
  }

  private drop(batch: Batch) {
    batch.stopped = true;
    for (const { settle } of batch.jobs.splice(0)) settle(false);
  }

  private stop(sessionId: string, batch: Batch) {
    if (batch.stopped) return;
    this.drop(batch);
    this.report(sessionId);
  }

  private forget(sessionId: string, batch: Batch) {
    if (this.pending.get(sessionId) === batch) this.pending.delete(sessionId);
  }

  private async drain(sessionId: string, batch: Batch) {
    for (let job = batch.jobs.shift(); job; job = batch.jobs.shift()) {
      try {
        if ((await job.send()) === false && batch.jobs.length > 0) this.stop(sessionId, batch);
        batch.bytes -= job.size;
        job.settle(true);
      } catch {
        this.stop(sessionId, batch);
        job.settle(false);
      }
    }
    this.forget(sessionId, batch);
  }
}

export function reportUndelivered(sessionId: string) {
  toast.error(
    `Check terminal ${sessionId.slice(0, 8)}. Some input could not be confirmed. Verify it before retrying.`,
    { id: `delivery-${sessionId}` }
  );
}

/** Everything that this page writes into terminals: keys, pastes and composed messages. */
export const orderedInput = new OrderedInput(reportUndelivered);
