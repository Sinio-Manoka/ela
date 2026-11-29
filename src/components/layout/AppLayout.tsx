import { useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Minus,
  PanelLeft,
  Square,
  X,
} from "lucide-react";

import { ThemeMenu } from "@/components/theme/ThemeMenu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  formatShortcut,
  useDesktopWindow,
  useWebviewZoom,
} from "@/lib/desktop";
import { useIconPack, type RailIconKey } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";

const SIDEBAR_OPEN_KEY = "ela:layout-sidebar-open:v1";
const SIDEBAR_WIDTH_KEY = "ela:layout-sidebar-width:v1";

const DEFAULT_SIDEBAR_WIDTH = 220;
const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 340;

type RailSection = RailIconKey;

interface RailItem {
  id: RailSection;
  label: string;
}

const TOP_RAIL_ITEMS: readonly RailItem[] = [
  { id: "workspaces", label: "Workspaces" },
  { id: "knowledge", label: "Knowledge" },
  { id: "git", label: "Source Control" },
  { id: "agents", label: "Agents & Providers" },
];

const BOTTOM_RAIL_ITEMS: readonly RailItem[] = [
  { id: "settings", label: "Settings" },
];

function clampWidth(width: number): number {
  return Math.round(
    Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)),
  );
}

function loadSidebarOpen(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_OPEN_KEY);
    return saved === null ? true : saved === "true";
  } catch {
    return true;
  }
}

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return DEFAULT_SIDEBAR_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampWidth(parsed)
      : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function RailButton({
  item,
  isActive,
  onSelect,
}: {
  item: RailItem;
  isActive: boolean;
  onSelect: (id: RailSection) => void;
}) {
  const { pack } = useIconPack();
  const Icon = pack.icons[item.id];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onSelect(item.id)}
          aria-label={item.label}
          aria-pressed={isActive}
          className={cn(
            "relative grid size-8 place-items-center rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            isActive
              ? "bg-accent/70 text-foreground"
              : "text-foreground/70 hover:bg-accent/60 hover:text-foreground",
          )}
        >
          {/* Nothing OS style top-right indicator dot */}
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1 right-1 size-[5px] rounded-full bg-primary shadow-[0_0_6px_var(--primary)] transition-all duration-200 ease-out motion-reduce:transition-none",
              isActive ? "scale-100 opacity-100" : "scale-0 opacity-0",
            )}
          />
          <Icon className="size-[18px] stroke-[1.75]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
}

