import { describe, expect, it } from "bun:test";
import { SessionNotFoundError } from "./errors";

describe("Error Classes", () => {
  describe("SessionNotFoundError", () => {
    it("should create error with session ID", () => {
      const error = new SessionNotFoundError("session-123");
      expect(error.message).toBe("Session not found: session-123");
      expect(error.name).toBe("SessionNotFoundError");
      expect(error.sessionId).toBe("session-123");
    });
  });
});
