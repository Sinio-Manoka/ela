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
  Archive,
  Binary,
  Cog,
  Compass,
  Cpu,
  Folder,
  FolderClosed,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  GitPullRequest,
  Layers,
  MessageCircle,
  MessageSquare,
  Orbit,
  Palette,
  PanelLeft,
  Pencil,
  Plus,
  Settings,
  Settings2,
  Share2,
  SlidersHorizontal,
  Sparkles,
  SquareCode,
  Terminal,
  Trash2,
  Wrench,
  Zap,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { recentThemeIds, recordRecentTheme } from "@/lib/recent-themes";

export type RailIconKey =
  | "workspaces"
  | "knowledge"
  | "git"
  | "agents"
  | "settings"
  | "sidebarToggle"
  | "themes"
  | "folder"
  | "folderPlus"
  | "chat"
  | "chatPlus"
  | "trash"
  | "pencil"
  | "archive";

export type IconPackId =
  | "nothing-dot"
  | "minimal"
  | "duotone"
  | "bold-geo"
  | "solid"
  | "cyber-mono";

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
const RECENT_ICON_PACKS_KEY = "ela:icon-pack-recent:v1";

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

function DotSidebarToggle({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number]> = [
    // Top border
    [4, 5],
    [8, 5],
    [12, 5],
    [16, 5],
    [20, 5],
    // Bottom border
    [4, 19],
    [8, 19],
    [12, 19],
    [16, 19],
    [20, 19],
    // Left edge
    [4, 8.5],
    [4, 12],
    [4, 15.5],
    // Inner sidebar divider
    [9, 8.5],
    [9, 12],
    [9, 15.5],
    // Right edge
    [20, 8.5],
    [20, 12],
    [20, 15.5],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.15} />
      ))}
    </svg>
  );
}

function DotThemes({ className }: RailIconProps) {
  // Dot-matrix half-filled contrast circle (universal theme / appearance glyph)
  const ring: ReadonlyArray<[number, number]> = [
    [12, 4],
    [16, 5.1],
    [18.9, 8],
    [20, 12],
    [18.9, 16],
    [16, 18.9],
    [12, 20],
    [8, 18.9],
    [5.1, 16],
    [4, 12],
    [5.1, 8],
    [8, 5.1],
  ];
  const halfFill: ReadonlyArray<[number, number]> = [
    [12, 8],
    [12, 12],
    [12, 16],
    [15.5, 9.5],
    [15.5, 14.5],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {ring.map(([cx, cy], idx) => (
        <circle key={`r-${idx}`} cx={cx} cy={cy} r={1.1} />
      ))}
      {halfFill.map(([cx, cy], idx) => (
        <circle key={`f-${idx}`} cx={cx} cy={cy} r={1.15} />
      ))}
    </svg>
  );
}

function DotFolderPlus({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number]> = [
    // Folder outline
    [4, 5],
    [7.5, 5],
    [4, 8.5],
    [7.5, 8.5],
    [11, 8.5],
    [14.5, 8.5],
    [18, 8.5],
    [20, 8.5],
    [4, 12],
    [20, 12],
    [4, 15.5],
    [20, 15.5],
    [4, 19],
    [7.5, 19],
    [11, 19],
    [14.5, 19],
    [18, 19],
    [20, 19],
    // Inner plus
    [12, 11.75],
    [12, 13.75],
    [12, 15.75],
    [10, 13.75],
    [14, 13.75],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.05} />
      ))}
    </svg>
  );
}

function DotChat({ className }: RailIconProps) {
  // Clean minimal dot-matrix message bubble
  const dots: ReadonlyArray<[number, number]> = [
    // Top row
    [6, 6],
    [10, 6],
    [14, 6],
    [18, 6],
    // Middle sides
    [4.5, 10],
    [19.5, 10],
    [4.5, 14],
    [19.5, 14],
    // Bottom row
    [6, 17.5],
    [10, 17.5],
    [14, 17.5],
    [18, 17.5],
    // Center subtle message dots
    [9, 12],
    [12, 12],
    [15, 12],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.1} />
      ))}
    </svg>
  );
}

