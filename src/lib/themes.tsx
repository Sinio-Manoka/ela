import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { BUNDLED_FONTS, resolveFontStack } from "@/lib/system-fonts";
import { recentThemeIds, recordRecentTheme } from "@/lib/recent-themes";
import { EDITOR_THEMES } from "@/lib/editor-themes";

export type ThemeAppearance = "dark" | "light";

export type FontId = string;

export interface AccentPreset {
  id: string;
  name: string;
  color: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "nothing-red", name: "Nothing Red", color: "#d71921" },
  { id: "acid-lime", name: "Acid Lime", color: "#c6f36a" },
  { id: "cobalt", name: "Cobalt", color: "#4f8cff" },
  { id: "violet", name: "Violet", color: "#a855f7" },
  { id: "amber", name: "Amber", color: "#f59e0b" },
  { id: "emerald", name: "Emerald", color: "#10b981" },
  { id: "rose", name: "Rose", color: "#f43f5e" },
  { id: "mono", name: "Pure White", color: "#e7e8ee" },
];

export interface ElaThemeColors {
  background: string;
  foreground: string;
  sidebar: string;
  sidebarForeground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  border: string;
  input: string;
  ring: string;
  chart1?: string;
  chart2?: string;
  chart3?: string;
  chart4?: string;
  chart5?: string;
}

export interface ElaTheme {
  schemaVersion: 1;
  id: string;
  name: string;
  author?: string;
  appearance: ThemeAppearance;
  defaultFont?: FontId;
  radius?: string;
  colors: ElaThemeColors;
}

const ACTIVE_THEME_KEY = "ela:theme-active:v1";
const CUSTOM_THEMES_KEY = "ela:theme-custom:v1";
const FONT_OVERRIDE_KEY = "ela:font-override:v1";
const ACCENT_OVERRIDE_KEY = "ela:accent-override:v1";
const RECENT_THEMES_KEY = "ela:theme-recent:v1";

export const BUILTIN_THEMES: readonly ElaTheme[] = [
  {
    schemaVersion: 1,
    id: "ela-obsidian",
    name: "Ela Obsidian",
    author: "Ela",
    appearance: "dark",
    defaultFont: "space-grotesk",
    radius: "0.5rem",
    colors: {
      background: "#101117",
      foreground: "#e7e8ee",
      sidebar: "#14151c",
      sidebarForeground: "#e7e8ee",
      card: "#171820",
      cardForeground: "#e7e8ee",
      popover: "#1e2029",
      popoverForeground: "#e7e8ee",
      primary: "#d71921",
      primaryForeground: "#ffffff",
      secondary: "#282a34",
      secondaryForeground: "#e7e8ee",
      muted: "#1e2029",
      mutedForeground: "#898b99",
      accent: "#30333e",
      accentForeground: "#e7e8ee",
      destructive: "#ff4d57",
      border: "#282a34",
      input: "#474a57",
      ring: "#d71921",
      chart1: "#d71921",
      chart2: "#8eb6ff",
      chart3: "#cf9bf3",
      chart4: "#f0a779",
      chart5: "#75d6c0",
    },
  },
  {
    schemaVersion: 1,
    id: "midnight-slate",
    name: "Midnight Slate",
    author: "Ela",
    appearance: "dark",
    defaultFont: "inter",
    radius: "0.5rem",
    colors: {
      background: "#0c0e13",
      foreground: "#e4e8f0",
      sidebar: "#12151c",
      sidebarForeground: "#e4e8f0",
      card: "#161a23",
      cardForeground: "#e4e8f0",
      popover: "#1b202b",
      popoverForeground: "#e4e8f0",
      primary: "#7aa2f7",
      primaryForeground: "#0b1020",
      secondary: "#222736",
      secondaryForeground: "#e4e8f0",
      muted: "#1a1f2b",
      mutedForeground: "#838ba0",
      accent: "#282f42",
      accentForeground: "#e4e8f0",
      destructive: "#f7768e",
      border: "#232836",
      input: "#3b4358",
      ring: "#7aa2f7",
      chart1: "#7aa2f7",
      chart2: "#7dcfff",
      chart3: "#bb9af7",
      chart4: "#e0af68",
      chart5: "#9ece6a",
    },
  },
  {
    schemaVersion: 1,
    id: "warm-espresso",
    name: "Warm Espresso",
    author: "Ela",
    appearance: "dark",
    defaultFont: "dm-sans",
    radius: "0.5rem",
    colors: {
      background: "#131110",
      foreground: "#ece6df",
      sidebar: "#191614",
      sidebarForeground: "#ece6df",
      card: "#1e1a17",
      cardForeground: "#ece6df",
      popover: "#24201c",
      popoverForeground: "#ece6df",
      primary: "#e5a95c",
      primaryForeground: "#1c150c",
      secondary: "#2c2622",
      secondaryForeground: "#ece6df",
      muted: "#221d1a",
      mutedForeground: "#988d83",
      accent: "#352e29",
      accentForeground: "#ece6df",
      destructive: "#e87a72",
      border: "#2d2723",
      input: "#4a4039",
      ring: "#e5a95c",
      chart1: "#e5a95c",
      chart2: "#8db8a8",
      chart3: "#c996b8",
      chart4: "#d9826c",
      chart5: "#a8b878",
    },
  },
  {
    schemaVersion: 1,
    id: "paper-light",
    name: "Paper Light",
    author: "Ela",
    appearance: "light",
    defaultFont: "inter",
    radius: "0.5rem",
    colors: {
      background: "#ffffff",
      foreground: "#16181d",
      sidebar: "#f3f4f7",
      sidebarForeground: "#16181d",
      card: "#f9fafb",
      cardForeground: "#16181d",
      popover: "#ffffff",
      popoverForeground: "#16181d",
      primary: "#18181b",
      primaryForeground: "#ffffff",
      secondary: "#e8eaef",
      secondaryForeground: "#16181d",
      muted: "#eef0f4",
      mutedForeground: "#636876",
      accent: "#e4e7ee",
      accentForeground: "#16181d",
      destructive: "#dc2626",
      border: "#dfe2e9",
      input: "#c8cdd8",
      ring: "#18181b",
      chart1: "#18181b",
      chart2: "#2563eb",
      chart3: "#7c3aed",
      chart4: "#d97706",
      chart5: "#059669",
    },
  },
  ...EDITOR_THEMES,
];

