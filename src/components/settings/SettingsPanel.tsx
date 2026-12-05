import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useLayoutPreference } from "@/hooks/use-layout-preference";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Minus,
  Pipette,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { Separator } from "@/components/ui/separator";
import { ThemeSwatches } from "@/components/theme/ThemeSwatches";
import { useIconPack } from "@/lib/icon-packs";
import {
  BUNDLED_FONTS,
  loadAvailableFonts,
  type AvailableFont,
} from "@/lib/system-fonts";
import { ACCENT_PRESETS, useTheme } from "@/lib/themes";
import { cn } from "@/lib/utils";
import { SETTINGS_TABS, type SettingsTabId } from "./SettingsNav";
import { PermissionsSettings } from "./PermissionsSettings";
import { ProvidersSettings } from "./ProvidersSettings";
import { RuntimeSettings } from "./RuntimeSettings";
import { McpSettings } from "./McpSettings";
import { KnowledgeSettings } from "./KnowledgeSettings";
import type { KnowledgeSettingsView } from "@/lib/backend/memory";
import type { AgentCatalog } from "@/lib/agent-catalog";

interface SettingsPanelProps {
  activeTab: SettingsTabId | null;
  onSelectTab: (tab: SettingsTabId | null) => void;
  appearanceTarget: "themes" | "icons" | null;
  onAppearanceTargetHandled: () => void;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  agentCatalog: AgentCatalog;
  knowledgeSettings: KnowledgeSettingsView | null;
  onKnowledgeSettingsChange: Dispatch<SetStateAction<KnowledgeSettingsView | null>>;
}

const SLIDE_EASE = [0.22, 1, 0.36, 1] as const;

