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
import { toast } from "sonner";
import { type AuthStatus, authApi } from "@/lib/auth";
import { clearAttempt } from "@/lib/sessionAttempt";
import { clearInputDrafts } from "@/lib/terminalInputDrafts";

interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  setupRequired: boolean;
  mfaEnabled: boolean;
  mfaSetupRequired: boolean;
  onboardingPending: boolean;
  login: (
    password: string,
    totpCode?: string
  ) => Promise<{ mfaRequired?: boolean; mfaSetupRequired?: boolean }>;
  setup: (password: string) => Promise<{ mfaSetupRequired?: boolean }>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

const DEFAULT_STATUS: AuthStatus = {
  setupRequired: false,
  mfaEnabled: false,
  mfaSetupRequired: false,
  onboardingPending: false,
  authenticated: false,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isLoading, setIsLoading] = useState(true);
  const [status, setStatus] = useState<AuthStatus>(DEFAULT_STATUS);

  const revision = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const signOutTab = useCallback((next?: AuthStatus) => {
    ++revision.current;
    clearAttempt();
    clearInputDrafts();
    setStatus((current) => next ?? { ...DEFAULT_STATUS, mfaEnabled: current.mfaEnabled });
    setIsLoading(false);
  }, []);

  const checkAuth = useCallback(async () => {
    const check = ++revision.current;
    try {
      const next = await authApi.getStatus();
      if (check !== revision.current) return;
      if (next?.authenticated === false) signOutTab(next);
      else if (next?.authenticated === true) setStatus(next);
    } catch {
      // An outage must not discard a signed-in tab's in-memory review.
    } finally {
      if (check === revision.current) setIsLoading(false);
    }
  }, [signOutTab]);

  useEffect(() => {
    void checkAuth();
    let events: BroadcastChannel;
    try {
      events = new BroadcastChannel("codepiper.auth");
    } catch {
      // Tabs that block messaging will still recheck when they regain focus.
      return;
    }
    channel.current = events;
    events.onmessage = ({ data }) => {
      if (data === "signed-out") signOutTab();
    };
    return () => {
      channel.current = null;
      events.close();
    };
  }, [checkAuth, signOutTab]);

  useEffect(() => {
    if (!status.authenticated) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") void checkAuth();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [status.authenticated, checkAuth]);

  const login = useCallback(
    async (password: string, totpCode?: string) => {
      try {
        await authApi.login(password, totpCode);
        await checkAuth();
        return {};
      } catch (error: any) {
        if (error.mfaSetupRequired) {
          setStatus((current) => ({
            ...current,
            setupRequired: false,
            mfaSetupRequired: true,
            onboardingPending: true,
            authenticated: false,
          }));
          return { mfaSetupRequired: true };
        }
        if (error.mfaRequired) {
          return { mfaRequired: true };
        }
        throw error;
      }
    },
    [checkAuth]
  );

  const setup = useCallback(
    async (password: string) => {
      const result = await authApi.setup(password);
      if (result.mfaSetupRequired) {
        setStatus({
          setupRequired: false,
          mfaEnabled: false,
          mfaSetupRequired: true,
          onboardingPending: true,
          authenticated: false,
        });
        return { mfaSetupRequired: true };
      }
      await checkAuth();
      return {};
    },
    [checkAuth]
  );

  const logout = useCallback(async () => {
    try {
      const result = await authApi.logout();
      if (!result.ok) throw new Error("Logout failed");
    } catch {
      toast.error("Couldn’t confirm sign-out. Check the connection and try again.");
      await checkAuth();
      return;
    }
    signOutTab();
    try {
      channel.current?.postMessage("signed-out");
    } catch {
      // The server has already signed out this browser.
    }
  }, [checkAuth, signOutTab]);

  const value = useMemo<AuthState>(
    () => ({
      isAuthenticated: status.authenticated,
      isLoading,
      setupRequired: status.setupRequired,
      mfaEnabled: status.mfaEnabled,
      mfaSetupRequired: status.mfaSetupRequired ?? false,
      onboardingPending: status.onboardingPending ?? false,
      login,
      setup,
      logout,
      checkAuth,
    }),
    [status, isLoading, login, setup, logout, checkAuth]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