function DotChatPlus({ className }: RailIconProps) {
  // Crisp Nothing OS dot-matrix plus sign
  const dots: ReadonlyArray<[number, number]> = [
    [12, 5],
    [12, 8.5],
    [12, 12],
    [12, 15.5],
    [12, 19],
    [5, 12],
    [8.5, 12],
    [15.5, 12],
    [19, 12],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.25} />
      ))}
    </svg>
  );
}

function DotPencil({ className }: RailIconProps) {
  // Crisp diagonal dot-matrix pencil
  const dots: ReadonlyArray<[number, number, number]> = [
    // Tip
    [4.5, 19.5, 1.05],
    [5.2, 16.3, 1.05],
    [7.7, 18.8, 1.05],
    // Shaft edges
    [7.8, 13.7, 1.1],
    [10.3, 16.2, 1.1],
    [10.4, 11.1, 1.1],
    [12.9, 13.6, 1.1],
    [13, 8.5, 1.1],
    [15.5, 11, 1.1],
    // Cap / eraser
    [15.6, 5.9, 1.15],
    [18.1, 8.4, 1.15],
    [18.2, 5.8, 1.15],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy, r], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={r} />
      ))}
    </svg>
  );
}

function DotArchive({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number]> = [
    // Lid
    [4, 6],
    [7.2, 6],
    [10.4, 6],
    [13.6, 6],
    [16.8, 6],
    [20, 6],
    [4, 9.2],
    [20, 9.2],
    // Box walls
    [5.5, 12.5],
    [18.5, 12.5],
    [5.5, 15.8],
    [18.5, 15.8],
    // Bottom
    [5.5, 19],
    [8.8, 19],
    [12, 19],
    [15.2, 19],
    [18.5, 19],
    // Handle slit
    [10.2, 13.5],
    [13.8, 13.5],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.08} />
      ))}
    </svg>
  );
}

