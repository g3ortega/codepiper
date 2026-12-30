#!/usr/bin/env bun
import { EventBus, type ProviderEvent } from "@codepiper/core";
import type { ServerWebSocket } from "bun";
import { WebSocketManager, WS_PROTOCOL_VERSION } from "../../packages/daemon/src/api/ws";

const blank = `${".".repeat(119)}\n`.repeat(28);
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

let seed = 7;
function noise() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return String.fromCharCode(33 + (seed % 94));
}

const recordings: Record<string, string[]> = {
  "typing on a full screen": range(250).map((i) => `${blank}typing-${i}`),
  "growing output": range(180).map((i) => "[output] a line of text\n".repeat(i + 1)),
  "every cell changes": range(120).map(() =>
    range(26)
      .map(() => range(100).map(noise).join(""))
      .join("\n")
  ),
};

function send(screens: string[], ptyPatch: boolean) {
  let bytes = 0;
  const socket = {
    readyState: 1,
    send: (frame: string) => {
      bytes += Buffer.byteLength(frame);
      return 1;
    },
    close: () => undefined,
  } as unknown as ServerWebSocket<unknown>;
  const manager = new WebSocketManager(new EventBus<{ "session:event": ProviderEvent }>(), {
    enablePtyPatch: ptyPatch,
  });
  try {
    manager.handleConnection(socket);
    manager.handleMessage(socket, {
      op: "hello",
      version: WS_PROTOCOL_VERSION,
      supports: { ptyPatch },
    });
    manager.handleMessage(socket, { op: "subscribe", topic: "session:bench:pty" });
    const started = performance.now();
    for (const screen of screens) manager.broadcastPtyData("bench", screen);
    return { bytes, ms: performance.now() - started };
  } finally {
    manager.shutdown();
  }
}

const files = process.argv.slice(2);
const runs = files.length
  ? await Promise.all(files.map(async (file) => [file, await Bun.file(file).json()] as const))
  : Object.entries(recordings);

for (const [name, screens] of runs) {
  const [full, patch] = [false, true].map((ptyPatch) => {
    send(screens, ptyPatch); // warm up
    return send(screens, ptyPatch);
  });
  console.log(`${name}: ${screens.length} screens`);
  console.log(`  full   ${full.bytes} bytes, ${full.ms.toFixed(1)} ms`);
  console.log(
    `  patch  ${patch.bytes} bytes, ${patch.ms.toFixed(1)} ms, ${(100 * (1 - patch.bytes / full.bytes)).toFixed(1)}% fewer bytes`
  );
}
