import type { SessionListQuery } from "@codepiper/core/src/sessionLibrary";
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
import { useLocation, useMatch } from "react-router-dom";
import { useSessions } from "@/lib/hooks/useSessions";
import { buildSessionDisplayNameMap } from "@/lib/sessionPresentation";
import {
  nextWaiting,
  orderLiveSessions,
  PREFERENCES_KEY,
  parsePreferences,
  pinSession,
  type SessionPreferences,
  visitSession,
} from "./sessionOrder";

function readPreferences() {
  try {
    return parsePreferences(localStorage.getItem(PREFERENCES_KEY));
  } catch {
    return parsePreferences(null);
  }
}

function usePreferences(currentId?: string) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [temporary, setTemporary] = useState(false);
  const latest = useRef(preferences);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== PREFERENCES_KEY && event.key !== null) return;
      latest.current = readPreferences();
      setPreferences(latest.current);
      setTemporary(false);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const change = useCallback((next: SessionPreferences) => {
    if (latest.current === next) return;
    latest.current = next;
    setPreferences(next);
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }, []);

  useEffect(() => {
    if (currentId) change(visitSession(latest.current, currentId));
  }, [currentId, change]);

  const togglePin = useCallback(
    (id: string) => {
      change(pinSession(latest.current, id));
    },
    [change]
  );

  return { preferences, togglePin, temporary };
}

function useNavigationModel() {
  const feed = useSessions();
  const { sessions } = feed;
  const route = useMatch("/sessions/:id/*");
  const currentId = route?.params.id;
  const tab = route?.params["*"];
  const { key } = useLocation();
  const [open, setOpen] = useState(false);
  // Keep project paths and search terms out of browser storage and URLs.
  const libraryVisit = useRef<{
    key: string;
    query: SessionListQuery;
    page: number;
    id?: string;
  } | null>(null);
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  const openedAt = useRef(key);
  const showSwitcher = useCallback(
    (element: HTMLElement | null) => {
      openedAt.current = key;
      opener.current = element;
      setOpen(true);
    },
    [key]
  );
  useEffect(() => {
    if (openedAt.current === key) return;
    opener.current = undefined;
    setOpen(false);
  }, [key]);

  const names = useMemo(() => buildSessionDisplayNameMap(sessions), [sessions]);
  // Remember only daemon-issued IDs of real sessions. A URL alone isn't a visit.
  const { preferences, togglePin, temporary } = usePreferences(
    currentId && names.has(currentId) ? currentId : undefined
  );
  const order = useMemo(() => orderLiveSessions(sessions, preferences), [sessions, preferences]);

  return {
    ...feed,
    names,
    libraryVisit,
    currentId,
    ...order,
    togglePin,
    temporary,
    next: nextWaiting(order.waiting, !tab || tab === "terminal" ? currentId : undefined),
    open,
    setOpen,
    opener,
    showSwitcher,
  };
}

const NavigationContext = createContext<ReturnType<typeof useNavigationModel> | null>(null);

export function SessionNavigationProvider({ children }: { children: ReactNode }) {
  const value = useNavigationModel();
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useSessionNavigation() {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error("Session navigation requires SessionNavigationProvider");
  return navigation;
}

// Only an explicit link from the library can pass its filters to a new run.
export function useInitialLibraryVisit(destination: "sessions" | "parallel" = "sessions") {
  const location = useLocation();
  const key = destination === "parallel" ? location.state?.fromSessions : location.key;
  const { libraryVisit } = useSessionNavigation();
  const [visit] = useState(() =>
    key && libraryVisit.current?.key === key ? libraryVisit.current : null
  );
  return visit;
}
