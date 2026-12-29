import { expect, test } from "bun:test";
import type { SessionNotificationRecord } from "@/types/api";
import {
  getNotificationDetail,
  getNotificationTitle,
  getSystemNotificationBody,
  parseNotificationRecord,
} from "./notificationPresentation";

const alert: SessionNotificationRecord = {
  id: 7,
  sessionId: "123456789",
  provider: "opencode",
  title: "Session crashed",
  eventType: "session.crashed",
  body: "Search ended with exit code 2.",
  createdAt: "2026-12-28T12:00:00.000Z",
  readAt: null,
  readSource: null,
  sourceEventId: null,
  payload: { sessionLabel: "Search", exitCode: 2 },
};

test("show one session name even when a short name occurs inside the event title", () => {
  expect(getNotificationTitle(alert)).toBe("Search · Session crashed");
  expect(getNotificationTitle(alert, "A")).toBe("A · Session crashed");
  expect(getNotificationTitle({ ...alert, title: "Search · Session crashed" })).toBe(
    "Search · Session crashed"
  );
  expect(getNotificationTitle({ ...alert, payload: {}, title: "" })).toBe(
    "#12345678 · Session crashed"
  );
  expect(getSystemNotificationBody(alert)).toBe("OpenCode · Exit code 2");
});

test("keep the reason for a failure and details from unfamiliar events", () => {
  const failed = {
    ...alert,
    provider: "claude-code",
    eventType: "session.turn_failed",
    payload: { error: "rate_limit" },
  };
  expect(getSystemNotificationBody(failed)).toBe("Claude Code · API error · rate limit");
  expect(getNotificationDetail({ ...alert, eventType: "session.permission_required" })).toBeNull();
  expect(
    getNotificationDetail({ ...alert, eventType: "provider.notice", body: "Check quota." })
  ).toBe("Check quota.");
});

test("the inbox and banner accept timestamps from the daemon and skip invalid frames", () => {
  expect(parseNotificationRecord({ ...alert, createdAt: Date.parse(alert.createdAt) })).toEqual(
    alert
  );
  expect(parseNotificationRecord({ ...alert, createdAt: 1e100 })).toBeNull();
  expect(parseNotificationRecord({ sessionId: alert.sessionId })).toBeNull();
});