function DotTrash({ className }: RailIconProps) {
  const dots: ReadonlyArray<[number, number]> = [
    // Handle
    [10.2, 4.5],
    [13.8, 4.5],
    // Lid
    [5, 7.5],
    [8.5, 7.5],
    [12, 7.5],
    [15.5, 7.5],
    [19, 7.5],
    // Can walls
    [7, 11],
    [17, 11],
    [7, 14.5],
    [17, 14.5],
    [7.5, 18],
    [16.5, 18],
    // Bottom
    [10.5, 19.5],
    [13.5, 19.5],
    // Inner ribs
    [10.5, 11.5],
    [10.5, 15],
    [13.5, 11.5],
    [13.5, 15],
  ];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      {dots.map(([cx, cy], idx) => (
        <circle key={idx} cx={cx} cy={cy} r={1.05} />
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

function bold(Icon: ComponentType<{ className?: string }>) {
  return function BoldIcon({ className }: RailIconProps) {
    return <Icon className={cn("stroke-[2.25]", className)} />;
  };
}

function solid(Icon: ComponentType<{ className?: string }>) {
  return function SolidIcon({ className }: RailIconProps) {
    return (
      <Icon
        className={cn("[&_*]:fill-current/35 stroke-[2]", className)}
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
      sidebarToggle: DotSidebarToggle,
      themes: DotThemes,
      folder: DotWorkspaces,
      folderPlus: DotFolderPlus,
      chat: DotChat,
      chatPlus: DotChatPlus,
      trash: DotTrash,
      pencil: DotPencil,
      archive: DotArchive,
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
      sidebarToggle: PanelLeft,
      themes: Palette,
      folder: FolderClosed,
      folderPlus: FolderPlus,
      chat: MessageCircle,
      chatPlus: Plus,
      trash: Trash2,
      pencil: Pencil,
      archive: Archive,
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
      sidebarToggle: duotone(PanelLeft),
      themes: duotone(Palette),
      folder: duotone(FolderClosed),
      folderPlus: duotone(FolderPlus),
      chat: duotone(MessageCircle),
      chatPlus: Plus,
      trash: duotone(Trash2),
      pencil: duotone(Pencil),
      archive: duotone(Archive),
    },
  },
  {
    id: "bold-geo",
    name: "Bold Geometric",
    description: "Heavy strokes for high legibility",
    icons: {
      workspaces: bold(FolderKanban),
      knowledge: bold(Share2),
      git: bold(GitFork),
      agents: bold(Terminal),
      settings: bold(Cog),
      sidebarToggle: bold(PanelLeft),
      themes: bold(Palette),
      folder: bold(FolderClosed),
      folderPlus: bold(FolderPlus),
      chat: bold(MessageCircle),
      chatPlus: bold(Plus),
      trash: bold(Trash2),
      pencil: bold(Pencil),
      archive: bold(Archive),
    },
  },
  {
    id: "solid",
    name: "Solid Tone",
    description: "Filled high-contrast silhouettes",
    icons: {
      workspaces: solid(Folder),
      knowledge: solid(Compass),
      git: solid(GitCommitHorizontal),
      agents: solid(Zap),
      settings: solid(Settings2),
      sidebarToggle: solid(PanelLeft),
      themes: solid(Palette),
      folder: solid(FolderClosed),
      folderPlus: solid(FolderPlus),
      chat: solid(MessageCircle),
      chatPlus: bold(Plus),
      trash: solid(Trash2),
      pencil: solid(Pencil),
      archive: solid(Archive),
    },
  },
  {
    id: "cyber-mono",
    name: "Cyber Mono",
    description: "Technical code-focused glyphs",
    icons: {
      workspaces: SquareCode,
      knowledge: Binary,
      git: GitPullRequest,
      agents: Cpu,
      settings: Wrench,
      sidebarToggle: PanelLeft,
      themes: Palette,
      folder: FolderOpen,
      folderPlus: FolderPlus,
      chat: MessageSquare,
      chatPlus: Plus,
      trash: Trash2,
      pencil: Pencil,
      archive: Archive,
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

function loadRecentIconPacks(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_ICON_PACKS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

interface IconPackContextValue {
  pack: IconPack;
  activePack: IconPack;
  packs: readonly IconPack[];
  recentPacks: IconPack[];
  selectPack: (id: IconPackId) => void;
  previewPack: (id: IconPackId | null) => void;
}

const IconPackContext = createContext<IconPackContextValue | null>(null);

export function IconPackProvider({ children }: { children: ReactNode }) {
  const [packId, setPackId] = useState<IconPackId>(loadIconPackId);
  const [previewId, setPreviewId] = useState<IconPackId | null>(null);
  const [recentIds, setRecentIds] = useState(() =>
    recordRecentTheme(loadRecentIconPacks(), loadIconPackId()),
  );

  const activePack = useMemo(
    () => ICON_PACKS.find((p) => p.id === packId) ?? ICON_PACKS[0],
    [packId],
  );
  const pack = ICON_PACKS.find((item) => item.id === previewId) ?? activePack;
  const recentPacks = useMemo(() => {
    const ids = recentThemeIds(ICON_PACKS.map((item) => item.id), activePack.id, recentIds);
    return ids.flatMap((id) => {
      const item = ICON_PACKS.find((candidate) => candidate.id === id);
      return item ? [item] : [];
    });
  }, [activePack.id, recentIds]);

  useEffect(() => {
    try {
      localStorage.setItem(ICON_PACK_KEY, activePack.id);
    } catch {
      // Ignore storage errors.
    }
  }, [activePack.id]);

  useEffect(() => {
    try {
      localStorage.setItem(RECENT_ICON_PACKS_KEY, JSON.stringify(recentIds));
    } catch {
      // Ignore storage errors.
    }
  }, [recentIds]);

  const selectPack = useCallback((id: IconPackId) => {
    setPreviewId(null);
    setPackId(id);
    setRecentIds((previous) => recordRecentTheme(previous, id));
  }, []);

  const value = useMemo(
    () => ({ pack, activePack, packs: ICON_PACKS, recentPacks, selectPack, previewPack: setPreviewId }),
    [pack, activePack, recentPacks, selectPack],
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
