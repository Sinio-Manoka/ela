import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  Cpu,
  FolderOpen,
  GitBranch,
  Layers,
  Orbit,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type RailIconKey =
  | "workspaces"
  | "knowledge"
  | "git"
  | "agents"
  | "settings";

export type IconPackId = "nothing-dot" | "minimal" | "duotone";

export interface RailIconProps {
  className?: string;
}

export interface IconPack {
  id: IconPackId;
  name: string;
  description: string;
  icons: Record<RailIconKey, ComponentType<RailIconProps>>;
}

const ICON_PACK_KEY = "ela:icon-pack:v1";

/* ---------- Nothing OS Dot-Matrix SVG Icons ---------- */

function DotWorkspaces({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number]> = [
    // Folder tab
    [4, 5],
    [7.5, 5],
    // Top edge
    [4, 8.5],
    [7.5, 8.5],
    [11, 8.5],
    [14.5, 8.5],
    [18, 8.5],
    [20, 8.5],
    // Left & right walls
    [4, 12],
    [20, 12],
    [4, 15.5],
    [20, 15.5],
    // Bottom edge
    [4, 19],
    [7.5, 19],
    [11, 19],
    [14.5, 19],
    [18, 19],
    [20, 19],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.15} />
      ))}
    </svg>
  );
}

function DotKnowledge({ className }: RailIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {/* Center hub */}
      <circle cx={12} cy={12} r={1.65} />
      {/* Cardinal nodes */}
      <circle cx={12} cy={4} r={1.35} />
      <circle cx={20} cy={12} r={1.35} />
      <circle cx={12} cy={20} r={1.35} />
      <circle cx={4} cy={12} r={1.35} />
      {/* Connectors */}
      <circle cx={12} cy={8} r={0.9} opacity={0.75} />
      <circle cx={16} cy={12} r={0.9} opacity={0.75} />
      <circle cx={12} cy={16} r={0.9} opacity={0.75} />
      <circle cx={8} cy={12} r={0.9} opacity={0.75} />
      {/* Diagonal satellites */}
      <circle cx={6.5} cy={6.5} r={1.1} opacity={0.85} />
      <circle cx={17.5} cy={17.5} r={1.1} opacity={0.85} />
    </svg>
  );
}

function DotGit({ className }: RailIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {/* Main trunk endpoints */}
      <circle cx={7} cy={5} r={1.6} />
      <circle cx={7} cy={19} r={1.6} />
      {/* Trunk stem */}
      <circle cx={7} cy={8.5} r={1.05} />
      <circle cx={7} cy={12} r={1.05} />
      <circle cx={7} cy={15.5} r={1.05} />
      {/* Branch endpoint */}
      <circle cx={17} cy={7} r={1.6} />
      {/* Branch curve */}
      <circle cx={17} cy={10.5} r={1.05} />
      <circle cx={14.5} cy={13.5} r={1.05} />
      <circle cx={10.8} cy={15} r={1.05} />
    </svg>
  );
}

function DotAgents({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number, number]> = [
    [12, 12, 1.5],
    [12, 4, 1.2],
    [12, 8, 1.15],
    [12, 16, 1.15],
    [12, 20, 1.2],
    [4, 12, 1.2],
    [8, 12, 1.15],
    [16, 12, 1.15],
    [20, 12, 1.2],
    [8.5, 8.5, 1.0],
    [15.5, 8.5, 1.0],
    [8.5, 15.5, 1.0],
    [15.5, 15.5, 1.0],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy, r], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={r} />
      ))}
    </svg>
  );
}

function DotSettings({ className }: RailIconProps) {
  const ring: ReadonlyArray<[number, number]> = [
    [12, 4],
    [17.65, 6.35],
    [20, 12],
    [17.65, 17.65],
    [12, 20],
    [6.35, 17.65],
    [4, 12],
    [6.35, 6.35],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <circle cx={12} cy={12} r={1.8} />
      {ring.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.25} />
      ))}
    </svg>
  );
}

/* ---------- Duotone Wrappers ---------- */

function duotone(Icon: ComponentType<{ className?: string }>) {
  return function DuotoneIcon({ className }: RailIconProps) {
    return (
      <Icon
        className={cn(
          "[&_*]:fill-current/15 stroke-[1.75]",
          className,
        )}
      />
    );
  };
}

export const ICON_PACKS: readonly IconPack[] = [
  {
    id: "nothing-dot",
    name: "Nothing Dot",
    description: "Dot-matrix geometric icons",
    icons: {
      workspaces: DotWorkspaces,
      knowledge: DotKnowledge,
      git: DotGit,
      agents: DotAgents,
      settings: DotSettings,
    },
  },
  {
    id: "minimal",
    name: "Minimal Line",
    description: "Sharp monochrome outlines",
    icons: {
      workspaces: Layers,
      knowledge: Orbit,
      git: GitBranch,
      agents: Cpu,
      settings: SlidersHorizontal,
    },
  },
  {
    id: "duotone",
    name: "Duotone",
    description: "Soft tinted fill with crisp strokes",
    icons: {
      workspaces: duotone(FolderOpen),
      knowledge: duotone(Orbit),
      git: duotone(GitBranch),
      agents: duotone(Sparkles),
      settings: duotone(Settings),
    },
  },
];

function loadIconPackId(): IconPackId {
  try {
    const saved = localStorage.getItem(ICON_PACK_KEY) as IconPackId | null;
    if (saved && ICON_PACKS.some((pack) => pack.id === saved)) {
      return saved;
    }
  } catch {
    // Ignore storage errors.
  }
  return "nothing-dot";
}

interface IconPackContextValue {
  pack: IconPack;
  packs: readonly IconPack[];
  selectPack: (id: IconPackId) => void;
}

const IconPackContext = createContext<IconPackContextValue | null>(null);

export function IconPackProvider({ children }: { children: ReactNode }) {
  const [packId, setPackId] = useState<IconPackId>(loadIconPackId);

  const pack = useMemo(
    () => ICON_PACKS.find((p) => p.id === packId) ?? ICON_PACKS[0],
    [packId],
  );

  useEffect(() => {
    try {
      localStorage.setItem(ICON_PACK_KEY, pack.id);
    } catch {
      // Ignore storage errors.
    }
  }, [pack.id]);

  const selectPack = useCallback((id: IconPackId) => {
    setPackId(id);
  }, []);

  const value = useMemo(
    () => ({ pack, packs: ICON_PACKS, selectPack }),
    [pack, selectPack],
  );

  return (
    <IconPackContext.Provider value={value}>
      {children}
    </IconPackContext.Provider>
  );
}

export function useIconPack(): IconPackContextValue {
  const ctx = useContext(IconPackContext);
  if (!ctx) {
    throw new Error("useIconPack must be used within an IconPackProvider.");
  }
  return ctx;
}
