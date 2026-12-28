import { createHash, type Hash } from "node:crypto";
import * as fs from "node:fs";

const CHUNK_BYTES = 64 * 1024;
const PREFIX_VERSION = "prefix-sha256-v1:";
const LF = Buffer.from([10]);

function fingerprint(hash: Hash): string {
  return PREFIX_VERSION + hash.copy().digest("hex");
}

// Only reopen/rename recovery needs to reread accepted bytes. Appends extend the digest.
function readPrefix(fd: number, end: number): Hash {
  const hash = createHash("sha256");
  const block = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, end));
  for (let at = 0; at < end; ) {
    const count = fs.readSync(fd, block, 0, Math.min(block.length, end - at), at);
    if (!count) throw new Error("Transcript changed during checkpoint validation");
    hash.update(block.subarray(0, count));
    at += count;
  }
  return hash;
}

export type TranscriptTailerOptions = {
  sessionId: string;
  transcriptPath: string;
  initialOffset: number;
  initialHash?: string | null;
  onError?: (error: Error) => void;
  onReset?: (offset: number, hash: string) => void;
} & (
  | { onLine: (line: string, offset: number) => void }
  | { onBatch: (lines: readonly string[], offset: number, hash: string) => void }
);

// Older daemons saved the physical read position, even inside a UTF-8 character.
function previousBoundary(fd: number, end: number): number {
  const block = Buffer.allocUnsafe(Math.min(end, 4096));
  while (end > 0) {
    const start = Math.max(0, end - block.length);
    const count = fs.readSync(fd, block, 0, end - start, start);
    if (count !== end - start) throw new Error("Transcript changed during resume");
    const newline = block.subarray(0, count).lastIndexOf(10);
    if (newline !== -1) return start + newline + 1;
    end = start;
  }
  return 0;
}

export class TranscriptTailer {
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: Timer | null = null;
  private activeUntil = 0;
  private isRunning = false;
  private identity?: string;
  private needsValidation = true;
  private modified?: number;
  private hash = createHash("sha256");
  private reading = false;
  private failures = 0;
  private retryAt = 0;
  private reportAt = 0;
  private fragments: Buffer[] = [];
  private accepted: number;
  private cursor: number;

  constructor(private readonly options: TranscriptTailerOptions) {
    this.accepted = options.initialOffset;
    this.cursor = this.accepted;
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    // The writer may have truncated and regrown the same inode while we were stopped.
    this.needsValidation = true;
    this.readNewLines(true);
    if (!this.isRunning) return;
    this.watch();
    if (!this.pollTimer) this.schedulePoll(true);
  }

  get path(): string {
    return this.options.transcriptPath;
  }

  // A Stop hook can arrive before the watch notification for the last reply.
  drain(): void {
    this.readNewLines(true);
  }

  async stop(drain = true): Promise<void> {
    if (drain) this.drain();
    this.isRunning = false;
    this.closeWatcher();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.rewind();
  }

  getCurrentOffset(): number {
    return this.accepted;
  }

  // macOS coalesces watch notifications. Poll quickly only during a burst of writes.
  private schedulePoll(active = false): void {
    if (!this.isRunning) return;
    if (active && process.platform === "darwin") this.activeUntil = Date.now() + 300;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const now = Date.now();
    const interval = now < this.activeUntil ? 4 : 100;
    this.pollTimer = setTimeout(
      () => {
        this.pollTimer = null;
        this.readNewLines();
        if (!this.pollTimer) this.schedulePoll();
      },
      Math.max(interval, this.retryAt - now)
    );
  }