export function AppLayout() {
  const desktop = useDesktopWindow();
  const { zoom, hudVisible } = useWebviewZoom(desktop.platform);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSidebarOpen);
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);
  const [isDragging, setIsDragging] = useState(false);
  const [activeSection, setActiveSection] = useState<RailSection>("workspaces");
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const isMac = desktop.platform === "macos";

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(sidebarOpen));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarWidth]);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => !open);
  }, []);

  const handleSelectSection = useCallback(
    (section: RailSection) => {
      if (section === activeSection && sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      setActiveSection(section);
      setSidebarOpen(true);
    },
    [activeSection, sidebarOpen],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!sidebarOpen) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragStartRef.current = { x: event.clientX, width: sidebarWidth };
      setIsDragging(true);
    },
    [sidebarOpen, sidebarWidth],
  );

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const start = dragStartRef.current;
      if (!start) return;
      setSidebarWidth(clampWidth(start.width + (event.clientX - start.x)));
    },
    [],
  );

  const handleResizePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current) return;
      dragStartRef.current = null;
      setIsDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = desktop.platform === "macos" ? event.metaKey : event.ctrlKey;
      if (
        mod &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktop.platform, toggleSidebar]);

  const activeItem =
    [...TOP_RAIL_ITEMS, ...BOTTOM_RAIL_ITEMS].find(
      (item) => item.id === activeSection,
    ) ?? TOP_RAIL_ITEMS[0];

  return (
    <TooltipProvider delayDuration={300}>
      {/* Outer continuous frame (top bar + left section share one surface) */}
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-sidebar text-foreground">
        {/* Top bar */}
        <header
          data-tauri-drag-region
          className={cn(
            "flex h-10 shrink-0 items-center justify-between bg-sidebar select-none",
            isMac ? "pl-[76px] pr-2" : "pl-1 pr-0",
          )}
        >
          <div className="flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleSidebar}
                  aria-label={
                    sidebarOpen ? "Hide left panel" : "Show left panel"
                  }
                  aria-pressed={sidebarOpen}
                  className="grid size-8 place-items-center rounded-md text-foreground/75 transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <PanelLeft
                    className={cn(
                      "size-[17px] stroke-[1.75] transition-transform duration-200 ease-out motion-reduce:transition-none",
                      !sidebarOpen && "scale-x-[-1]",
                    )}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Toggle sidebar ({formatShortcut("B", desktop.platform)})
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Drag spacer */}
          <div data-tauri-drag-region className="h-full flex-1" />

          {/* Windows / Linux window controls */}
          {!isMac && (
            <div className="flex h-10 items-stretch">
              <button
                type="button"
                onClick={desktop.minimize}
                aria-label="Minimize window"
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Minus className="size-4 stroke-[1.75]" />
              </button>
              <button
                type="button"
                onClick={desktop.toggleMaximize}
                aria-label={
                  desktop.isMaximized ? "Restore window" : "Maximize window"
                }
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {desktop.isMaximized ? (
                  <Copy className="size-3.5 stroke-[1.75]" />
                ) : (
                  <Square className="size-3.5 stroke-[1.75]" />
                )}
              </button>
              <button
                type="button"
                onClick={desktop.close}
                aria-label="Close window"
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-[#e81123] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <X className="size-4 stroke-[1.75]" />
              </button>
            </div>
          )}
        </header>

        {/* Main body: far-left icon rail + animated resizable left section + inset curved right chat section */}
        <div className="flex min-h-0 flex-1 overflow-hidden bg-sidebar">
          {/* Far-left icon rail */}
          <nav
            aria-label="Primary navigation"
            className="flex w-10 shrink-0 flex-col items-center justify-between border-r border-border/40 bg-sidebar py-1.5 select-none"
          >
            <div className="flex flex-col items-center gap-1">
              {TOP_RAIL_ITEMS.map((item) => (
                <RailButton
                  key={item.id}
                  item={item}
                  isActive={sidebarOpen && activeSection === item.id}
                  onSelect={handleSelectSection}
                />
              ))}
            </div>

            <div className="flex flex-col items-center gap-1">
              <ThemeMenu />
              {BOTTOM_RAIL_ITEMS.map((item) => (
                <RailButton
                  key={item.id}
                  item={item}
                  isActive={sidebarOpen && activeSection === item.id}
                  onSelect={handleSelectSection}
                />
              ))}
            </div>
          </nav>

          {/* Animated left section drawer */}
          <div
            style={{ width: sidebarOpen ? `${sidebarWidth}px` : "0px" }}
            className={cn(
              "relative shrink-0 overflow-hidden bg-sidebar will-change-[width]",
              isDragging
                ? "transition-none"
                : "transition-[width,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            <aside
              aria-label={activeItem.label}
              aria-hidden={!sidebarOpen}
              style={{ width: `${sidebarWidth}px` }}
              className="flex h-full flex-col overflow-hidden px-3 py-2.5"
            >
              <div className="flex h-6 shrink-0 items-center select-none">
                <span className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                  {activeItem.label}
                </span>
              </div>
            </aside>
          </div>

          {/* Right chatting section with invisible resize seam on its left edge */}
          <div className="relative min-w-0 flex-1">
            {sidebarOpen && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize left panel"
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                className={cn(
                  "absolute top-3 bottom-0 left-[-3px] z-20 w-1.5 cursor-col-resize transition-colors",
                  isDragging
                    ? "bg-primary/40"
                    : "hover:bg-primary/25",
                )}
              />
            )}

            <main
              aria-label="Chat"
              className="relative flex h-full w-full flex-col overflow-hidden rounded-tl-[14px] border-t border-l border-border bg-background"
            />
          </div>
        </div>

        {/* Transient zoom level indicator */}
        {hudVisible && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed right-4 bottom-4 z-50 rounded-md border border-border bg-popover/95 px-2.5 py-1 font-mono text-xs text-popover-foreground shadow-lg select-none"
          >
            {Math.round(zoom * 100)}%
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
