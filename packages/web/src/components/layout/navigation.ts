import { BarChart3, GitBranch, LayoutDashboard, Monitor, Settings, Shield } from "lucide-react";

export const navigation = {
  dashboard: { name: "Dashboard", href: "/", icon: LayoutDashboard },
  sessions: { name: "Sessions", href: "/sessions", icon: Monitor },
  analytics: { name: "Analytics", href: "/analytics", icon: BarChart3 },
  workflows: { name: "Workflows", href: "/workflows", icon: GitBranch },
  policies: { name: "Policies", href: "/policies", icon: Shield },
  settings: { name: "Settings", href: "/settings", icon: Settings },
} as const;

export type NavigationItem = (typeof navigation)[keyof typeof navigation];
