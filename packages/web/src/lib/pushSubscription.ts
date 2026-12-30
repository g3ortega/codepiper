import { getServiceWorkerUrl, sendSkipWaiting } from "@/lib/serviceWorker";
import type { PushSubscriptionPayload } from "@/types/api";

export function isPushSubscriptionSupported(): boolean {
  return window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window;
}

export function getConfiguredPushPublicKey(): string | null {
  const raw = import.meta.env.VITE_PUSH_PUBLIC_KEY;
  if (typeof raw !== "string" || raw.trim() === "") {
    return null;
  }
  return raw.trim();
}

export function base64UrlToArrayBuffer(value: string): ArrayBuffer {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const normalized = `${value}${padding}`.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = window.atob(normalized);
  const output = new Uint8Array(new ArrayBuffer(decoded.length));
  for (let i = 0; i < decoded.length; i += 1) {
    output[i] = decoded.charCodeAt(i);
  }
  return output.buffer;
}

function toBase64Url(value: ArrayBuffer | null): string | null {
  if (!value) {
    return null;
  }

  const bytes = new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function pushSubscriptionUsesPublicKey(
  subscription: PushSubscription,
  publicKey: string
): boolean {
  const applicationServerKey = subscription.options?.applicationServerKey;
  if (!applicationServerKey) {
    // Some browsers do not expose the key back on existing subscriptions.
    return true;
  }
  return toBase64Url(applicationServerKey) === publicKey;
}

export function toPushSubscriptionPayload(
  subscription: PushSubscription
): PushSubscriptionPayload | null {
  const p256dh = toBase64Url(subscription.getKey("p256dh"));
  const auth = toBase64Url(subscription.getKey("auth"));
  if (!(p256dh && auth)) {
    return null;
  }

  return {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime ?? null,
    keys: {
      p256dh,
      auth,
    },
  };
}

export async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSubscriptionSupported()) {
    return null;
  }

  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) {
      sendSkipWaiting(existing);
      return existing;
    }
    const registered = await navigator.serviceWorker.register(getServiceWorkerUrl());
    sendSkipWaiting(registered);
    return registered;
  } catch {
    return null;
  }
}
