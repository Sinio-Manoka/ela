import type { ComponentType } from "react";
import {
  AppWindow,
  AppWindowMac,
  Archive,
  ArchiveRestore,
  Atom,
  Binary,
  Blocks,
  Bookmark,
  BookOpen,
  Bot,
  BotMessageSquare,
  Boxes,
  Brain,
  BrainCircuit,
  CirclePlus,
  CircuitBoard,
  Cog,
  Columns2,
  Compass,
  Contrast,
  Cpu,
  Database,
  Droplet,
  Droplets,
  Edit2,
  Edit3,
  Eraser,
  Feather,
  FolderClosed,
  FolderCode,
  FolderDot,
  FolderGit2,
  FolderHeart,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  FolderRoot,
  FolderSync,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitFork,
  GitGraph,
  GitMerge,
  GitPullRequest,
  Hammer,
  HardDrive,
  Inbox,
  Layers,
  LayoutGrid,
  LayoutPanelLeft,
  Library,
  MessageCircle,
  MessageCircleCode,
  MessageCircleMore,
  MessageSquare,
  MessageSquareCode,
  MessageSquareHeart,
  MessageSquareMore,
  MessageSquareText,
  MessagesSquare,
  Microchip,
  Moon,
  Network,
  Nut,
  Orbit,
  Package2,
  PaintBucket,
  Paintbrush,
  Palette,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Pen,
  Pencil,
  PencilLine,
  PenLine,
  Plus,
  Radar,
  Scissors,
  Settings,
  Settings2,
  Share2,
  Sidebar,
  Sliders,
  SlidersHorizontal,
  Sparkle,
  Sparkles,
  SplitSquareHorizontal,
  SquareCode,
  SquarePlus,
  SquareTerminal,
  Sun,
  SwatchBook,
  Telescope,
  Terminal,
  Trash,
  Trash2,
  WandSparkles,
  Waypoints,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";

import { cn } from "@/lib/utils";
import type { IconPack, RailIconKey, RailIconProps } from "./icon-packs";

type IconComponent = ComponentType<{ className?: string }>;
type IconSetMap = Record<RailIconKey, IconComponent>;

function styledIcon(Icon: IconComponent, extraClass: string) {
  return function StyledRailIcon({ className }: RailIconProps) {
    return <Icon className={cn(extraClass, className)} />;
  };
}

function styledSet(base: IconSetMap, extraClass: string): IconSetMap {
  return {
    workspaces: styledIcon(base.workspaces, extraClass),
    knowledge: styledIcon(base.knowledge, extraClass),
    git: styledIcon(base.git, extraClass),
    agents: styledIcon(base.agents, extraClass),
    settings: styledIcon(base.settings, extraClass),
    sidebarToggle: styledIcon(base.sidebarToggle, extraClass),
    themes: styledIcon(base.themes, extraClass),
    folder: styledIcon(base.folder, extraClass),
    folderPlus: styledIcon(base.folderPlus, extraClass),
    chat: styledIcon(base.chat, extraClass),
    chatPlus: styledIcon(base.chatPlus, extraClass),
    trash: styledIcon(base.trash, extraClass),
    pencil: styledIcon(base.pencil, extraClass),
    archive: styledIcon(base.archive, extraClass),
  };
}

/* ---------- Custom Geometric Matrix SVG Variants (4 packs) ---------- */

type MatrixPoint = readonly [number, number, number?, number?];
type MatrixShape = "pixel" | "micro" | "diamond" | "ring";

const MATRIX_GLYPHS: Record<RailIconKey, readonly MatrixPoint[]> = {
  workspaces: [
    [4, 5], [7.5, 5],
    [4, 8.5], [7.5, 8.5], [11, 8.5], [14.5, 8.5], [18, 8.5], [20, 8.5],
    [4, 12], [20, 12], [4, 15.5], [20, 15.5],
    [4, 19], [7.5, 19], [11, 19], [14.5, 19], [18, 19], [20, 19],
  ],
  knowledge: [
    [12, 12, 1.5], [12, 4, 1.3], [20, 12, 1.3], [12, 20, 1.3], [4, 12, 1.3],
    [12, 8, 0.9, 0.75], [16, 12, 0.9, 0.75], [12, 16, 0.9, 0.75], [8, 12, 0.9, 0.75],
    [6.5, 6.5, 1.05, 0.85], [17.5, 17.5, 1.05, 0.85],
  ],
  git: [
    [7, 5, 1.5], [7, 19, 1.5], [7, 8.5], [7, 12], [7, 15.5],
    [17, 7, 1.5], [17, 10.5], [14.5, 13.5], [10.8, 15],
  ],
  agents: [
    [12, 12, 1.4], [12, 4], [12, 8], [12, 16], [12, 20],
    [4, 12], [8, 12], [16, 12], [20, 12],
    [8.5, 8.5, 0.95], [15.5, 8.5, 0.95], [8.5, 15.5, 0.95], [15.5, 15.5, 0.95],
  ],
  settings: [
    [12, 12, 1.7], [12, 4], [17.65, 6.35], [20, 12], [17.65, 17.65],
    [12, 20], [6.35, 17.65], [4, 12], [6.35, 6.35],
  ],
  sidebarToggle: [
    [4, 5], [8, 5], [12, 5], [16, 5], [20, 5],
    [4, 19], [8, 19], [12, 19], [16, 19], [20, 19],
    [4, 8.5], [4, 12], [4, 15.5], [9, 8.5], [9, 12], [9, 15.5],
    [20, 8.5], [20, 12], [20, 15.5],
  ],
  themes: [
    [12, 4], [16, 5.1], [18.9, 8], [20, 12], [18.9, 16], [16, 18.9],
    [12, 20], [8, 18.9], [5.1, 16], [4, 12], [5.1, 8], [8, 5.1],
    [12, 8], [12, 12], [12, 16], [15.5, 9.5], [15.5, 14.5],
  ],
  folder: [
    [4, 5], [7.5, 5],
    [4, 8.5], [7.5, 8.5], [11, 8.5], [14.5, 8.5], [18, 8.5], [20, 8.5],
    [4, 12], [20, 12], [4, 15.5], [20, 15.5],
    [4, 19], [7.5, 19], [11, 19], [14.5, 19], [18, 19], [20, 19],
  ],
  folderPlus: [
    [4, 5], [7.5, 5], [4, 8.5], [7.5, 8.5], [11, 8.5], [14.5, 8.5], [18, 8.5], [20, 8.5],
    [4, 12], [20, 12], [4, 15.5], [20, 15.5],
    [4, 19], [7.5, 19], [11, 19], [14.5, 19], [18, 19], [20, 19],
    [12, 11.75], [12, 13.75], [12, 15.75], [10, 13.75], [14, 13.75],
  ],
  chat: [
    [6, 6], [10, 6], [14, 6], [18, 6], [4.5, 10], [19.5, 10], [4.5, 14], [19.5, 14],
    [6, 17.5], [10, 17.5], [14, 17.5], [18, 17.5], [9, 12], [12, 12], [15, 12],
  ],
  chatPlus: [
    [12, 5], [12, 8.5], [12, 12], [12, 15.5], [12, 19],
    [5, 12], [8.5, 12], [15.5, 12], [19, 12],
  ],
  trash: [
    [10.2, 4.5], [13.8, 4.5], [5, 7.5], [8.5, 7.5], [12, 7.5], [15.5, 7.5], [19, 7.5],
    [7, 11], [17, 11], [7, 14.5], [17, 14.5], [7.5, 18], [16.5, 18],
    [10.5, 19.5], [13.5, 19.5], [10.5, 11.5], [10.5, 15], [13.5, 11.5], [13.5, 15],
  ],
  pencil: [
    [4.5, 19.5], [5.2, 16.3], [7.7, 18.8], [7.8, 13.7], [10.3, 16.2],
    [10.4, 11.1], [12.9, 13.6], [13, 8.5], [15.5, 11], [15.6, 5.9], [18.1, 8.4], [18.2, 5.8],
  ],
  archive: [
    [4, 6], [7.2, 6], [10.4, 6], [13.6, 6], [16.8, 6], [20, 6], [4, 9.2], [20, 9.2],
    [5.5, 12.5], [18.5, 12.5], [5.5, 15.8], [18.5, 15.8],
    [5.5, 19], [8.8, 19], [12, 19], [15.2, 19], [18.5, 19], [10.2, 13.5], [13.8, 13.5],
  ],
};

function matrixIcon(points: readonly MatrixPoint[], shape: MatrixShape) {
  return function MatrixSvg({ className }: RailIconProps) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
        {points.map(([cx, cy, r = 1.1, opacity], idx) => {
          if (shape === "pixel") {
            const size = r * 1.95;
            return (
              <rect
                key={idx}
                x={cx - size / 2}
                y={cy - size / 2}
                width={size}
                height={size}
                rx={0.2}
                opacity={opacity}
              />
            );
          }
          if (shape === "micro") {
            return <circle key={idx} cx={cx} cy={cy} r={r * 0.72} opacity={opacity} />;
          }
          if (shape === "diamond") {
            const d = r * 1.3;
            return (
              <polygon
                key={idx}
                points={`${cx},${cy - d} ${cx + d},${cy} ${cx},${cy + d} ${cx - d},${cy}`}
                opacity={opacity}
              />
            );
          }
          return (
            <circle
              key={idx}
              cx={cx}
              cy={cy}
              r={r * 0.95}
              fill="none"
              stroke="currentColor"
              strokeWidth={0.85}
              opacity={opacity}
            />
          );
        })}
      </svg>
    );
  };
}

