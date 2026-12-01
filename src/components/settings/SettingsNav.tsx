import {
  Brain,
  Cpu,
  Globe,
  Keyboard,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type SettingsTabId =
  | "appearance"
  | "permissions"
  | "providers"
  | "runtimes"
  | "mcp"
  | "global"
  | "memory"
  | "keybindings";

export interface SettingsTab {
  id: SettingsTabId;
  label: string;
  description: string;
  icon: LucideIcon;
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  {
    id: "appearance",
    label: "Appearance",
    description: "Fonts, accent color, icon set, and interface scale.",
    icon: SlidersHorizontal,
  },
  {
    id: "permissions",
    label: "Permissions",
    description:
      "Approval modes and allow/deny tool rules across Global, Project, and Chat scopes.",
    icon: ShieldCheck,
  },
  {
    id: "providers",
    label: "Providers",
    description:
      "Connect model providers, configure endpoints, and manage API keys stored in your OS keychain.",
    icon: Plug,
  },
  {
    id: "runtimes",
    label: "Runtimes",
    description:
      "Detect, install, and connect local agents such as Codex, Claude Code, and OpenCode.",
    icon: Cpu,
  },
  {
    id: "mcp",
    label: "MCP servers",
    description: "Shared local and remote tools for all agents, with secure browser sign-in.",
    icon: Plug,
  },
  {
    id: "global",
    label: "Global",
    description:
      "General workspace behavior, default agent runtime, and startup preferences.",
    icon: Globe,
  },
  {
    id: "memory",
    label: "Knowledge",
    description:
      "Enable global and project knowledge and choose a local embedding model.",
    icon: Brain,
  },
  {
    id: "keybindings",
    label: "Keybindings",
    description:
      "View and customize keyboard shortcuts across Ela.",
    icon: Keyboard,
  },
];

interface SettingsNavProps {
  activeTab: SettingsTabId;
  onSelectTab: (tab: SettingsTabId) => void;
}

export function SettingsNav({ activeTab, onSelectTab }: SettingsNavProps) {
  return (
    <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto pt-2 pb-4 select-none">
      {SETTINGS_TABS.map((tab) => {
        const Icon = tab.icon;
        const isSelected = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectTab(tab.id)}
            className={cn(
              "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left transition-colors",
              isSelected
                ? "bg-accent/70 text-foreground"
                : "text-foreground/75 hover:bg-accent/45 hover:text-foreground",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon className="size-3.5 shrink-0 opacity-75" />
              <span className="truncate text-xs font-medium">{tab.label}</span>
            </span>
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full bg-primary transition-all duration-150",
                isSelected ? "scale-100 opacity-100" : "scale-0 opacity-0",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
