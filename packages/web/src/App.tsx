import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, BrowserRouter as Router, Routes, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { AuthGate } from "@/components/auth/AuthGate";
import { ReviewDraftProvider } from "@/components/git/ReviewDraftProvider";
import { DashboardUpdateNotice } from "@/components/layout/DashboardUpdateNotice";
import { Header } from "@/components/layout/Header";
import { MobileNav } from "@/components/layout/MobileNav";
import {
  SessionNavigationProvider,
  useSessionNavigation,
} from "@/components/layout/SessionNavigation";
import { SessionSwitcher } from "@/components/layout/SessionSwitcher";
import { Sidebar } from "@/components/layout/Sidebar";
import {
  SessionLaunchNotice,
  SessionLaunchProvider,
} from "@/components/sessions/SessionLaunchProvider";
import { Toaster } from "@/components/ui/sonner";
import { WorkflowDraftProvider } from "@/components/workflows/WorkflowDraftProvider";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { NotificationProvider } from "@/contexts/NotificationContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { cn } from "@/lib/utils";
import { websocketManager } from "@/lib/websocket";
import DashboardPage from "@/pages/DashboardPage";
import { SessionsPage } from "@/pages/SessionsPage";

function SessionStatusNotice() {
  const { tmuxUnavailable, refresh, error } = useSessionNavigation();
  const [checking, setChecking] = useState(false);
  if (!tmuxUnavailable) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1 text-sm text-amber-900 dark:text-amber-200">
      <p role="status" className="min-w-0 flex-1 basis-64 py-1">
        {error ? "Still unable to verify terminals." : "CodePiper couldn’t reach tmux."} Some
        statuses may be out of date. Check before starting a replacement.
      </p>
      <button
        type="button"
        className="min-h-11 font-medium underline underline-offset-4"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          try {
            await refresh();
          } finally {
            setChecking(false);
          }
        }}
      >
        {checking ? "Checking…" : "Recheck terminals"}
      </button>
    </div>
  );
}

const ParallelPage = lazy(() => import("@/pages/ParallelPage"));

const AnalyticsPage = lazy(async () => {
  const mod = await import("@/pages/AnalyticsPage");
  return { default: mod.AnalyticsPage };
});

const PoliciesPage = lazy(async () => {
  const mod = await import("@/pages/PoliciesPage");
  return { default: mod.PoliciesPage };
});

const SessionDetailPage = lazy(async () => {
  const mod = await import("@/pages/SessionDetailPage");
  return { default: mod.SessionDetailPage };
});

const SettingsPage = lazy(async () => {
  const mod = await import("@/pages/SettingsPage");
  return { default: mod.SettingsPage };
});

const WorkflowsPage = lazy(async () => {
  const mod = await import("@/pages/WorkflowsPage");
  return { default: mod.WorkflowsPage };
});

function PageLoading() {
  return <div className="p-6 text-sm text-muted-foreground">Loading page...</div>;
}

function isTextInputElement(target: Element | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  // The modal already covers the mobile bar. Keep the return target available on dismissal.
  if (target.closest('[data-session-switcher], [role="dialog"], [role="alertdialog"]'))
    return false;
  if (target.isContentEditable) {
    return true;
  }
  if (target instanceof HTMLTextAreaElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    if (target.disabled || target.readOnly) {
      return false;
    }
    const type = target.type?.toLowerCase() ?? "text";
    return !["button", "checkbox", "file", "hidden", "radio", "range", "reset", "submit"].includes(
      type
    );
  }
  return false;
}

function useViewportKeyboardState(): { keyboardOpen: boolean } {
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const viewport = window.visualViewport;
    const coarsePointerMedia = window.matchMedia("(pointer: coarse)");
    let rafId: number | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const commitState = () => {
      const coarsePointer = coarsePointerMedia.matches;
      const focusedTextInput = isTextInputElement(document.activeElement);
      const likelyKeyboardOpen = coarsePointer && focusedTextInput;

      setKeyboardOpen((previous) =>
        previous === likelyKeyboardOpen ? previous : likelyKeyboardOpen
      );
      document.documentElement.classList.toggle("keyboard-open", likelyKeyboardOpen);
    };

    const scheduleCommit = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commitState();
      });
    };

    const handleFocusOut = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(scheduleCommit, 120);
    };

    commitState();

    viewport?.addEventListener("resize", scheduleCommit);
    viewport?.addEventListener("scroll", scheduleCommit);
    window.addEventListener("resize", scheduleCommit);
    window.addEventListener("orientationchange", scheduleCommit);
    window.addEventListener("focusin", scheduleCommit);
    window.addEventListener("focusout", handleFocusOut);

    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      viewport?.removeEventListener("resize", scheduleCommit);
      viewport?.removeEventListener("scroll", scheduleCommit);
      window.removeEventListener("resize", scheduleCommit);
      window.removeEventListener("orientationchange", scheduleCommit);
      window.removeEventListener("focusin", scheduleCommit);
      window.removeEventListener("focusout", handleFocusOut);
    };
  }, []);

  return { keyboardOpen };
}