function buildMatrixPack(
  id: string,
  name: string,
  description: string,
  shape: MatrixShape,
): IconPack {
  return {
    id,
    name,
    description,
    icons: {
      workspaces: matrixIcon(MATRIX_GLYPHS.workspaces, shape),
      knowledge: matrixIcon(MATRIX_GLYPHS.knowledge, shape),
      git: matrixIcon(MATRIX_GLYPHS.git, shape),
      agents: matrixIcon(MATRIX_GLYPHS.agents, shape),
      settings: matrixIcon(MATRIX_GLYPHS.settings, shape),
      sidebarToggle: matrixIcon(MATRIX_GLYPHS.sidebarToggle, shape),
      themes: matrixIcon(MATRIX_GLYPHS.themes, shape),
      folder: matrixIcon(MATRIX_GLYPHS.folder, shape),
      folderPlus: matrixIcon(MATRIX_GLYPHS.folderPlus, shape),
      chat: matrixIcon(MATRIX_GLYPHS.chat, shape),
      chatPlus: matrixIcon(MATRIX_GLYPHS.chatPlus, shape),
      trash: matrixIcon(MATRIX_GLYPHS.trash, shape),
      pencil: matrixIcon(MATRIX_GLYPHS.pencil, shape),
      archive: matrixIcon(MATRIX_GLYPHS.archive, shape),
    },
  };
}