export function SettingsPanel({
  activeTab,
  onSelectTab,
  appearanceTarget,
  onAppearanceTargetHandled,
  zoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  agentCatalog,
  knowledgeSettings,
  onKnowledgeSettingsChange,
}: SettingsPanelProps) {
  const {
    theme,
    themes,
    selectTheme,
    previewTheme,
    fontOverride,
    effectiveFont,
    accentOverride,
    effectiveAccent,
    setFontOverride,
    setAccentOverride,
  } = useTheme();
  const { activePack, packs, selectPack, previewPack } = useIconPack();
  const shouldReduceMotion = useReducedMotion();

  const [fonts, setFonts] = useState<AvailableFont[]>(() => [...BUNDLED_FONTS]);
  const [savedFontQuery, setFontQuery] = useLayoutPreference("appearance.font-search");
  const [savedThemeQuery, setThemeQuery] = useLayoutPreference("appearance.theme-search");
  const [savedThemeFilter, setThemeAppearanceFilter] = useLayoutPreference("appearance.theme-filter");
  const [savedIconQuery, setIconQuery] = useLayoutPreference("appearance.icon-search");
  const fontQuery = savedFontQuery ?? "";
  const themeQuery = savedThemeQuery ?? "";
  const themeAppearanceFilter = savedThemeFilter === "light" || savedThemeFilter === "dark" ? savedThemeFilter : "all";
  const iconQuery = savedIconQuery ?? "";
  const [providerToEdit, setProviderToEdit] = useState<string>();
  const themesSectionRef = useRef<HTMLElement>(null);
  const iconsSectionRef = useRef<HTMLElement>(null);

  const showAppearanceTarget = useCallback(() => {
    if (activeTab !== "appearance" || !appearanceTarget) return;
    const target = appearanceTarget === "themes" ? themesSectionRef.current : iconsSectionRef.current;
    if (target) {
      target.scrollIntoView({ block: "start" });
      onAppearanceTargetHandled();
    }
  }, [activeTab, appearanceTarget, onAppearanceTargetHandled]);

  useEffect(() => {
    showAppearanceTarget();
  }, [showAppearanceTarget]);

  useEffect(() => () => {
    previewTheme(null);
    previewPack(null);
  }, [activeTab, previewTheme, previewPack]);

  useEffect(() => {
    let active = true;
    void loadAvailableFonts().then((available) => {
      if (active) setFonts(available);
    });
    return () => {
      active = false;
    };
  }, []);

  const filteredFonts = useMemo(() => {
    const q = fontQuery.trim().toLowerCase();
    if (!q) return fonts;
    return fonts.filter((font) => font.name.toLowerCase().includes(q));
  }, [fonts, fontQuery]);
  const filteredThemes = useMemo(() => {
    const q = themeQuery.trim().toLowerCase();
    return themes.filter((item) => {
      if (themeAppearanceFilter !== "all" && item.appearance !== themeAppearanceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.appearance.includes(q)
      );
    });
  }, [themes, themeQuery, themeAppearanceFilter]);

  const filteredPacks = useMemo(() => {
    const q = iconQuery.trim().toLowerCase();
    if (!q) return packs;
    return packs.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    );
  }, [packs, iconQuery]);

  const themeDefaultFontName =
    BUNDLED_FONTS.find((f) => f.id === (theme.defaultFont ?? "space-grotesk"))
      ?.name ?? "Space Grotesk";

  const currentTab = activeTab
    ? (SETTINGS_TABS.find((t) => t.id === activeTab) ?? null)
    : null;

  const slideOffset = shouldReduceMotion ? 0 : 16;

  return (
    <div className="flex flex-1 flex-col overflow-hidden select-none">
      {/* Breadcrumb header: SETTINGS or ← SETTINGS / APPEARANCE */}
      <div className="flex h-6 shrink-0 items-center gap-1 overflow-hidden">
        {currentTab ? (
          <>
            <button
              type="button"
              onClick={() => {
                setProviderToEdit(undefined);
                onSelectTab(null);
              }}
              aria-label="Back to Settings"
              className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded px-0.5 text-[11px] leading-none font-semibold tracking-[0.1em] text-muted-foreground uppercase transition-colors hover:text-foreground"
            >
              <ChevronLeft className="-ml-1 size-3.5 shrink-0 translate-y-[-0.5px]" />
              <span className="leading-none">Settings</span>
            </button>
            <span className="text-[11px] leading-none text-muted-foreground/50">
              /
            </span>
            <span className="truncate text-[11px] leading-none font-semibold tracking-[0.1em] text-foreground uppercase">
              {currentTab.label}
            </span>
          </>
        ) : (
          <span className="text-[11px] leading-none font-semibold tracking-[0.1em] text-muted-foreground uppercase">
            Settings
          </span>
        )}
      </div>

      {/* Animated drill-down content */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {!currentTab ? (
            <motion.div
              key="settings-root"
              initial={{ opacity: 0, x: -slideOffset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -slideOffset }}
              transition={{ duration: 0.16, ease: SLIDE_EASE }}
              className="flex h-full flex-col gap-0.5 overflow-y-auto pt-2.5 pb-4"
            >
              {SETTINGS_TABS.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onSelectTab(tab.id)}
                    className="group flex h-8 w-full shrink-0 items-center justify-between gap-2 rounded-md px-2 text-left text-foreground/80 transition-colors hover:bg-accent/55 hover:text-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                      <span className="truncate text-xs font-medium">
                        {tab.label}
                      </span>
                    </span>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </button>
                );
              })}
            </motion.div>
          ) : currentTab.id === "appearance" ? (
            <motion.div
              key="settings-appearance"
              initial={{ opacity: 0, x: slideOffset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: slideOffset }}
              transition={{ duration: 0.16, ease: SLIDE_EASE }}
              className="flex h-full flex-col gap-5 overflow-y-auto pt-3 pb-4"
              onAnimationComplete={showAppearanceTarget}
            >
              <section ref={themesSectionRef} className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-medium text-foreground/85">
                    Themes
                  </h3>
                  <div
                    role="group"
                    aria-label="Filter themes by appearance"
                    className="inline-flex items-center rounded-md border border-border/70 bg-background/50 p-0.5"
                  >
                    {(["all", "light", "dark"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setThemeAppearanceFilter(mode)}
                        aria-pressed={themeAppearanceFilter === mode}
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] capitalize transition-colors",
                          themeAppearanceFilter === mode
                            ? "bg-accent text-foreground font-medium"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" />
                  <input
                    type="text"
                    value={themeQuery}
                    onChange={(event) => setThemeQuery(event.target.value)}
                    placeholder={`Search ${filteredThemes.length} themes…`}
                    aria-label="Search themes"
                    className="h-7 w-full rounded-md border border-border/80 bg-background/60 pr-6 pl-6.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-input focus:outline-none"
                  />
                  {themeQuery && (
                    <button
                      type="button"
                      onClick={() => setThemeQuery("")}
                      aria-label="Clear theme search"
                      className="absolute right-1.5 grid size-4 place-items-center rounded text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
                <div className="flex max-h-[184px] flex-col gap-0.5 overflow-y-auto pr-1">
                  {filteredThemes.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectTheme(item.id)}
                      onPointerEnter={() => previewTheme(item.id)}
                      onPointerLeave={() => previewTheme(null)}
                      onFocus={() => previewTheme(item.id)}
                      onBlur={() => previewTheme(null)}
                      aria-pressed={item.id === theme.id}
                      className={cn(
                        "flex h-[30px] shrink-0 items-center justify-between rounded-md px-2 text-left transition-colors",
                        item.id === theme.id
                          ? "bg-accent/70 text-foreground"
                          : "text-foreground/75 hover:bg-accent/45 hover:text-foreground",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ThemeSwatches theme={item} />
                        <span className="truncate text-xs">{item.name}</span>
                      </span>
                      {item.id === theme.id && <Check className="size-3.5 text-primary" />}
                    </button>
                  ))}
                  {filteredThemes.length === 0 && (
                    <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">No matching themes</p>
                  )}
                </div>
              </section>

              <Separator className="bg-border/60" />

              {/* Font */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium text-foreground/85">
                    Font
                  </h3>
                  {fontOverride !== null && (
                    <button
                      type="button"
                      onClick={() => setFontOverride(null)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                      title={`Reset to ${theme.name} default (${themeDefaultFontName})`}
                    >
                      <RotateCcw className="size-2.5" />
                      <span>Theme</span>
                    </button>
                  )}
                </div>

                {/* Font search bar */}
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" />
                  <input
                    type="text"
                    value={fontQuery}
                    onChange={(event) => setFontQuery(event.target.value)}
                    placeholder={`Search ${fonts.length} fonts…`}
                    aria-label="Search fonts"
                    className="h-7 w-full rounded-md border border-border/80 bg-background/60 pr-6 pl-6.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-input focus:outline-none"
                  />
                  {fontQuery && (
                    <button
                      type="button"
                      onClick={() => setFontQuery("")}
                      aria-label="Clear font search"
                      className="absolute right-1.5 grid size-4 place-items-center rounded text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>

                {/* Scrollable 5-item visible font list */}
                <div className="font-list-scroll flex max-h-[154px] flex-col gap-0.5 overflow-y-auto pr-1">
                  {filteredFonts.length > 0 ? (
                    filteredFonts.map((font) => {
                      const isSelected = effectiveFont === font.id;
                      return (
                        <button
                          key={font.id}
                          type="button"
                          onClick={() => setFontOverride(font.id)}
                          className={cn(
                            "flex h-[30px] shrink-0 items-center justify-between rounded-md px-2 text-left transition-colors",
                            isSelected
                              ? "bg-accent/70 text-foreground"
                              : "text-foreground/75 hover:bg-accent/45 hover:text-foreground",
                          )}
                        >
                          <span
                            style={{ fontFamily: font.stack }}
                            className="truncate text-xs"
                          >
                            {font.name}
                          </span>
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full bg-primary transition-all duration-150",
                              isSelected
                                ? "scale-100 opacity-100"
                                : "scale-0 opacity-0",
                            )}
                          />
                        </button>
                      );
                    })
                  ) : (
                    <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                      No matching fonts
                    </p>
                  )}
                </div>
              </section>

              <Separator className="bg-border/60" />

              {/* Accent Color */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium text-foreground/85">
                    Accent
                  </h3>
                  {accentOverride !== null && (
                    <button
                      type="button"
                      onClick={() => setAccentOverride(null)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                      title={`Reset to ${theme.name} accent`}
                    >
                      <RotateCcw className="size-2.5" />
                      <span>Theme</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-5 gap-2 p-1">
                  {ACCENT_PRESETS.map((preset) => {
                    const isSelected =
                      effectiveAccent.toLowerCase() ===
                      preset.color.toLowerCase();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setAccentOverride(preset.color)}
                        aria-label={preset.name}
                        title={preset.name}
                        className={cn(
                          "grid size-7 place-items-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isSelected
                            ? "border-foreground scale-105"
                            : "border-border/80",
                        )}
                        style={{ backgroundColor: preset.color }}
                      >
                        {isSelected && (
                          <Check className="size-3 stroke-[2.5] text-primary-foreground" />
                        )}
                      </button>
                    );
                  })}

                  <label
                    title="Custom accent color"
                    className="relative grid size-7 cursor-pointer place-items-center rounded-full border border-dashed border-input bg-card text-foreground/75 transition-colors hover:border-foreground hover:text-foreground"
                  >
                    <Pipette className="size-3.5" />
                    <input
                      type="color"
                      aria-label="Pick custom accent color"
                      value={effectiveAccent}
                      onChange={(event) =>
                        setAccentOverride(event.target.value)
                      }
                      className="sr-only"
                    />
                  </label>
                </div>

                <p className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
                  {effectiveAccent}
                </p>
              </section>

              <Separator className="bg-border/60" />

              {/* Icon Set */}
              <section ref={iconsSectionRef} className="space-y-2">
                <h3 className="text-[11px] font-medium text-foreground/85">
                  Icons
                </h3>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" />
                  <input
                    type="text"
                    value={iconQuery}
                    onChange={(event) => setIconQuery(event.target.value)}
                    placeholder={`Search ${packs.length} icon sets…`}
                    aria-label="Search icon sets"
                    className="h-7 w-full rounded-md border border-border/80 bg-background/60 pr-6 pl-6.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-input focus:outline-none"
                  />
                  {iconQuery && (
                    <button
                      type="button"
                      onClick={() => setIconQuery("")}
                      aria-label="Clear icon set search"
                      className="absolute right-1.5 grid size-4 place-items-center rounded text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
                <div className="flex max-h-[184px] flex-col gap-0.5 overflow-y-auto pr-1">
                  {filteredPacks.map((item) => {
                    const PreviewIcon = item.icons.workspaces;
                    const isSelected = item.id === activePack.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectPack(item.id)}
                        onPointerEnter={() => previewPack(item.id)}
                        onPointerLeave={() => previewPack(null)}
                        onFocus={() => previewPack(item.id)}
                        onBlur={() => previewPack(null)}
                        aria-pressed={isSelected}
                        className={cn(
                          "flex items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors",
                          isSelected
                            ? "bg-accent/70 text-foreground"
                            : "text-foreground/75 hover:bg-accent/45 hover:text-foreground",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <PreviewIcon className="size-3.5 shrink-0" />
                          <span className="truncate text-xs">{item.name}</span>
                        </span>
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full bg-primary transition-all duration-150",
                            isSelected
                              ? "scale-100 opacity-100"
                              : "scale-0 opacity-0",
                          )}
                        />
                      </button>
                    );
                  })}
                  {filteredPacks.length === 0 && (
                    <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">No matching icon sets</p>
                  )}
                </div>
              </section>

              <Separator className="bg-border/60" />

              {/* Zoom Scale */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium text-foreground/85">
                    Scale
                  </h3>
                  {zoom !== 1 && (
                    <button
                      type="button"
                      onClick={onResetZoom}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                    >
                      <RotateCcw className="size-2.5" />
                      <span>100%</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between rounded-md border border-border/70 bg-background/50 p-1">
                  <button
                    type="button"
                    onClick={onZoomOut}
                    aria-label="Zoom out"
                    className="grid size-6 place-items-center rounded text-foreground/75 transition-colors hover:bg-accent/60 hover:text-foreground"
                  >
                    <Minus className="size-3.5" />
                  </button>
                  <span className="font-mono text-xs text-foreground">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={onZoomIn}
                    aria-label="Zoom in"
                    className="grid size-6 place-items-center rounded text-foreground/75 transition-colors hover:bg-accent/60 hover:text-foreground"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              </section>
            </motion.div>
          ) : currentTab.id === "permissions" ? (
            <motion.div
              key="settings-permissions"
              initial={{ opacity: 0, x: slideOffset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: slideOffset }}
              transition={{ duration: 0.16, ease: SLIDE_EASE }}
              className="flex h-full flex-col overflow-y-auto pt-3"
            >
              <PermissionsSettings />
            </motion.div>
          ) : currentTab.id === "providers" || currentTab.id === "runtimes" || currentTab.id === "mcp" || currentTab.id === "memory" ? (
            <motion.div
              key={`settings-${currentTab.id}`}
              initial={{ opacity: 0, x: slideOffset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: slideOffset }}
              transition={{ duration: 0.16, ease: SLIDE_EASE }}
              className="flex h-full min-h-0 flex-col overflow-y-auto pt-3"
            >
              {currentTab.id === "memory" ? <KnowledgeSettings view={knowledgeSettings} onChange={onKnowledgeSettingsChange} />
                : currentTab.id === "mcp" ? <McpSettings /> : currentTab.id === "providers"
                ? <ProvidersSettings catalog={agentCatalog} initialProviderId={providerToEdit} onOpenRuntimes={() => {
                    setProviderToEdit(undefined);
                    onSelectTab("runtimes");
                  }} />
                : <RuntimeSettings catalog={agentCatalog} onOpenProviders={(id) => {
                    setProviderToEdit(id);
                    onSelectTab("providers");
                  }} />}
            </motion.div>
          ) : (
            <motion.div
              key={`settings-${currentTab.id}`}
              initial={{ opacity: 0, x: slideOffset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: slideOffset }}
              transition={{ duration: 0.16, ease: SLIDE_EASE }}
              className="flex h-full flex-col items-center justify-center px-3 pb-8 text-center"
            >
              <currentTab.icon className="mb-2.5 size-6 text-muted-foreground/60" />
              <p className="text-xs leading-relaxed text-muted-foreground/85">
                {currentTab.description}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