const COLOR_VAR_MAP: ReadonlyArray<[keyof ElaThemeColors, string]> = [
  ["background", "--background"],
  ["foreground", "--foreground"],
  ["sidebar", "--sidebar"],
  ["sidebarForeground", "--sidebar-foreground"],
  ["card", "--card"],
  ["cardForeground", "--card-foreground"],
  ["popover", "--popover"],
  ["popoverForeground", "--popover-foreground"],
  ["primary", "--primary"],
  ["primaryForeground", "--primary-foreground"],
  ["secondary", "--secondary"],
  ["secondaryForeground", "--secondary-foreground"],
  ["muted", "--muted"],
  ["mutedForeground", "--muted-foreground"],
  ["accent", "--accent"],
  ["accentForeground", "--accent-foreground"],
  ["destructive", "--destructive"],
  ["border", "--border"],
  ["input", "--input"],
  ["ring", "--ring"],
  ["chart1", "--chart-1"],
  ["chart2", "--chart-2"],
  ["chart3", "--chart-3"],
  ["chart4", "--chart-4"],
  ["chart5", "--chart-5"],
];

const REQUIRED_COLOR_KEYS: ReadonlyArray<keyof ElaThemeColors> = [
  "background",
  "foreground",
  "sidebar",
  "sidebarForeground",
  "card",
  "cardForeground",
  "popover",
  "popoverForeground",
  "primary",
  "primaryForeground",
  "secondary",
  "secondaryForeground",
  "muted",
  "mutedForeground",
  "accent",
  "accentForeground",
  "destructive",
  "border",
  "input",
  "ring",
];

function contrastForeground(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "#ffffff";
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.62 ? "#111216" : "#ffffff";
}

function getFontStack(fontId: FontId): string {
  return resolveFontStack(fontId);
}

