import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSendOptions, runSendCommand, sendText, uploadImage } from "./send";

const socket = "/tmp/codepiper.sock";

describe("send command", () => {
  describe("parseSendOptions", () => {
    test("parses session ID and text", () => {
      expect(parseSendOptions(["session-123", "hello world"])).toMatchObject({
        sessionId: "session-123",
        text: "hello world",
      });
    });

    test("requires session ID", () => {
      expect(() => parseSendOptions([])).toThrow("session-id is required");
    });

    test("requires text or image", () => {
      expect(() => parseSendOptions(["session-123"])).toThrow("text or --image is required");
    });

    test("parses newline flag", () => {
      expect(parseSendOptions(["session-123", "hello", "--newline"]).newline).toBe(true);
      expect(parseSendOptions(["session-123", "hello", "-n"]).newline).toBe(true);
    });

    test("defaults newline to true", () => {
      expect(parseSendOptions(["session-123", "hello"]).newline).toBe(true);
    });

    test("parses no-newline flag", () => {
      expect(parseSendOptions(["session-123", "hello", "--no-newline"])).toMatchObject({
        text: "hello",
        newline: false,
      });
    });

    test("joins multiple text arguments", () => {
      expect(parseSendOptions(["session-123", "hello", "world", "foo"]).text).toBe(
        "hello world foo"
      );
    });

    test("keeps Unicode bullets and every literal option after --, including the socket", () => {
      const args = [
        "--socket",
        "/a.sock",
        "id",
        "--no-newline",
        "--",
        "- revisar café",
        "--newline",
        "--socket",
        "/b.sock",
        "--image",
        "--help",
        "--",
      ];
      expect(parseSendOptions(args)).toEqual({
        sessionId: "id",
        socket: "/a.sock",
        text: "- revisar café --newline --socket /b.sock --image --help --",
        newline: false,
      });
    });

    test("draft types one line and preserves intentional spaces", () => {
      expect(parseSendOptions(["id", "--draft", "--", "  línea de prueba ☕  "])).toMatchObject({
        text: "  línea de prueba ☕  ",
        newline: false,
      });
      expect(parseSendOptions(["id", "--draft", "--", "--help"])).toMatchObject({
        text: "--help",
        newline: false,
      });
    });

    test("no-newline still permits embedded line breaks in raw input", () => {
      expect(parseSendOptions(["id", "a\nb", "--no-newline"])).toMatchObject({
        text: "a\nb",
        newline: false,
      });
    });

    test("rejects ambiguous or unsupported options before any input, upload or download", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
      for (const args of [
        ["draft", "--no-newlien"],
        ["draft", "--no-newline", "-n"],
        ["draft", "--newline", "--draft"],
        ["draft", "--draft", "--newline"],
        ["draft", "--socket", "--no-newline"],
        ["draft", "-i", "--draft"],
        ["--draft", "--image", "https://example.invalid/fixture.png"],
        ["--draft", "one\ntwo"],
        ["one\rtwo", "--draft"],
        ["--draft", "one\u001btwo"],
        ["--draft", "one\ttwo"],
        ["--draft", "one\u2028two"],
        ["--draft", "    "],
        ["draft", "--no-newline=false"],
        ["-s", "", "draft"],
      ]) {
        await expect(runSendCommand(["id", ...args])).rejects.toThrow();
      }
      expect(request).not.toHaveBeenCalled();
    });

    test("unknown flags explain the delimiter without echoing potential prompt contents", () => {
      const parse = () => parseSendOptions(["id", "-private-words"]);
      expect(parse).toThrow(/Unknown option.*-- /);
      expect(parse).not.toThrow("private-words");
    });

    test("parses --image flag", () => {
      expect(
        parseSendOptions(["session-123", "hello", "--image", "./screenshot.png"])
      ).toMatchObject({ image: "./screenshot.png", text: "hello" });
    });

    test("parses -i shorthand", () => {
      expect(parseSendOptions(["session-123", "hello", "-i", "./screenshot.png"]).image).toBe(
        "./screenshot.png"
      );
    });

    test("allows image without text", () => {
      expect(parseSendOptions(["session-123", "--image", "./screenshot.png"])).toMatchObject({
        image: "./screenshot.png",
        text: "",
      });
    });

    test("parses image URL", () => {
      expect(
        parseSendOptions(["session-123", "--image", "https://example.com/img.png"]).image
      ).toBe("https://example.com/img.png");
    });
  });

  describe("sendText", () => {
    test("sends POST request with text and newline", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ success: true })
      );
      await sendText({ sessionId: "session-123", text: "hello world", socket, newline: true });
      expect(request).toHaveBeenCalledTimes(1);
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toBe("http://localhost/sessions/session-123/send");
      expect(init).toMatchObject({ unix: socket, method: "POST" });
      expect(JSON.parse(String(init?.body))).toMatchObject({ text: "hello world", newline: true });
    });

    test("sends text without newline", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ success: true })
      );
      await sendText({ sessionId: "session-123", text: "hello", socket, newline: false });
      expect(request).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).newline).toBe(false);
    });

    test("handles session not found error", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "Session not found" }, { status: 404 })
      );
      await expect(
        sendText({ sessionId: "invalid", text: "hello", socket, newline: true })
      ).rejects.toThrow("Session not found");
    });

    test("handles daemon connection error", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(
        sendText({ sessionId: "session-123", text: "hello", socket, newline: true })
      ).rejects.toThrow("Failed to connect to daemon");
    });
  });

  describe("uploadImage", () => {
    let directory: string;
    let image: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "codepiper-send-"));
      image = join(directory, "test.png");
      writeFileSync(image, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    });

    afterEach(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    test("sends multipart FormData to upload-image endpoint", async () => {
      const path = "/tmp/sessions/session-123/images/upload-123-test.png";
      using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ path }));

      expect(await uploadImage("session-123", image, socket)).toBe(path);

      expect(request).toHaveBeenCalledTimes(1);
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toBe("http://localhost/sessions/session-123/upload-image");
      expect(init).toMatchObject({ unix: socket, method: "POST" });
      expect(init?.body).toBeInstanceOf(FormData);
    });

    test("throws on upload failure", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "Invalid image type" }, { status: 400 })
      );
      await expect(uploadImage("session-123", image, socket)).rejects.toThrow("Invalid image type");
    });
  });
});
