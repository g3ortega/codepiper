import { Check, Ellipsis, Monitor, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useNotifications } from "@/contexts/NotificationContext";
import { useTheme } from "@/contexts/ThemeContext";
import { buildSessionDisplayNameMap, getSessionDisplayName } from "@/lib/sessionPresentation";
import { useSessions } from "../../lib/hooks/useSessions";
import { cn, isActiveSession, needsAttention } from "../../lib/utils";
import { CreateSessionDialog } from "../sessions/CreateSessionDialog";
import { type NavigationItem, navigation } from "./navigation";

const morePages = [navigation.analytics, navigation.workflows, navigation.settings];

const tabClass =
  "relative flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg text-[clamp(11px,0.6875rem,4.25vw)] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const selectedClass =
  "text-primary before:absolute before:top-0 before:h-0.5 before:w-5 before:rounded-full before:bg-primary";

function MobileLink({ item, count = 0 }: { item: NavigationItem; count?: number }) {
  const name = item === navigation.dashboard ? "Home" : item.name;
  return (
    <NavLink
      to={item.href}
      end={item.href === "/"}
      aria-label={name}
      className={({ isActive }) =>
        cn(tabClass, isActive ? selectedClass : "text-muted-foreground active:text-foreground")
      }
    >
      <span className="relative">
        <item.icon className="h-5 w-5" aria-hidden="true" />
        {count > 0 && (
          <span className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-cyan-500 px-1 text-[9px] font-bold leading-none text-cyan-950">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </span>
      {name}
    </NavLink>
  );
}

function MoreMenu() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const current = morePages.find((page) => page.href === pathname);

  // The menu is portalled outside the mobile bar, so the desktop breakpoint must close it.
  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 48rem)");
    const close = () => setOpen(false);
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, [open]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        className={cn(
          tabClass,
          current ? selectedClass : "text-muted-foreground",
          open && "text-primary"
        )}
      >
        <Ellipsis className="h-5 w-5" aria-hidden="true" />
        More
        {current && <span className="sr-only">Current page: {current.name}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="w-[min(13rem,calc(100vw-24px))] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto rounded-xl p-[6px] shadow-xl"
      >
        {morePages.map((page) => (
          <DropdownMenuItem
            key={page.href}
            asChild
            className="min-h-[48px] gap-[10px] rounded-lg px-[12px]"
          >
            <NavLink to={page.href}>
              <page.icon className="size-[20px] shrink-0" aria-hidden="true" />
              {page.name}
              {page === current && (
                <Check className="ml-auto size-[16px] shrink-0 text-primary" aria-hidden="true" />
              )}
            </NavLink>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface MobileNavProps {
  keyboardOpen?: boolean;
}

export function MobileNav({ keyboardOpen = false }: MobileNavProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme } = useTheme();
  const currentSessionId = location.pathname.match(/^\/sessions\/([^/]+)/)?.[1];
  const { sessions } = useSessions();
  const { counts } = useNotifications();

  const recentActive = useMemo(() => {
    return sessions
      .filter(isActiveSession)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 5);
  }, [sessions]);
  const sessionDisplayNames = useMemo(() => buildSessionDisplayNameMap(sessions), [sessions]);

  const activeCount = recentActive.length;
  const sessionBadgeCount = counts.totalUnread > 0 ? counts.totalUnread : activeCount;
  const navSurfaceClass =
    theme.mode === "dark" ? "bg-card/95 backdrop-blur-xl" : "bg-card border-border/90";

  return (
    <nav
      aria-label="Primary"
      inert={keyboardOpen}
      className={cn(
        "md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-border pb-safe transition-transform duration-200 ease-out",
        navSurfaceClass,
        keyboardOpen
          ? "translate-y-[calc(100%+1.5rem)] opacity-0 pointer-events-none"
          : "translate-y-0 opacity-100"
      )}
    >
      {/* Active session switcher strip */}
      {recentActive.length > 0 && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/[0.03] border-b border-emerald-500/10 overflow-x-auto scrollbar-none">
          {recentActive.map((s) => {
            const displayName = getSessionDisplayName(s, sessionDisplayNames);
            const isAttention = needsAttention(s);
            const isViewing = currentSessionId === s.id;
            const unreadCount = counts.bySession[s.id] ?? 0;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => navigate(`/sessions/${s.id}`)}
                className={cn(
                  "flex items-center gap-1.5 shrink-0 min-h-[28px] px-2.5 rounded-full border active:scale-95 transition-all",
                  isViewing
                    ? "bg-emerald-500/15 border-emerald-400/30 shadow-[0_0_8px_rgba(16,185,129,0.15)]"
                    : "bg-card/60 border-border/40"
                )}
              >
                <Monitor
                  className={cn(
                    "h-3 w-3 shrink-0",
                    isAttention
                      ? "text-amber-400 drop-shadow-[0_0_3px_rgba(251,191,36,0.6)]"
                      : "text-emerald-400 drop-shadow-[0_0_3px_rgba(16,185,129,0.5)]",
                    isAttention && "pulse-live"
                  )}
                />
                {unreadCount > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-amber-950 shadow-[0_0_8px_rgba(245,158,11,0.4)]">
                    {unreadCount > 99 ? "99+" : unreadCount}
                  </span>
                )}
                <span
                  className={cn(
                    "text-[10px] font-medium max-w-[72px] truncate",
                    isViewing ? "text-emerald-300" : "text-muted-foreground"
                  )}
                >
                  {displayName}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="grid h-14 grid-cols-5 items-center px-1">
        <MobileLink item={navigation.dashboard} />
        <MobileLink item={navigation.sessions} count={sessionBadgeCount} />
        <CreateSessionDialog>
          <button
            type="button"
            aria-label="New Session"
            className="flex size-[44px] items-center justify-center justify-self-center rounded-2xl bg-gradient-to-br from-cyan-500 to-violet-600 text-white shadow-lg shadow-cyan-500/25 transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-95"
          >
            <Plus className="size-5 max-h-[28px] max-w-[28px]" aria-hidden="true" />
          </button>
        </CreateSessionDialog>
        <MobileLink item={navigation.policies} />
        {!keyboardOpen && <MoreMenu />}
      </div>
    </nav>
  );
}