export function applyTheme(
  theme: ElaTheme,
  fontOverride: FontId | null,
  accentOverride: string | null,
): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme.appearance === "dark");
  root.style.colorScheme = theme.appearance;

  for (const [key, cssVar] of COLOR_VAR_MAP) {
    const value = theme.colors[key];
    if (value) root.style.setProperty(cssVar, value);
    else root.style.removeProperty(cssVar);
  }

  const effectivePrimary = accentOverride ?? theme.colors.primary;
  const effectivePrimaryFg = accentOverride
    ? contrastForeground(accentOverride)
    : theme.colors.primaryForeground;

  root.style.setProperty("--primary", effectivePrimary);
  root.style.setProperty("--primary-foreground", effectivePrimaryFg);
  root.style.setProperty("--ring", effectivePrimary);
  root.style.setProperty("--chart-1", effectivePrimary);
  root.style.setProperty("--sidebar-primary", effectivePrimary);
  root.style.setProperty("--sidebar-primary-foreground", effectivePrimaryFg);
  root.style.setProperty("--sidebar-accent", theme.colors.accent);
  root.style.setProperty(
    "--sidebar-accent-foreground",
    theme.colors.accentForeground,
  );
  root.style.setProperty("--sidebar-border", theme.colors.border);
  root.style.setProperty("--sidebar-ring", effectivePrimary);

  const effectiveFont: FontId =
    fontOverride ?? theme.defaultFont ?? "space-grotesk";
  root.style.setProperty("--ela-font-sans", getFontStack(effectiveFont));

  if (theme.radius) {
    root.style.setProperty("--radius", theme.radius);
  } else {
    root.style.removeProperty("--radius");
  }

  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (meta) {
    meta.content = theme.colors.sidebar;
  }
}

export function exportThemeJson(theme: ElaTheme): string {
  return JSON.stringify(theme, null, 2);
}

export function parseThemeJson(raw: string): ElaTheme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON syntax.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Theme must be a JSON object.");
  }

  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    throw new Error('Theme must set "schemaVersion": 1.');
  }

  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!id || !name) {
    throw new Error('Theme requires non-empty "id" and "name" fields.');
  }

  if (record.appearance !== "dark" && record.appearance !== "light") {
    throw new Error('Theme "appearance" must be "dark" or "light".');
  }

  if (!record.colors || typeof record.colors !== "object") {
    throw new Error('Theme requires a "colors" object.');
  }

  const rawColors = record.colors as Record<string, unknown>;
  for (const key of REQUIRED_COLOR_KEYS) {
    const val = rawColors[key];
    if (typeof val !== "string" || val.trim().length === 0) {
      throw new Error(`Theme is missing color "${key}".`);
    }
  }

  const colors = {} as ElaThemeColors;
  for (const [key] of COLOR_VAR_MAP) {
    const val = rawColors[key];
    if (typeof val === "string" && val.trim().length > 0) {
      colors[key] = val.trim();
    }
  }

  const defaultFont =
    typeof record.defaultFont === "string" && record.defaultFont.trim()
      ? record.defaultFont.trim()
      : undefined;

  return {
    schemaVersion: 1,
    id,
    name,
    author:
      typeof record.author === "string" && record.author.trim()
        ? record.author.trim()
        : undefined,
    appearance: record.appearance,
    defaultFont,
    radius:
      typeof record.radius === "string" && record.radius.trim()
        ? record.radius.trim()
        : "0.5rem",
    colors,
  };
}

function loadCustomThemes(): ElaTheme[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const valid: ElaTheme[] = [];
    for (const entry of list) {
      try {
        valid.push(parseThemeJson(JSON.stringify(entry)));
      } catch {
        // Skip invalid stored theme entries.
      }
    }
    return valid;
  } catch {
    return [];
  }
}

function loadActiveThemeId(): string {
  try {
    return localStorage.getItem(ACTIVE_THEME_KEY) ?? BUILTIN_THEMES[0].id;
  } catch {
    return BUILTIN_THEMES[0].id;
  }
}