/* ---------- Curated Glyph Families (10) × Render Styles (9) = 90 packs ---------- */

interface GlyphFamily {
  id: string;
  name: string;
  blurb: string;
  icons: IconSetMap;
}

const GLYPH_FAMILIES: readonly GlyphFamily[] = [
  {
    id: "studio",
    name: "Studio",
    blurb: "Balanced workspace glyphs",
    icons: {
      workspaces: Layers,
      knowledge: Orbit,
      git: GitBranch,
      agents: Sparkles,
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
    id: "architect",
    name: "Architect",
    blurb: "Structured grid and graph glyphs",
    icons: {
      workspaces: LayoutGrid,
      knowledge: Network,
      git: GitFork,
      agents: Compass,
      settings: Settings2,
      sidebarToggle: Columns2,
      themes: SwatchBook,
      folder: FolderKanban,
      folderPlus: FolderPlus,
      chat: MessageSquare,
      chatPlus: SquarePlus,
      trash: Trash2,
      pencil: PencilLine,
      archive: Archive,
    },
  },
  {
    id: "terminal",
    name: "Terminal",
    blurb: "Command-line and shell glyphs",
    icons: {
      workspaces: SquareTerminal,
      knowledge: Binary,
      git: GitCommitHorizontal,
      agents: Terminal,
      settings: Wrench,
      sidebarToggle: PanelLeftOpen,
      themes: Contrast,
      folder: FolderCode,
      folderPlus: FolderPlus,
      chat: MessageSquareCode,
      chatPlus: Plus,
      trash: Trash,
      pencil: PenLine,
      archive: Archive,
    },
  },
  {
    id: "developer",
    name: "Developer",
    blurb: "Code-first engineering glyphs",
    icons: {
      workspaces: SquareCode,
      knowledge: BrainCircuit,
      git: GitPullRequest,
      agents: Cpu,
      settings: Cog,
      sidebarToggle: SplitSquareHorizontal,
      themes: Paintbrush,
      folder: FolderGit2,
      folderPlus: FolderPlus,
      chat: MessageCircleCode,
      chatPlus: CirclePlus,
      trash: Trash2,
      pencil: Pencil,
      archive: Archive,
    },
  },
  {
    id: "neural",
    name: "Neural",
    blurb: "AI and agent-native glyphs",
    icons: {
      workspaces: Boxes,
      knowledge: Brain,
      git: GitGraph,
      agents: Bot,
      settings: SlidersHorizontal,
      sidebarToggle: LayoutPanelLeft,
      themes: Sparkle,
      folder: FolderTree,
      folderPlus: FolderPlus,
      chat: BotMessageSquare,
      chatPlus: Plus,
      trash: Trash2,
      pencil: Pen,
      archive: Archive,
    },
  },
  {
    id: "orbital",
    name: "Orbital",
    blurb: "Precision scientific glyphs",
    icons: {
      workspaces: Atom,
      knowledge: Radar,
      git: GitMerge,
      agents: Zap,
      settings: Settings,
      sidebarToggle: PanelLeft,
      themes: Sun,
      folder: FolderDot,
      folderPlus: FolderPlus,
      chat: MessageCircleMore,
      chatPlus: CirclePlus,
      trash: Trash2,
      pencil: Feather,
      archive: Archive,
    },
  },
  {
    id: "editorial",
    name: "Editorial",
    blurb: "Clean writing and reading glyphs",
    icons: {
      workspaces: BookOpen,
      knowledge: Library,
      git: GitCompare,
      agents: Feather,
      settings: Sliders,
      sidebarToggle: Columns2,
      themes: Droplet,
      folder: FolderOpen,
      folderPlus: FolderPlus,
      chat: MessageSquareText,
      chatPlus: Plus,
      trash: Eraser,
      pencil: PencilLine,
      archive: Inbox,
    },
  },
  {
    id: "foundry",
    name: "Foundry",
    blurb: "Industrial craft and build glyphs",
    icons: {
      workspaces: Blocks,
      knowledge: Waypoints,
      git: Workflow,
      agents: Microchip,
      settings: Hammer,
      sidebarToggle: PanelLeftClose,
      themes: PaintBucket,
      folder: FolderRoot,
      folderPlus: FolderPlus,
      chat: MessagesSquare,
      chatPlus: SquarePlus,
      trash: Trash,
      pencil: Edit3,
      archive: ArchiveRestore,
    },
  },
  {
    id: "system",
    name: "System",
    blurb: "OS-inspired desktop glyphs",
    icons: {
      workspaces: AppWindow,
      knowledge: Database,
      git: GitBranch,
      agents: CircuitBoard,
      settings: Nut,
      sidebarToggle: Sidebar,
      themes: Moon,
      folder: FolderSync,
      folderPlus: FolderPlus,
      chat: MessageSquareMore,
      chatPlus: Plus,
      trash: Trash2,
      pencil: Edit2,
      archive: HardDrive,
    },
  },
  {
    id: "atelier",
    name: "Atelier",
    blurb: "Expressive design-studio glyphs",
    icons: {
      workspaces: Package2,
      knowledge: Telescope,
      git: Share2,
      agents: WandSparkles,
      settings: Cog,
      sidebarToggle: AppWindowMac,
      themes: Droplets,
      folder: FolderHeart,
      folderPlus: FolderPlus,
      chat: MessageSquareHeart,
      chatPlus: CirclePlus,
      trash: Scissors,
      pencil: Pen,
      archive: Bookmark,
    },
  },
];

interface RenderStyle {
  id: string;
  label: string;
  detail: string;
  className: string;
}

const RENDER_STYLES: readonly RenderStyle[] = [
  { id: "hairline", label: "Hairline", detail: "ultra-thin strokes", className: "stroke-[1.25]" },
  { id: "fine", label: "Fine", detail: "refined light strokes", className: "stroke-[1.5]" },
  { id: "crisp", label: "Crisp", detail: "balanced standard strokes", className: "stroke-[1.85]" },
  { id: "bold", label: "Bold", detail: "sturdy high-legibility strokes", className: "stroke-[2.3]" },
  { id: "heavy", label: "Heavy", detail: "strong geometric weight", className: "stroke-[2.7]" },
  { id: "duotone", label: "Duotone", detail: "soft tinted fills", className: "[&_*]:fill-current/15 stroke-[1.7]" },
  { id: "tinted", label: "Tinted", detail: "rich layered fills", className: "[&_*]:fill-current/28 stroke-[1.85]" },
  { id: "solid", label: "Solid", detail: "high-contrast silhouettes", className: "[&_*]:fill-current/42 stroke-[2.05]" },
  { id: "sharp", label: "Sharp", detail: "square architectural joins", className: "[&_*]:[stroke-linecap:square] [&_*]:[stroke-linejoin:miter] stroke-[1.8]" },
];

const MATRIX_EXTRA_PACKS: readonly IconPack[] = [
  buildMatrixPack("pixel-grid", "Pixel Grid", "Crisp square pixel-matrix icons", "pixel"),
  buildMatrixPack("micro-dot", "Micro Dot", "Fine high-density dot-matrix icons", "micro"),
  buildMatrixPack("diamond-matrix", "Diamond Matrix", "Faceted diamond-grid geometric icons", "diamond"),
  buildMatrixPack("ring-matrix", "Ring Matrix", "Hollow circular ring-matrix icons", "ring"),
];

// 4 matrix variants + 90 family × style variants = 94 packs (combined with 6 core packs = 100 icon sets).
export const EXTRA_ICON_PACKS: readonly IconPack[] = [
  ...MATRIX_EXTRA_PACKS,
  ...GLYPH_FAMILIES.flatMap((family) =>
    RENDER_STYLES.map((style): IconPack => ({
      id: `${family.id}-${style.id}`,
      name: `${family.name} ${style.label}`,
      description: `${family.blurb} with ${style.detail}`,
      icons: styledSet(family.icons, style.className),
    })),
  ),
];
