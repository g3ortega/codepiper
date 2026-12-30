import { describe, expect, test } from "bun:test";
import { MAX_BODY_SIZE, MAX_IMAGE_BODY_SIZE } from "../auth/authMiddleware";
import { enforceRequestBodyLimit } from "./bodyLimit";

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

const transcribe = "/sessions/abc/terminal/transcribe";

function post(path: string, body: BodyInit, headers?: Record<string, string>) {
  const type = path === "/sessions" ? "application/json" : "multipart/form-data";
  const req = new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": type, ...headers },
    body,
  });
  return enforceRequestBodyLimit(req, path);
}

function expectTooLarge(result: Request | Response) {
  expect(result).toBeInstanceOf(Response);
  expect((result as Response).status).toBe(413);
}

describe("enforceRequestBodyLimit", () => {
  test("returns 413 when content-length exceeds limit", async () => {
    const headers = { "Content-Length": String(MAX_BODY_SIZE + 1) };
    expectTooLarge(await post("/sessions", JSON.stringify({ ok: true }), headers));
  });

  test("returns 413 for chunked body over limit without content-length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(600 * 1024));
    expectTooLarge(await post("/sessions", streamFromChunks([chunk, chunk])));
  });

  test("rebuilds request for chunked body under limit", async () => {
    const payload = new TextEncoder().encode(JSON.stringify({ hello: "world" }));
    const result = await post("/sessions", streamFromChunks([payload]));
    expect(result).toBeInstanceOf(Request);
    expect(await result.json()).toEqual({ hello: "world" });
  });

  test("keeps image upload route on image-size rules", async () => {
    const headers = { "Content-Length": String(12 * 1024 * 1024) };
    expectTooLarge(await post("/sessions/abc/upload-image", "fake", headers));
  });

  test("keeps terminal transcribe route on upload-size rules", async () => {
    const headers = { "Content-Length": String(12 * 1024 * 1024) };
    expectTooLarge(await post(transcribe, "fake", headers));
  });

  test("returns 413 for chunked transcribe upload over 10MB without content-length", async () => {
    const chunk = new Uint8Array(6 * 1024 * 1024);
    expectTooLarge(await post(transcribe, streamFromChunks([chunk, chunk])));
  });

  test("rebuilds chunked transcribe upload under 10MB for downstream form parsing", async () => {
    const payload = new Uint8Array(Math.floor(MAX_IMAGE_BODY_SIZE / 4));
    payload.fill(1);
    const result = await post(transcribe, streamFromChunks([payload]));
    expect(result).toBeInstanceOf(Request);
    expect((await result.arrayBuffer()).byteLength).toBe(payload.byteLength);
  });
});