function loadRecentThemes(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_THEMES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function loadFontOverride(): FontId | null {
  try {
    const raw = localStorage.getItem(FONT_OVERRIDE_KEY);
    if (
      raw &&
      (BUNDLED_FONTS.some((f) => f.id === raw) || raw.startsWith("sys:"))
    ) {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return null;
}

function loadAccentOverride(): string | null {
  try {
    const raw = localStorage.getItem(ACCENT_OVERRIDE_KEY);
    if (raw && /^#[0-9a-fA-F]{6}$/.test(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return null;
}

interface ThemeContextValue {
  theme: ElaTheme;
  themes: ElaTheme[];
  recentThemes: ElaTheme[];
  customThemes: ElaTheme[];
  fontOverride: FontId | null;
  effectiveFont: FontId;
  accentOverride: string | null;
  effectiveAccent: string;
  selectTheme: (id: string) => void;
  previewTheme: (id: string | null) => void;
  importTheme: (json: string) => ElaTheme;
  removeCustomTheme: (id: string) => void;
  setFontOverride: (font: FontId | null) => void;
  setAccentOverride: (hex: string | null) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [customThemes, setCustomThemes] = useState<ElaTheme[]>(loadCustomThemes);
  const [activeId, setActiveId] = useState<string>(loadActiveThemeId);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    recordRecentTheme(loadRecentThemes(), loadActiveThemeId()),
  );
  const [fontOverride, setFontOverrideState] = useState<FontId | null>(
    loadFontOverride,
  );
  const [accentOverride, setAccentOverrideState] = useState<string | null>(
    loadAccentOverride,
  );

  const themes = useMemo(() => {
    const byId = new Map<string, ElaTheme>();
    for (const t of BUILTIN_THEMES) byId.set(t.id, t);
    for (const t of customThemes) byId.set(t.id, t);
    return Array.from(byId.values());
  }, [customThemes]);

  const theme = useMemo(
    () => themes.find((t) => t.id === activeId) ?? BUILTIN_THEMES[0],
    [themes, activeId],
  );
  const recentThemes = useMemo(() => {
    const ids = recentThemeIds(themes.map((item) => item.id), theme.id, recentIds);
    return ids.flatMap((id) => {
      const item = themes.find((candidate) => candidate.id === id);
      return item ? [item] : [];
    });
  }, [themes, theme.id, recentIds]);

  const effectiveFont: FontId =
    fontOverride ?? theme.defaultFont ?? "space-grotesk";
  const effectiveAccent = accentOverride ?? theme.colors.primary;

  useEffect(() => {
    const preview = themes.find((item) => item.id === previewId);
    applyTheme(
      preview ?? theme,
      preview ? null : fontOverride,
      preview ? null : accentOverride,
    );
  }, [theme, themes, previewId, fontOverride, accentOverride]);

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_THEME_KEY, theme.id);
    } catch {
      // Ignore storage errors.
    }
  }, [theme.id]);

  useEffect(() => {
    try {
      localStorage.setItem(RECENT_THEMES_KEY, JSON.stringify(recentIds));
    } catch {
      // Ignore storage errors.
    }
  }, [recentIds]);

  const setFontOverride = useCallback((font: FontId | null) => {
    setFontOverrideState(font);
    try {
      if (font === null) {
        localStorage.removeItem(FONT_OVERRIDE_KEY);
      } else {
        localStorage.setItem(FONT_OVERRIDE_KEY, font);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const setAccentOverride = useCallback((hex: string | null) => {
    const normalized =
      hex && /^#[0-9a-fA-F]{6}$/.test(hex.trim()) ? hex.trim() : null;
    setAccentOverrideState(normalized);
    try {
      if (normalized === null) {
        localStorage.removeItem(ACCENT_OVERRIDE_KEY);
      } else {
        localStorage.setItem(ACCENT_OVERRIDE_KEY, normalized);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const selectTheme = useCallback((id: string) => {
    setPreviewId(null);
    setAccentOverride(null);
    setFontOverride(null);
    setActiveId(id);
    setRecentIds((previous) => recordRecentTheme(previous, id));
  }, [setAccentOverride, setFontOverride]);

  const importTheme = useCallback((json: string): ElaTheme => {
    const parsed = parseThemeJson(json);
    setCustomThemes((prev) => {
      const next = [...prev.filter((t) => t.id !== parsed.id), parsed];
      try {
        localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
    selectTheme(parsed.id);
    return parsed;
  }, [selectTheme]);

  const removeCustomTheme = useCallback(
    (id: string) => {
      setCustomThemes((prev) => {
        const next = prev.filter((t) => t.id !== id);
        try {
          localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors.
        }
        return next;
      });
      if (activeId === id) {
        selectTheme(BUILTIN_THEMES[0].id);
      }
    },
    [activeId, selectTheme],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      themes,
      recentThemes,
      customThemes,
      fontOverride,
      effectiveFont,
      accentOverride,
      effectiveAccent,
      selectTheme,
      previewTheme: setPreviewId,
      importTheme,
      removeCustomTheme,
      setFontOverride,
      setAccentOverride,
    }),
    [
      theme,
      themes,
      recentThemes,
      customThemes,
      fontOverride,
      effectiveFont,
      accentOverride,
      effectiveAccent,
      selectTheme,
      importTheme,
      removeCustomTheme,
      setFontOverride,
      setAccentOverride,
    ],
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider.");
  }
  return ctx;
}
