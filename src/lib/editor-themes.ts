import type { ElaTheme } from "./themes";

type Palette = {
  id: string;
  name: string;
  appearance?: "light" | "dark";
  background: string;
  sidebar: string;
  surface: string;
  elevated: string;
  foreground: string;
  muted: string;
  border: string;
  input: string;
  primary: string;
  primaryForeground: string;
  destructive: string;
};

function editorTheme(p: Palette): ElaTheme {
  return {
    schemaVersion: 1,
    id: p.id,
    name: p.name,
    author: "Ela",
    appearance: p.appearance ?? "dark",
    defaultFont: "inter",
    radius: "0.5rem",
    colors: {
      background: p.background,
      foreground: p.foreground,
      sidebar: p.sidebar,
      sidebarForeground: p.foreground,
      card: p.surface,
      cardForeground: p.foreground,
      popover: p.elevated,
      popoverForeground: p.foreground,
      primary: p.primary,
      primaryForeground: p.primaryForeground,
      secondary: p.elevated,
      secondaryForeground: p.foreground,
      muted: p.surface,
      mutedForeground: p.muted,
      accent: p.border,
      accentForeground: p.foreground,
      destructive: p.destructive,
      border: p.border,
      input: p.input,
      ring: p.primary,
      chart1: p.primary,
      chart2: p.foreground,
      chart3: p.muted,
      chart4: p.destructive,
      chart5: p.input,
    },
  };
}

// Ela interface palettes inspired by popular editor themes.
export const EDITOR_THEMES: readonly ElaTheme[] = ([
  { id: "ayu-dark", name: "Ayu Dark", background: "#0b0e14", sidebar: "#0d1017", surface: "#151a23", elevated: "#1d232e", foreground: "#bfbdb6", muted: "#8a9099", border: "#303846", input: "#566273", primary: "#e6b450", primaryForeground: "#0b0e14", destructive: "#f07178" },
  { id: "ayu-mirage", name: "Ayu Mirage", background: "#1f2430", sidebar: "#191e28", surface: "#242a38", elevated: "#2b3240", foreground: "#cbccc6", muted: "#a1a8b3", border: "#3d4759", input: "#68758a", primary: "#ffcc66", primaryForeground: "#1f2430", destructive: "#f28779" },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", background: "#1e1e2e", sidebar: "#181825", surface: "#242438", elevated: "#313244", foreground: "#cdd6f4", muted: "#a6adc8", border: "#45475a", input: "#6c7086", primary: "#cba6f7", primaryForeground: "#1e1e2e", destructive: "#f38ba8" },
  { id: "catppuccin-latte", name: "Catppuccin Latte", appearance: "light", background: "#eff1f5", sidebar: "#e6e9ef", surface: "#ffffff", elevated: "#dce0e8", foreground: "#4c4f69", muted: "#6c6f85", border: "#bcc0cc", input: "#8c8fa1", primary: "#8839ef", primaryForeground: "#ffffff", destructive: "#d20f39" },
  { id: "dracula", name: "Dracula", background: "#282a36", sidebar: "#21222c", surface: "#30323f", elevated: "#343746", foreground: "#f8f8f2", muted: "#b1b8cf", border: "#44475a", input: "#68708c", primary: "#bd93f9", primaryForeground: "#282a36", destructive: "#ff5555" },
  { id: "nord", name: "Nord", background: "#2e3440", sidebar: "#272d38", surface: "#353d4b", elevated: "#3b4252", foreground: "#eceff4", muted: "#c0c8d6", border: "#4c566a", input: "#7b88a0", primary: "#88c0d0", primaryForeground: "#2e3440", destructive: "#bf616a" },
  { id: "solarized-dark", name: "Solarized Dark", background: "#002b36", sidebar: "#00232c", surface: "#073642", elevated: "#164653", foreground: "#c2d4d1", muted: "#9db4b1", border: "#32606a", input: "#648b91", primary: "#b58900", primaryForeground: "#002b36", destructive: "#dc322f" },
  { id: "one-dark", name: "One Dark", background: "#282c34", sidebar: "#21252b", surface: "#2c313a", elevated: "#353b45", foreground: "#abb2bf", muted: "#a1aab8", border: "#464e5c", input: "#697586", primary: "#61afef", primaryForeground: "#20242b", destructive: "#e06c75" },
  { id: "gruvbox-dark", name: "Gruvbox Dark", background: "#282828", sidebar: "#1d2021", surface: "#32302f", elevated: "#3c3836", foreground: "#ebdbb2", muted: "#c4b397", border: "#504945", input: "#837669", primary: "#fabd2f", primaryForeground: "#282828", destructive: "#fb4934" },
  { id: "tokyo-night", name: "Tokyo Night", background: "#1a1b26", sidebar: "#16161e", surface: "#202232", elevated: "#292e42", foreground: "#c0caf5", muted: "#a9b5d8", border: "#414868", input: "#6876a0", primary: "#7aa2f7", primaryForeground: "#1a1b26", destructive: "#f7768e" },
] satisfies Palette[]).map(editorTheme);