  private closeWatcher(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  private watch(): void {
    if (this.watcher || !this.isRunning) return;
    try {
      this.watcher = fs.watch(this.options.transcriptPath, (event) => {
        if (event === "rename") this.closeWatcher();
        this.readNewLines();
      });
      this.watcher.on("error", () => this.closeWatcher());
    } catch {
      // Polling also covers files that do not exist at startup.
    }
  }

  private rewind(): void {
    this.fragments = [];
    this.cursor = this.accepted;
  }

  private readNewLines(force = false): void {
    if (this.reading || !this.isRunning || (!force && Date.now() < this.retryAt)) return;
    this.reading = true;
    try {
      this.readAvailable();
      this.failures = 0;
      this.retryAt = 0;
      this.reportAt = 0;
    } catch (error) {
      this.rewind();
      this.activeUntil = 0;
      const now = Date.now();
      this.retryAt = now + Math.min(5000, 100 * 2 ** Math.min(6, this.failures++));
      this.schedulePoll();
      if (this.isRunning && now >= this.reportAt) {
        this.reportAt = now + 30_000;
        this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      this.reading = false;
    }
  }

  private readAvailable(): void {
    const stat = fs.statSync(this.path, { throwIfNoEntry: false });
    if (!stat) {
      if (this.identity || this.cursor > 0) throw new Error("Transcript file was deleted");
      return;
    }
    const key = `${stat.dev}:${stat.ino}`;
    if (
      !this.needsValidation &&
      this.identity === key &&
      stat.size === this.cursor &&
      stat.mtimeMs === this.modified
    )
      return;

    const fd = fs.openSync(this.path, "r");
    try {
      const { dev, ino, size, mtimeMs } = fs.fstatSync(fd);
      const identity = `${dev}:${ino}`;
      if (this.needsValidation || this.identity !== identity || size <= this.cursor) {
        this.validatePrefix(fd, size);
        this.needsValidation = false;
        if (this.identity !== identity) this.closeWatcher();
      }
      this.identity = identity;
      this.modified = mtimeMs;
      this.watch();
      const start = this.cursor;
      while (this.isRunning && this.cursor < size) {
        const block = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - this.cursor));
        const count = fs.readSync(fd, block, 0, block.length, this.cursor);
        if (!count) break;
        this.consume(block.subarray(0, count));
        this.cursor += count;
      }
      if (this.cursor > start && process.platform === "darwin") this.schedulePoll(true);
    } finally {
      fs.closeSync(fd);
    }
  }

  private validatePrefix(fd: number, size: number): void {
    const expected = this.identity ? fingerprint(this.hash) : this.options.initialHash;
    let offset = this.accepted > size ? 0 : this.accepted;
    const legacy = !expected?.startsWith(PREFIX_VERSION);
    if (legacy && offset) offset = previousBoundary(fd, offset);
    let hash = readPrefix(fd, offset);
    if (offset && !legacy && fingerprint(hash) !== expected) {
      offset = 0;
      hash = createHash("sha256");
    }
    if (offset !== this.accepted || (legacy && offset > 0 && "onBatch" in this.options)) {
      this.options.onReset?.(offset, fingerprint(hash));
    }
    this.hash = hash;
    this.accepted = offset;
    this.rewind();
  }

  private consume(bytes: Buffer): void {
    const batch: string[] = [];
    const hash = "onBatch" in this.options ? this.hash.copy() : this.hash;
    let start = 0;
    while (this.isRunning) {
      const end = bytes.indexOf(10, start);
      if (end < 0) break;
      const part = bytes.subarray(start, end);
      const line = this.fragments.length ? Buffer.concat([...this.fragments, part]) : part;
      this.fragments = [];
      start = end + 1;
      if ("onLine" in this.options) {
        this.options.onLine(line.toString("utf8"), this.cursor + start);
        this.accepted = this.cursor + start;
      } else {
        batch.push(line.toString("utf8"));
      }
      hash.update(line).update(LF);
    }
    if (batch.length && "onBatch" in this.options) {
      this.options.onBatch(batch, this.cursor + start, fingerprint(hash));
      this.hash = hash;
      this.accepted = this.cursor + start;
    }
    if (start < bytes.length) this.fragments.push(bytes.subarray(start));
  }
}
