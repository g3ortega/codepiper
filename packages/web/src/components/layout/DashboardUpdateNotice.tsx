import { useEffect, useState } from "react";
import { getServiceWorkerUrl } from "@/lib/serviceWorker";

export function DashboardUpdateNotice() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const workers = navigator.serviceWorker;
    const loaded = new URL(getServiceWorkerUrl(), window.location.href).href;
    const changed = () => {
      // The first install also claims open tabs, including the current build.
      const active = workers.controller?.scriptURL;
      setAvailable(Boolean(active && active !== loaded));
    };
    workers.addEventListener("controllerchange", changed);
    return () => workers.removeEventListener("controllerchange", changed);
  }, []);

  if (!available) return null;
  return (
    <section
      aria-label="Dashboard update"
      className="flex shrink-0 flex-wrap items-center gap-x-4 border-b bg-muted px-4 py-1 text-sm"
    >
      <p role="status" className="min-w-0 flex-1 basis-64 py-1">
        A dashboard update is ready. Reloading clears drafts and review notes in this tab.
      </p>
      <button
        type="button"
        className="min-h-11 font-medium underline underline-offset-4"
        onClick={() => setAvailable(false)}
      >
        Later
      </button>
      <button
        type="button"
        className="min-h-11 font-medium text-primary underline underline-offset-4"
        onClick={() => window.location.reload()}
      >
        Reload dashboard
      </button>
    </section>
  );
}