function LiveConnection() {
  const { checkAuth } = useAuth();
  const [connected, setConnected] = useState(() => websocketManager.isConnected());
  const [showNotice, setShowNotice] = useState(false);

  useEffect(() => {
    const retry = () => {
      if (document.visibilityState === "visible") websocketManager.retry();
    };
    const unsubscribe = websocketManager.onConnectionChange(setConnected);
    websocketManager.connect();
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    window.addEventListener("pageshow", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
      window.removeEventListener("pageshow", retry);
      document.removeEventListener("visibilitychange", retry);
      unsubscribe();
      websocketManager.close();
      // Closing just reported the keys without an answer. No message about a session outlives sign-out.
      setTimeout(() => toast.dismiss());
    };
  }, []);

  useEffect(() => {
    if (connected) {
      setShowNotice(false);
      return;
    }
    // A refused WebSocket handshake hides the HTTP status from the browser.
    // Only a confirmed sign-out should discard the signed-in workspace.
    const notice = setTimeout(() => {
      setShowNotice(true);
      void checkAuth();
    }, 1500);
    const recheck = setInterval(() => void checkAuth(), 30_000);
    return () => {
      clearTimeout(notice);
      clearInterval(recheck);
    };
  }, [connected, checkAuth]);

  if (connected || !showNotice) return null;
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 text-sm text-amber-900 dark:text-amber-200">
      <p role="status">Live updates paused. Retrying…</p>
      <button
        type="button"
        className="min-h-11 shrink-0 font-medium underline underline-offset-4"
        onClick={() => websocketManager.retry()}
      >
        Retry now
      </button>
    </div>
  );
}

function AppShell() {
  const location = useLocation();
  const isSessionDetail = /^\/sessions\/[^/]+/.test(location.pathname);
  const { keyboardOpen } = useViewportKeyboardState();
  const mainClassName = cn(
    "min-h-0 flex-1 overflow-auto md:pb-0",
    keyboardOpen && "pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
  );

  return (
    <NotificationProvider>
      <SessionNavigationProvider>
        <SessionLaunchProvider>
          <div className="flex h-[100dvh] app-background noise">
            <Sidebar />
            <div className="flex-1 flex flex-col overflow-hidden min-w-0">
              {/* Hide header on mobile session detail — session header has its own nav */}
              <div className={isSessionDetail ? "hidden md:block" : ""}>
                <Header />
              </div>
              <LiveConnection />
              <DashboardUpdateNotice />
              <SessionStatusNotice />
              <main className={mainClassName}>
                {(location.pathname === "/" || location.pathname === "/sessions") && (
                  <div className="mx-auto max-w-6xl px-4 pt-4 empty:hidden md:px-8">
                    <SessionLaunchNotice />
                  </div>
                )}
                <ReviewDraftProvider>
                  <Routes>
                    <Route path="/" element={<DashboardPage />} />
                    <Route
                      path="/parallel"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <ParallelPage />
                        </Suspense>
                      }
                    />
                    <Route path="/sessions" element={<SessionsPage />} />
                    <Route
                      path="/sessions/:id"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <SessionDetailPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/sessions/:id/:tab"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <SessionDetailPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/analytics"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <AnalyticsPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/workflows"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <WorkflowsPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/policies"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <PoliciesPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/settings"
                      element={
                        <Suspense fallback={<PageLoading />}>
                          <SettingsPage />
                        </Suspense>
                      }
                    />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </ReviewDraftProvider>
              </main>
              <MobileNav keyboardOpen={keyboardOpen} />
            </div>
          </div>
          <SessionSwitcher />
        </SessionLaunchProvider>
      </SessionNavigationProvider>
    </NotificationProvider>
  );
}

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Router>
          <AuthGate>
            <WorkflowDraftProvider>
              <AppShell />
            </WorkflowDraftProvider>
          </AuthGate>
          <Toaster
            offset={{ top: 64 }}
            mobileOffset={{
              top: "calc(64px + env(safe-area-inset-top, 0px))",
              bottom: "calc(120px + env(safe-area-inset-bottom, 0px))",
            }}
            style={{ zIndex: 500 }}
          />
        </Router>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
