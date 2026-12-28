const MAX_PENDING = 256;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();

interface Batch {
  jobs: Array<() => Promise<void>>;
  bytes: number;
  stopped: boolean;
}

// A paste can span many frames. A later Enter must never run if the paste failed.
export class OrderedInput {
  private readonly pending = new Map<string, Batch>();

  constructor(private readonly report: (sessionId: string) => void) {}

  enqueue(sessionId: string, text: string, send: () => Promise<void>) {
    const prior = this.pending.get(sessionId);
    if (prior?.stopped) return;
    const size = text.length > MAX_QUEUED_BYTES ? text.length : encoder.encode(text).byteLength;
    const batch: Batch = prior ?? { jobs: [], bytes: 0, stopped: false };
    if (batch.jobs.length >= MAX_PENDING || batch.bytes + size > MAX_QUEUED_BYTES) {
      if (!prior) {
        this.pending.set(sessionId, batch);
        queueMicrotask(() => this.pending.delete(sessionId));
      }
      this.stop(sessionId, batch);
      return;
    }
    batch.bytes += size;
    batch.jobs.push(async () => {
      await send();
      batch.bytes -= size;
    });
    if (prior) return;
    this.pending.set(sessionId, batch);
    void this.drain(sessionId, batch);
  }

  private stop(sessionId: string, batch: Batch) {
    if (batch.stopped) return;
    batch.stopped = true;
    batch.jobs.length = 0;
    this.report(sessionId);
  }

  private async drain(sessionId: string, batch: Batch) {
    try {
      while (batch.jobs.length > 0) await batch.jobs.shift()?.();
    } catch {
      this.stop(sessionId, batch);
    } finally {
      this.pending.delete(sessionId);
    }
  }
}
