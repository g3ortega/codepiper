import { isWaiting } from "@codepiper/core/src/sessionLibrary";
import { Check, Ellipsis, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { ProviderLogo } from "@/components/sessions/ProviderLogo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useNotifications } from "@/contexts/NotificationContext";
import { useTheme } from "@/contexts/ThemeContext";
import { getProviderInfo } from "@/lib/providerCapabilities";
import { cn } from "../../lib/utils";
import { CreateSessionDialog } from "../sessions/CreateSessionDialog";
import { type NavigationItem, navigation } from "./navigation";
import { useSessionNavigation } from "./SessionNavigation";
import { SessionSwitcherButton } from "./SessionSwitcher";
import { sessionLabel, sessionPath } from "./sessionOrder";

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
  const { live, showSwitcher } = useSessionNavigation();
  const trigger = useRef<HTMLButtonElement>(null);
  const switching = useRef(false);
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
        ref={trigger}
        data-switcher-trigger={live.length ? undefined : ""}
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
        onCloseAutoFocus={(event) => {
          if (switching.current) {
            switching.current = false;
            event.preventDefault();
            showSwitcher(trigger.current);
          }
        }}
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
        {!live.length && (
          <DropdownMenuItem
            className="min-h-[48px] gap-[10px] rounded-lg px-[12px]"
            onSelect={() => {
              switching.current = true;
            }}
          >
            <Search className="size-[20px] shrink-0" aria-hidden="true" />
            Switch sessions
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface MobileNavProps {
  keyboardOpen?: boolean;
}

export function MobileNav({ keyboardOpen = false }: MobileNavProps) {
  const { theme } = useTheme();
  const { currentId, live, names } = useSessionNavigation();
  const { counts } = useNotifications();
  const recentActive = live.slice(0, 5);
  const sessionBadgeCount = counts.totalUnread > 0 ? counts.totalUnread : live.length;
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
      {recentActive.length > 0 && (
        <div className="flex items-center gap-[8px] border-b bg-emerald-500/[0.03] px-[8px] py-[4px]">
          <SessionSwitcherButton mobile />
          <div className="flex min-w-0 items-center gap-[6px] overflow-x-auto scrollbar-none">
            {recentActive.map((s) => {
              const displayName = names.get(s.id);
              const isAttention = isWaiting(s);
              const isViewing = currentId === s.id;
              const unreadCount = counts.bySession[s.id] ?? 0;
              return (
                <NavLink
                  key={s.id}
                  to={sessionPath(s)}
                  aria-label={`${displayName} · ${getProviderInfo(s.provider).label} · ${sessionLabel(s)}${unreadCount ? ` · ${unreadCount} unread` : ""}`}
                  className={cn(
                    "flex items-center gap-1.5 shrink-0 min-h-[44px] px-2.5 rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring border active:scale-95 transition-all",
                    isViewing
                      ? "bg-emerald-500/15 border-emerald-400/30 shadow-[0_0_8px_rgba(16,185,129,0.15)]"
                      : "bg-card/60 border-border/40"
                  )}
                >
                  <span className="relative">
                    <ProviderLogo provider={s.provider} size={16} />
                    {isAttention && (
                      <span
                        aria-hidden
                        className="absolute -bottom-1 -left-1 size-2 rounded-full bg-amber-500 ring-2 ring-card"
                      />
                    )}
                  </span>
                  {unreadCount > 0 && (
                    <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-amber-950 shadow-[0_0_8px_rgba(245,158,11,0.4)]">
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                  <span
                    className={cn(
                      "text-xs font-medium max-w-[104px] truncate",
                      isViewing ? "text-foreground" : "text-muted-foreground"
                    )}
                  >
                    {displayName}
                  </span>
                </NavLink>
              );
            })}
          </div>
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
