declare const __CODEPIPER_WEB_BUILD_ID__: string | undefined;

export function resolveBuildId(): string {
  return (
    (typeof __CODEPIPER_WEB_BUILD_ID__ === "string" && __CODEPIPER_WEB_BUILD_ID__.trim()) || "dev"
  );
}

export function getServiceWorkerUrl(): string {
  return `/sw.js?v=${encodeURIComponent(resolveBuildId())}`;
}

export function sendSkipWaiting(registration: ServiceWorkerRegistration): void {
  if (registration.waiting) {
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  }
}
