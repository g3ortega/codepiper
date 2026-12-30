import { isRecord } from "@codepiper/core/src/isRecord";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, api } from "@/lib/api";
import { parseNotificationRecord } from "@/lib/notificationPresentation";
import { BUILTIN_NOTIFICATION_SOUND_DEFAULT } from "@/lib/notificationSounds";
import {
  base64UrlToArrayBuffer,
  ensureServiceWorkerRegistration,
  getConfiguredPushPublicKey,
  isPushSubscriptionSupported,
  pushSubscriptionUsesPublicKey,
  toPushSubscriptionPayload,
} from "@/lib/pushSubscription";
import { websocketManager } from "@/lib/websocket";
import type { SessionNotificationCounts, SessionNotificationRecord } from "@/types/api";

const EMPTY_NOTIFICATION_COUNTS: SessionNotificationCounts = {
  totalUnread: 0,
  bySession: {},
};

interface NotificationRuntimeSettings {
  notificationsEnabled: boolean;
  systemNotificationsEnabled: boolean;
  notificationSoundsEnabled: boolean;
  notificationEventDefaults: Record<string, boolean>;
  notificationSoundMap: Record<string, string>;
}

const DEFAULT_NOTIFICATION_SETTINGS: NotificationRuntimeSettings = {
  notificationsEnabled: false,
  systemNotificationsEnabled: false,
  notificationSoundsEnabled: true,
  notificationEventDefaults: {},
  notificationSoundMap: { default: BUILTIN_NOTIFICATION_SOUND_DEFAULT },
};

interface NotificationState {
  counts: SessionNotificationCounts;
  settings: NotificationRuntimeSettings;
  lastCreatedNotification: SessionNotificationRecord | null;
  refresh: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  clearLastCreatedNotification: (id?: number) => void;
}

const NotificationContext = createContext<NotificationState | null>(null);

function toNonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function normalizeNotificationCounts(value: unknown): SessionNotificationCounts {
  if (!isRecord(value)) {
    return EMPTY_NOTIFICATION_COUNTS;
  }

  const rawBySession = isRecord(value.bySession) ? value.bySession : {};
  const bySession = Object.entries(rawBySession).reduce<Record<string, number>>(
    (acc, [sessionId, count]) => {
      const safeCount = toNonNegativeInteger(count);
      if (safeCount > 0) {
        acc[sessionId] = safeCount;
      }
      return acc;
    },
    {}
  );

  return {
    totalUnread: toNonNegativeInteger(value.totalUnread),
    bySession,
  };
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [counts, setCounts] = useState<SessionNotificationCounts>(EMPTY_NOTIFICATION_COUNTS);
  const [settings, setSettings] = useState<NotificationRuntimeSettings>(
    DEFAULT_NOTIFICATION_SETTINGS
  );
  const [lastCreatedNotification, setLastCreatedNotification] =
    useState<SessionNotificationRecord | null>(null);

  const countsVersion = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++countsVersion.current;
    try {
      const response = await api.getNotificationCounts();
      if (version === countsVersion.current) {
        setCounts(normalizeNotificationCounts(response.counts));
      }
    } catch (err) {
      if (version === countsVersion.current && err instanceof ApiError && err.status === 404) {
        setCounts(EMPTY_NOTIFICATION_COUNTS);
      }
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const response = await api.getDaemonSettings();
      const persistedSoundMap = response.settings.notificationSoundMap ?? {};
      setSettings({
        notificationsEnabled: response.settings.notificationsEnabled ?? false,
        systemNotificationsEnabled: response.settings.systemNotificationsEnabled ?? false,
        notificationSoundsEnabled: response.settings.notificationSoundsEnabled ?? true,
        notificationEventDefaults: response.settings.notificationEventDefaults ?? {},
        notificationSoundMap: {
          default: BUILTIN_NOTIFICATION_SOUND_DEFAULT,
          ...persistedSoundMap,
        },
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSettings(DEFAULT_NOTIFICATION_SETTINGS);
      }
    }
  }, []);

  const clearLastCreatedNotification = useCallback((id?: number) => {
    setLastCreatedNotification((current) =>
      id !== undefined && current?.id !== id ? current : null
    );
  }, []);

  useEffect(() => {
    void refresh();
    void refreshSettings();

    const unsubscribeNotifications = websocketManager.subscribe("notifications", (payload) => {
      if (payload.type === "notification_created") {
        const notification = parseNotificationRecord(payload.data);
        if (notification) {
          setLastCreatedNotification(notification);
        }
        return;
      }

      if (payload.type === "notification_counts_updated" && isRecord(payload.data)) {
        countsVersion.current++;
        setCounts(normalizeNotificationCounts(payload.data));
      }
    });

    const unsubscribeConnection = websocketManager.onConnectionChange((connected) => {
      if (!connected) {
        return;
      }
      void refresh();
      void refreshSettings();
    });

    return () => {
      unsubscribeNotifications();
      unsubscribeConnection();
    };
  }, [refresh, refreshSettings]);

  useEffect(() => {
    if (!(settings.notificationsEnabled && settings.systemNotificationsEnabled)) {
      return;
    }
    if (!isPushSubscriptionSupported()) {
      return;
    }
    if (
      typeof window.Notification === "undefined" ||
      window.Notification.permission !== "granted"
    ) {
      return;
    }

    let cancelled = false;

    const ensurePushSubscription = async () => {
      try {
        let publicKey = getConfiguredPushPublicKey();
        if (!publicKey) {
          try {
            const { status } = await api.getPushDeliveryStatus();
            publicKey = status.publicKey?.trim() ?? null;
          } catch {
            // Without a key there is nothing to sync.
          }
        }
        if (!publicKey || cancelled) {
          return;
        }

        const registration = await ensureServiceWorkerRegistration();
        if (!(registration && !cancelled)) {
          return;
        }

        let subscription = await registration.pushManager.getSubscription();
        if (subscription && !pushSubscriptionUsesPublicKey(subscription, publicKey)) {
          const staleEndpoint = subscription.endpoint;
          await api.deletePushSubscription(staleEndpoint).catch(() => undefined);
          await subscription.unsubscribe().catch(() => undefined);
          subscription = null;
        }

        if (!subscription) {
          subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: base64UrlToArrayBuffer(publicKey),
          });
        }

        if (!(subscription && !cancelled)) {
          return;
        }

        const payload = toPushSubscriptionPayload(subscription);
        if (!payload) {
          return;
        }

        await api.upsertPushSubscription(payload);
      } catch {
        // Best-effort sync only; UI controls show detailed health/errors.
      }
    };

    void ensurePushSubscription();

    return () => {
      cancelled = true;
    };
  }, [settings.notificationsEnabled, settings.systemNotificationsEnabled]);

  const value = useMemo<NotificationState>(
    () => ({
      counts,
      settings,
      lastCreatedNotification,
      refresh,
      refreshSettings,
      clearLastCreatedNotification,
    }),
    [
      counts,
      settings,
      lastCreatedNotification,
      refresh,
      refreshSettings,
      clearLastCreatedNotification,
    ]
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationState {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error("useNotifications must be used within a NotificationProvider");
  }
  return context;
}
