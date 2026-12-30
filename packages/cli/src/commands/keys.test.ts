import { describe, expect, spyOn, test } from "bun:test";
import { parseKeysOptions, runKeysCommand, sendKeys } from "./keys";

const socket = "/tmp/codepiper.sock";

describe("keys command", () => {
  describe("parseKeysOptions", () => {
    test("parses session ID and keys", () => {
      expect(parseKeysOptions(["session-123", "ctrl+c"])).toMatchObject({
        sessionId: "session-123",
        keys: ["ctrl+c"],
      });
    });

    test("parses multiple keys", () => {
      expect(parseKeysOptions(["session-123", "ctrl+c", "enter"]).keys).toEqual([
        "ctrl+c",
        "enter",
      ]);
    });

    test("requires session ID", () => {
      expect(() => parseKeysOptions([])).toThrow("session-id is required");
    });

    test("requires at least one key", () => {
      expect(() => parseKeysOptions(["session-123"])).toThrow("at least one key is required");
    });

    test("keeps a literal dash and prevents an option after -- from changing daemons", () => {
      expect(
        parseKeysOptions(["-s", "/private.sock", "id", "--", "-", "--socket", "second"])
      ).toEqual({
        sessionId: "id",
        socket: "/private.sock",
        keys: ["-", "--socket", "second"],
      });
    });

    test("rejects unrecognized options and ambiguous sockets before sending Enter", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
      await expect(runKeysCommand(["id", "enter", "--sockt", "/fixture"])).rejects.toThrow(
        "Unknown option"
      );
      await expect(runKeysCommand(["id", "enter", "-s", "--"])).rejects.toThrow("requires a value");
      expect(request).not.toHaveBeenCalled();
    });

    test("filters out socket flag from keys", () => {
      const args = ["session-123", "ctrl+c", "--socket", "/custom.sock", "enter"];
      expect(parseKeysOptions(args).keys).toEqual(["ctrl+c", "enter"]);
    });
  });

  describe("sendKeys", () => {
    test.each([[["ctrl+c", "enter"]], [["escape"]]])(
      "sends %j in one POST request",
      async (keys) => {
        using request = spyOn(globalThis, "fetch").mockResolvedValue(
          Response.json({ success: true })
        );
        await sendKeys({ sessionId: "session-123", keys, socket });
        expect(request).toHaveBeenCalledTimes(1);
        const [url, init] = request.mock.calls[0] ?? [];
        expect(url).toBe("http://localhost/sessions/session-123/keys");
        expect(init).toMatchObject({ unix: socket, method: "POST" });
        expect(JSON.parse(String(init?.body)).keys).toEqual(keys);
      }
    );

    test("handles session not found error", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "Session not found" }, { status: 404 })
      );
      await expect(sendKeys({ sessionId: "invalid", keys: ["enter"], socket })).rejects.toThrow(
        "Session not found"
      );
    });

    test("handles daemon connection error", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(sendKeys({ sessionId: "session-123", keys: ["enter"], socket })).rejects.toThrow(
        "Failed to connect to daemon"
      );
    });
  });
});
