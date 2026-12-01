import type { ElaTheme } from "./themes";

type Palette = {
  id: string;
  name: string;
  appearance?: "light" | "dark";
  defaultFont?: string;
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
    defaultFont: p.defaultFont ?? "inter",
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

// 96 modern dark and light palettes (combined with the 4 core Ela themes = 100 built-in themes).
export const EDITOR_THEMES: readonly ElaTheme[] = ([
  /* ---------- Classic & Modern Dark Themes (52) ---------- */
  { id: "ayu-dark", name: "Ayu Dark", background: "#0b0e14", sidebar: "#0d1017", surface: "#151a23", elevated: "#1d232e", foreground: "#bfbdb6", muted: "#8a9099", border: "#303846", input: "#566273", primary: "#e6b450", primaryForeground: "#0b0e14", destructive: "#f07178" },
  { id: "ayu-mirage", name: "Ayu Mirage", background: "#1f2430", sidebar: "#191e28", surface: "#242a38", elevated: "#2b3240", foreground: "#cbccc6", muted: "#a1a8b3", border: "#3d4759", input: "#68758a", primary: "#ffcc66", primaryForeground: "#1f2430", destructive: "#f28779" },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", background: "#1e1e2e", sidebar: "#181825", surface: "#242438", elevated: "#313244", foreground: "#cdd6f4", muted: "#a6adc8", border: "#45475a", input: "#6c7086", primary: "#cba6f7", primaryForeground: "#1e1e2e", destructive: "#f38ba8" },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato", background: "#24273a", sidebar: "#1e2030", surface: "#2a2e44", elevated: "#363a4f", foreground: "#cad3f5", muted: "#a5adcb", border: "#494d64", input: "#6e738d", primary: "#c6a0f6", primaryForeground: "#1e2030", destructive: "#ed8796" },
  { id: "catppuccin-frappe", name: "Catppuccin Frappé", background: "#303446", sidebar: "#292c3c", surface: "#363a4f", elevated: "#414559", foreground: "#c6d0f5", muted: "#a5adce", border: "#51576d", input: "#737994", primary: "#ca9ee6", primaryForeground: "#232634", destructive: "#e78284" },
  { id: "dracula", name: "Dracula", background: "#282a36", sidebar: "#21222c", surface: "#30323f", elevated: "#343746", foreground: "#f8f8f2", muted: "#b1b8cf", border: "#44475a", input: "#68708c", primary: "#bd93f9", primaryForeground: "#282a36", destructive: "#ff5555" },
  { id: "dracula-soft", name: "Dracula Soft", background: "#242632", sidebar: "#1e202a", surface: "#2c2f3d", elevated: "#35394a", foreground: "#eceff4", muted: "#a6aec7", border: "#454a5f", input: "#666e88", primary: "#c79bf9", primaryForeground: "#1e202a", destructive: "#f26d78" },
  { id: "nord", name: "Nord", background: "#2e3440", sidebar: "#272d38", surface: "#353d4b", elevated: "#3b4252", foreground: "#eceff4", muted: "#c0c8d6", border: "#4c566a", input: "#7b88a0", primary: "#88c0d0", primaryForeground: "#2e3440", destructive: "#bf616a" },
  { id: "solarized-dark", name: "Solarized Dark", background: "#002b36", sidebar: "#00232c", surface: "#073642", elevated: "#164653", foreground: "#c2d4d1", muted: "#9db4b1", border: "#32606a", input: "#648b91", primary: "#b58900", primaryForeground: "#002b36", destructive: "#dc322f" },
  { id: "one-dark", name: "One Dark", background: "#282c34", sidebar: "#21252b", surface: "#2c313a", elevated: "#353b45", foreground: "#abb2bf", muted: "#a1aab8", border: "#464e5c", input: "#697586", primary: "#61afef", primaryForeground: "#20242b", destructive: "#e06c75" },
  { id: "one-dark-pro", name: "One Dark Pro", background: "#1e222a", sidebar: "#181b22", surface: "#252a34", elevated: "#2e3440", foreground: "#d0d7e2", muted: "#96a0b2", border: "#3b4252", input: "#5c667a", primary: "#56b6c2", primaryForeground: "#14181e", destructive: "#e06c75" },
  { id: "gruvbox-dark", name: "Gruvbox Dark", background: "#282828", sidebar: "#1d2021", surface: "#32302f", elevated: "#3c3836", foreground: "#ebdbb2", muted: "#c4b397", border: "#504945", input: "#837669", primary: "#fabd2f", primaryForeground: "#282828", destructive: "#fb4934" },
  { id: "gruvbox-material", name: "Gruvbox Material", background: "#292828", sidebar: "#202020", surface: "#32302f", elevated: "#3c3836", foreground: "#d4be98", muted: "#b09e82", border: "#504945", input: "#7c6f64", primary: "#e78a4e", primaryForeground: "#202020", destructive: "#ea6962" },
  { id: "tokyo-night", name: "Tokyo Night", background: "#1a1b26", sidebar: "#16161e", surface: "#202232", elevated: "#292e42", foreground: "#c0caf5", muted: "#a9b5d8", border: "#414868", input: "#6876a0", primary: "#7aa2f7", primaryForeground: "#1a1b26", destructive: "#f7768e" },
  { id: "tokyo-night-storm", name: "Tokyo Night Storm", background: "#24283b", sidebar: "#1f2335", surface: "#292e42", elevated: "#333952", foreground: "#c0caf5", muted: "#a4afd6", border: "#414868", input: "#69759e", primary: "#7dcfff", primaryForeground: "#1a1e2e", destructive: "#f7768e" },
  { id: "tokyo-night-moon", name: "Tokyo Night Moon", background: "#222436", sidebar: "#1e2030", surface: "#292c42", elevated: "#323650", foreground: "#c8d3f5", muted: "#a4b0d6", border: "#444a73", input: "#6b74a0", primary: "#c099ff", primaryForeground: "#1b1d2b", destructive: "#ff757f" },
  { id: "rose-pine", name: "Rosé Pine", background: "#191724", sidebar: "#15131f", surface: "#1f1d2e", elevated: "#26233a", foreground: "#e0def4", muted: "#a8a3c2", border: "#403d52", input: "#6e6a86", primary: "#ebbcba", primaryForeground: "#191724", destructive: "#eb6f92" },
  { id: "rose-pine-moon", name: "Rosé Pine Moon", background: "#232136", sidebar: "#1d1b2d", surface: "#2a273f", elevated: "#34304c", foreground: "#e0def4", muted: "#aca7c9", border: "#44415a", input: "#6e6a86", primary: "#ea9a97", primaryForeground: "#1d1b2d", destructive: "#eb6f92" },
  { id: "kanagawa-wave", name: "Kanagawa Wave", background: "#1f1f28", sidebar: "#16161d", surface: "#2a2a37", elevated: "#363646", foreground: "#dcd7ba", muted: "#aba693", border: "#49495c", input: "#727169", primary: "#7e9cd8", primaryForeground: "#16161d", destructive: "#e82424" },
  { id: "kanagawa-dragon", name: "Kanagawa Dragon", background: "#181616", sidebar: "#12120f", surface: "#222020", elevated: "#2d2a2a", foreground: "#c5c9c5", muted: "#a0a59f", border: "#444040", input: "#737c73", primary: "#c4746e", primaryForeground: "#181616", destructive: "#e46876" },
  { id: "everforest-dark", name: "Everforest Dark", background: "#2d353b", sidebar: "#272e33", surface: "#343f44", elevated: "#3d484d", foreground: "#d3c6aa", muted: "#aeb5a0", border: "#4f585e", input: "#7a8478", primary: "#a7c080", primaryForeground: "#232a2e", destructive: "#e67e80" },
  { id: "everforest-dark-hard", name: "Everforest Hard", background: "#232a2e", sidebar: "#1e2326", surface: "#2d353b", elevated: "#374145", foreground: "#d3c6aa", muted: "#a6ae9b", border: "#495156", input: "#7a8478", primary: "#83c092", primaryForeground: "#1e2326", destructive: "#e67e80" },
  { id: "github-dark", name: "GitHub Dark", background: "#0d1117", sidebar: "#090d13", surface: "#161b22", elevated: "#21262d", foreground: "#e6edf3", muted: "#8b949e", border: "#30363d", input: "#484f58", primary: "#58a6ff", primaryForeground: "#0d1117", destructive: "#f85149" },
  { id: "github-dark-dimmed", name: "GitHub Dimmed", background: "#22272e", sidebar: "#1c2128", surface: "#2d333b", elevated: "#373e47", foreground: "#cdd9e5", muted: "#98a4b3", border: "#444c56", input: "#636e7b", primary: "#539bf5", primaryForeground: "#141920", destructive: "#f47067" },
  { id: "github-dark-hc", name: "GitHub Dark HC", background: "#0a0c10", sidebar: "#05070a", surface: "#141820", elevated: "#212630", foreground: "#f0f3f6", muted: "#a8b1bd", border: "#484f58", input: "#7a828e", primary: "#71b7ff", primaryForeground: "#0a0c10", destructive: "#ff6a69" },
  { id: "monokai-pro", name: "Monokai Pro", background: "#2d2a2e", sidebar: "#221f22", surface: "#363338", elevated: "#403e41", foreground: "#fcfcfa", muted: "#b4b0b5", border: "#524f54", input: "#78757a", primary: "#ffd866", primaryForeground: "#221f22", destructive: "#ff6188" },
  { id: "monokai-ristretto", name: "Monokai Ristretto", background: "#2c2525", sidebar: "#211c1c", surface: "#362e2e", elevated: "#423838", foreground: "#fff1f3", muted: "#baa9ab", border: "#554848", input: "#7c6b6b", primary: "#f9cc6c", primaryForeground: "#211c1c", destructive: "#fd6883" },
  { id: "monokai-spectrum", name: "Monokai Spectrum", background: "#222222", sidebar: "#191919", surface: "#2c2c2c", elevated: "#363636", foreground: "#f7f1ff", muted: "#afa8b8", border: "#4a4a4a", input: "#6e6e6e", primary: "#fce566", primaryForeground: "#191919", destructive: "#fc618d" },
  { id: "synthwave-84", name: "SynthWave '84", background: "#262335", sidebar: "#1e1b2c", surface: "#2e2a42", elevated: "#383350", foreground: "#f4f2ff", muted: "#b4aed4", border: "#4f486e", input: "#766e9e", primary: "#ff7edb", primaryForeground: "#1e1b2c", destructive: "#fe4450" },
  { id: "night-owl", name: "Night Owl", background: "#011627", sidebar: "#01111d", surface: "#0b2239", elevated: "#132f4c", foreground: "#d6deeb", muted: "#8ca6bf", border: "#234361", input: "#45688a", primary: "#82aaff", primaryForeground: "#011627", destructive: "#ef5350" },
  { id: "shades-of-purple", name: "Shades of Purple", background: "#2d2b55", sidebar: "#222042", surface: "#353264", elevated: "#403c78", foreground: "#f5f4ff", muted: "#b8b4e3", border: "#555094", input: "#7a74bd", primary: "#fad000", primaryForeground: "#1e1c3a", destructive: "#ff628c" },
  { id: "cobalt2", name: "Cobalt2", background: "#193549", sidebar: "#132a3a", surface: "#20425a", elevated: "#28506c", foreground: "#f2f7fc", muted: "#a5c3d9", border: "#356384", input: "#5685a8", primary: "#ffc600", primaryForeground: "#132a3a", destructive: "#ff628c" },
  { id: "material-oceanic", name: "Material Oceanic", background: "#263238", sidebar: "#1e272c", surface: "#2e3c43", elevated: "#37474f", foreground: "#eceff1", muted: "#a4b4bd", border: "#465963", input: "#697e8a", primary: "#80cbc4", primaryForeground: "#162024", destructive: "#ff5370" },
  { id: "material-palenight", name: "Material Palenight", background: "#292d3e", sidebar: "#212433", surface: "#32374c", elevated: "#3c425c", foreground: "#e4e8f7", muted: "#a6aec9", border: "#4a5170", input: "#6f779c", primary: "#c792ea", primaryForeground: "#1e2130", destructive: "#f07178" },
  { id: "horizon-dark", name: "Horizon Dark", background: "#1c1e26", sidebar: "#16181f", surface: "#232530", elevated: "#2e303e", foreground: "#ebe7e5", muted: "#aca6a4", border: "#3e4152", input: "#64687d", primary: "#e95678", primaryForeground: "#16181f", destructive: "#f43e5c" },
  { id: "poimandres", name: "Poimandres", background: "#1b1e28", sidebar: "#151821", surface: "#222633", elevated: "#2a2f40", foreground: "#e4f0fb", muted: "#9aa5be", border: "#3a4054", input: "#5d6580", primary: "#5de4c7", primaryForeground: "#151821", destructive: "#d0679d" },
  { id: "vesper", name: "Vesper", background: "#101010", sidebar: "#0b0b0b", surface: "#181818", elevated: "#222222", foreground: "#ececec", muted: "#9e9e9e", border: "#2e2e2e", input: "#525252", primary: "#ffc799", primaryForeground: "#101010", destructive: "#ff8080" },
  { id: "flexoki-dark", name: "Flexoki Dark", background: "#100f0f", sidebar: "#0b0a0a", surface: "#1c1b1a", elevated: "#282726", foreground: "#cecdc3", muted: "#9c9a92", border: "#383634", input: "#5e5c58", primary: "#da702c", primaryForeground: "#100f0f", destructive: "#d14d41" },
  { id: "oxocarbon-dark", name: "Oxocarbon Dark", background: "#161616", sidebar: "#101010", surface: "#1f1f1f", elevated: "#2a2a2a", foreground: "#f2f4f8", muted: "#a2a9b0", border: "#393939", input: "#5c5c5c", primary: "#78a9ff", primaryForeground: "#101010", destructive: "#ee5396" },
  { id: "moonfly", name: "Moonfly", background: "#080808", sidebar: "#040404", surface: "#121212", elevated: "#1c1c1c", foreground: "#e4e4e4", muted: "#9a9a9a", border: "#2e2e2e", input: "#545454", primary: "#80a0ff", primaryForeground: "#080808", destructive: "#ff5454" },
  { id: "nightfly", name: "Nightfly", background: "#011627", sidebar: "#010f1c", surface: "#092136", elevated: "#122e47", foreground: "#dce6f2", muted: "#8ea8c2", border: "#214261", input: "#45688a", primary: "#82aaff", primaryForeground: "#011627", destructive: "#fc514e" },
  { id: "cyberdream-dark", name: "Cyberdream Dark", background: "#16181a", sidebar: "#101214", surface: "#1e2124", elevated: "#282c30", foreground: "#ffffff", muted: "#9da4ad", border: "#383e45", input: "#5b646e", primary: "#5ef1ff", primaryForeground: "#101214", destructive: "#ff6e5e" },
  { id: "melange-dark", name: "Melange Dark", background: "#292522", sidebar: "#211d1a", surface: "#342f2b", elevated: "#403a35", foreground: "#ece1d7", muted: "#b6a89c", border: "#524a44", input: "#7a6f66", primary: "#ebc06d", primaryForeground: "#211d1a", destructive: "#d47766" },
  { id: "modus-vivendi", name: "Modus Vivendi", background: "#000000", sidebar: "#0a0a0a", surface: "#141414", elevated: "#1f1f1f", foreground: "#ffffff", muted: "#a6a6a6", border: "#383838", input: "#646464", primary: "#79a8ff", primaryForeground: "#000000", destructive: "#ff5f59" },
  { id: "bluloco-dark", name: "Bluloco Dark", background: "#282c34", sidebar: "#21252b", surface: "#303540", elevated: "#393f4d", foreground: "#e4e9f2", muted: "#9ea6b8", border: "#485061", input: "#6a748a", primary: "#3691ff", primaryForeground: "#0e131a", destructive: "#ff6480" },
  { id: "winter-is-coming-dark", name: "Winter Dark", background: "#011627", sidebar: "#01101d", surface: "#0a2238", elevated: "#14304a", foreground: "#d6deeb", muted: "#8ea8c4", border: "#254666", input: "#486b8c", primary: "#7fdbca", primaryForeground: "#011627", destructive: "#ef5350" },
  { id: "aura-dark", name: "Aura Dark", background: "#15141b", sidebar: "#100f15", surface: "#1d1b26", elevated: "#272433", foreground: "#edecee", muted: "#9e9aa8", border: "#39354a", input: "#5e5875", primary: "#a277ff", primaryForeground: "#100f15", destructive: "#ff6767" },
  { id: "andromeda", name: "Andromeda", background: "#23262e", sidebar: "#1c1f26", surface: "#2b2f3a", elevated: "#343947", foreground: "#e6edf5", muted: "#9da7b8", border: "#444b5c", input: "#667085", primary: "#00e8c6", primaryForeground: "#141a1c", destructive: "#ee5d43" },
  { id: "panda-dark", name: "Panda Dark", background: "#292a2b", sidebar: "#202122", surface: "#323436", elevated: "#3d3f42", foreground: "#e6e6e6", muted: "#a6a8ab", border: "#4c4f52", input: "#6f7378", primary: "#ff75b5", primaryForeground: "#1c181a", destructive: "#ff2c6d" },
  { id: "vercel-geist-dark", name: "Geist Dark", background: "#0a0a0a", sidebar: "#050505", surface: "#141414", elevated: "#1f1f1f", foreground: "#ededed", muted: "#999999", border: "#2e2e2e", input: "#525252", primary: "#ffffff", primaryForeground: "#0a0a0a", destructive: "#e5484d" },
  { id: "linear-dark", name: "Linear Dark", background: "#101116", sidebar: "#0b0c10", surface: "#171921", elevated: "#20232e", foreground: "#f0f2f7", muted: "#9197a8", border: "#2c3040", input: "#4d5368", primary: "#7c86ff", primaryForeground: "#0d0f1a", destructive: "#eb5757" },
  { id: "raycast-dark", name: "Raycast Dark", background: "#121214", sidebar: "#0c0c0e", surface: "#1a1a1f", elevated: "#24242b", foreground: "#f2f2f5", muted: "#9898a6", border: "#30303a", input: "#545463", primary: "#ff6363", primaryForeground: "#121214", destructive: "#ff4d4d" },

  /* ---------- Modern Light & White Themes (44) ---------- */
  { id: "catppuccin-latte", name: "Catppuccin Latte", appearance: "light", background: "#eff1f5", sidebar: "#e6e9ef", surface: "#ffffff", elevated: "#dce0e8", foreground: "#4c4f69", muted: "#5c5f77", border: "#bcc0cc", input: "#8c8fa1", primary: "#8839ef", primaryForeground: "#ffffff", destructive: "#d20f39" },
  { id: "ayu-light", name: "Ayu Light", appearance: "light", background: "#fafafa", sidebar: "#f3f4f5", surface: "#ffffff", elevated: "#edeff1", foreground: "#383e47", muted: "#616a75", border: "#dcdfe4", input: "#b4bac4", primary: "#a85c00", primaryForeground: "#ffffff", destructive: "#d93644" },
  { id: "tokyo-night-day", name: "Tokyo Night Day", appearance: "light", background: "#f2f3f7", sidebar: "#e6e8f0", surface: "#ffffff", elevated: "#dfe2ec", foreground: "#2c3452", muted: "#555e7d", border: "#c7cce0", input: "#9ba3bf", primary: "#2e65d9", primaryForeground: "#ffffff", destructive: "#c92a49" },
  { id: "rose-pine-dawn", name: "Rosé Pine Dawn", appearance: "light", background: "#faf4ed", sidebar: "#f2e9e1", surface: "#fffaf3", elevated: "#ebe0d6", foreground: "#46415c", muted: "#686280", border: "#dfdad9", input: "#b8b0b8", primary: "#a64d67", primaryForeground: "#ffffff", destructive: "#b43757" },
  { id: "github-light", name: "GitHub Light", appearance: "light", background: "#ffffff", sidebar: "#f6f8fa", surface: "#f9fbfd", elevated: "#eef2f6", foreground: "#1f2328", muted: "#59636e", border: "#d0d7de", input: "#afb8c1", primary: "#0969da", primaryForeground: "#ffffff", destructive: "#cf222e" },
  { id: "github-light-soft", name: "GitHub Light Soft", appearance: "light", background: "#f6f8fa", sidebar: "#eef1f5", surface: "#ffffff", elevated: "#e6ebf0", foreground: "#24292f", muted: "#57606a", border: "#d0d7de", input: "#aab3bd", primary: "#0969da", primaryForeground: "#ffffff", destructive: "#cf222e" },
  { id: "github-light-hc", name: "GitHub Light HC", appearance: "light", background: "#ffffff", sidebar: "#f4f6f8", surface: "#ffffff", elevated: "#e7ecf0", foreground: "#0e1116", muted: "#4b535d", border: "#88929d", input: "#66707a", primary: "#0349b4", primaryForeground: "#ffffff", destructive: "#a0111f" },
  { id: "one-light", name: "One Light", appearance: "light", background: "#fafafa", sidebar: "#f0f1f3", surface: "#ffffff", elevated: "#e8eaee", foreground: "#383a42", muted: "#626570", border: "#d8dbe0", input: "#aeb3bc", primary: "#3264d8", primaryForeground: "#ffffff", destructive: "#ca1243" },
  { id: "solarized-light", name: "Solarized Light", appearance: "light", background: "#fdf6e3", sidebar: "#eee8d5", surface: "#fffbf0", elevated: "#e6dfc9", foreground: "#384b52", muted: "#586e75", border: "#d8d0b8", input: "#b5ac94", primary: "#1a6fb5", primaryForeground: "#ffffff", destructive: "#c92b28" },
  { id: "gruvbox-light", name: "Gruvbox Light", appearance: "light", background: "#fbf1c7", sidebar: "#f2e5bc", surface: "#fff8db", elevated: "#ebdbb2", foreground: "#3c3836", muted: "#665c54", border: "#d5c4a1", input: "#bdae93", primary: "#af3a03", primaryForeground: "#ffffff", destructive: "#9d0006" },
  { id: "everforest-light", name: "Everforest Light", appearance: "light", background: "#fdf6e3", sidebar: "#f4f0d9", surface: "#fffbef", elevated: "#eae4cc", foreground: "#3d474d", muted: "#5c6a72", border: "#d9d3bc", input: "#b6b09a", primary: "#4f7a28", primaryForeground: "#ffffff", destructive: "#c43e48" },
  { id: "kanagawa-lotus", name: "Kanagawa Lotus", appearance: "light", background: "#f5f0d8", sidebar: "#ebe5c5", surface: "#fcf9ec", elevated: "#e5deb8", foreground: "#3b3a4a", muted: "#5d5b6e", border: "#d4cca8", input: "#b0a886", primary: "#435d8c", primaryForeground: "#ffffff", destructive: "#c23232" },
  { id: "nord-snow", name: "Nord Snow", appearance: "light", background: "#f5f7fa", sidebar: "#eceff4", surface: "#ffffff", elevated: "#e5e9f0", foreground: "#2e3440", muted: "#546075", border: "#d4dbe6", input: "#aeb9cc", primary: "#3b6594", primaryForeground: "#ffffff", destructive: "#b3444f" },
  { id: "alucard-light", name: "Alucard Light", appearance: "light", background: "#fffdf5", sidebar: "#f5f2e6", surface: "#ffffff", elevated: "#ebe6d8", foreground: "#282a36", muted: "#5d6073", border: "#ded9c8", input: "#b8b2a0", primary: "#644ac9", primaryForeground: "#ffffff", destructive: "#cb2a3d" },
  { id: "light-owl", name: "Light Owl", appearance: "light", background: "#fbfbfb", sidebar: "#f0f2f4", surface: "#ffffff", elevated: "#e6eaee", foreground: "#303b47", muted: "#576675", border: "#d6dde3", input: "#aeb8c2", primary: "#09787d", primaryForeground: "#ffffff", destructive: "#c72a2a" },
  { id: "flexoki-light", name: "Flexoki Light", appearance: "light", background: "#fffcf0", sidebar: "#f2f0e5", surface: "#fffef8", elevated: "#e6e4d9", foreground: "#100f0f", muted: "#5e5c56", border: "#dad8ce", input: "#b7b5ac", primary: "#20726b", primaryForeground: "#ffffff", destructive: "#af3029" },
  { id: "oxocarbon-light", name: "Oxocarbon Light", appearance: "light", background: "#ffffff", sidebar: "#f4f4f4", surface: "#f9f9f9", elevated: "#ebebeb", foreground: "#161616", muted: "#525252", border: "#dcdcdc", input: "#b8b8b8", primary: "#0f62fe", primaryForeground: "#ffffff", destructive: "#da1e28" },
  { id: "cyberdream-light", name: "Cyberdream Light", appearance: "light", background: "#ffffff", sidebar: "#f2f4f8", surface: "#f8fafc", elevated: "#e8edf5", foreground: "#16181a", muted: "#555d69", border: "#d4dce8", input: "#adb8c9", primary: "#0057d1", primaryForeground: "#ffffff", destructive: "#d11500" },
  { id: "melange-light", name: "Melange Light", appearance: "light", background: "#f5f2ee", sidebar: "#ebe6df", surface: "#fbf9f6", elevated: "#e3dcd4", foreground: "#362f2a", muted: "#615750", border: "#d4cbc0", input: "#b0a69b", primary: "#b84522", primaryForeground: "#ffffff", destructive: "#b82d2d" },
  { id: "modus-operandi", name: "Modus Operandi", appearance: "light", background: "#ffffff", sidebar: "#f2f2f2", surface: "#fafafa", elevated: "#e8e8e8", foreground: "#000000", muted: "#505050", border: "#c8c8c8", input: "#9e9e9e", primary: "#0031a9", primaryForeground: "#ffffff", destructive: "#a60000" },
  { id: "modus-operandi-tinted", name: "Modus Tinted", appearance: "light", background: "#fbf7f0", sidebar: "#efe9dd", surface: "#fffcf7", elevated: "#e6dfd2", foreground: "#000000", muted: "#545047", border: "#d4ccb8", input: "#aba390", primary: "#0031a9", primaryForeground: "#ffffff", destructive: "#a60000" },
  { id: "alabaster", name: "Alabaster", appearance: "light", background: "#f7f7f7", sidebar: "#ededed", surface: "#ffffff", elevated: "#e5e5e5", foreground: "#1a1a1a", muted: "#5c5c5c", border: "#d6d6d6", input: "#b0b0b0", primary: "#325cc0", primaryForeground: "#ffffff", destructive: "#aa3731" },
  { id: "quiet-light", name: "Quiet Light", appearance: "light", background: "#f5f5f5", sidebar: "#ebebef", surface: "#ffffff", elevated: "#e4e3ea", foreground: "#333333", muted: "#61616b", border: "#d6d5df", input: "#b0aebd", primary: "#7a3e9d", primaryForeground: "#ffffff", destructive: "#c42b3c" },
  { id: "bluloco-light", name: "Bluloco Light", appearance: "light", background: "#f9f9f9", sidebar: "#f0f1f4", surface: "#ffffff", elevated: "#e7e9ef", foreground: "#2c303a", muted: "#5c6270", border: "#d8dce5", input: "#b0b7c6", primary: "#275fe4", primaryForeground: "#ffffff", destructive: "#d52753" },
  { id: "horizon-bright", name: "Horizon Bright", appearance: "light", background: "#fdf4f1", sidebar: "#f6e7e2", surface: "#fffaf8", elevated: "#eedbd4", foreground: "#2b2326", muted: "#66565c", border: "#e3ccc4", input: "#c2a89f", primary: "#c41e4a", primaryForeground: "#ffffff", destructive: "#c91632" },
  { id: "material-lighter", name: "Material Lighter", appearance: "light", background: "#fafafa", sidebar: "#f0f2f2", surface: "#ffffff", elevated: "#e7ebeb", foreground: "#2c3b42", muted: "#586d75", border: "#d7dfe0", input: "#aebbc0", primary: "#00796b", primaryForeground: "#ffffff", destructive: "#d32f2f" },
  { id: "winter-is-coming-light", name: "Winter Light", appearance: "light", background: "#ffffff", sidebar: "#f3f6fa", surface: "#f8fafd", elevated: "#eaf0f7", foreground: "#1a2b3c", muted: "#526578", border: "#d2dce8", input: "#aab9cc", primary: "#005cc5", primaryForeground: "#ffffff", destructive: "#c92a2a" },
  { id: "monokai-pro-light", name: "Monokai Light", appearance: "light", background: "#faf6f5", sidebar: "#f2eae8", surface: "#ffffff", elevated: "#eae0dd", foreground: "#2d2a2e", muted: "#635c66", border: "#ded3d0", input: "#bab0ad", primary: "#b82e5c", primaryForeground: "#ffffff", destructive: "#cc2248" },
  { id: "zenwritten-light", name: "Zenwritten Light", appearance: "light", background: "#f2f2f2", sidebar: "#e8e8e8", surface: "#fafafa", elevated: "#dfdfdf", foreground: "#2c363c", muted: "#58636b", border: "#cfd4d8", input: "#a8b0b5", primary: "#2c363c", primaryForeground: "#ffffff", destructive: "#a8334c" },
  { id: "vercel-geist-light", name: "Geist Light", appearance: "light", background: "#ffffff", sidebar: "#fafafa", surface: "#ffffff", elevated: "#f2f2f2", foreground: "#171717", muted: "#5c5c5c", border: "#e5e5e5", input: "#c4c4c4", primary: "#171717", primaryForeground: "#ffffff", destructive: "#dc2626" },
  { id: "linear-light", name: "Linear Light", appearance: "light", background: "#ffffff", sidebar: "#f7f8fa", surface: "#fbfcfd", elevated: "#eef0f5", foreground: "#181a20", muted: "#5c6170", border: "#dfe2ea", input: "#bcc1cf", primary: "#4f5bd5", primaryForeground: "#ffffff", destructive: "#d92d20" },
  { id: "notion-light", name: "Notion Light", appearance: "light", background: "#ffffff", sidebar: "#f7f7f5", surface: "#fbfbfa", elevated: "#efefec", foreground: "#2f2f2d", muted: "#64635f", border: "#e3e2de", input: "#c4c3be", primary: "#1b6ec2", primaryForeground: "#ffffff", destructive: "#d44c47" },
  { id: "arc-light", name: "Arc Light", appearance: "light", background: "#f7f8fc", sidebar: "#eef0f8", surface: "#ffffff", elevated: "#e4e7f4", foreground: "#1d2233", muted: "#565d75", border: "#d5d9eb", input: "#b1b8d4", primary: "#3b5bdb", primaryForeground: "#ffffff", destructive: "#d6336c" },
  { id: "raycast-light", name: "Raycast Light", appearance: "light", background: "#fafafa", sidebar: "#f2f2f4", surface: "#ffffff", elevated: "#e9e9ed", foreground: "#18181b", muted: "#5b5b66", border: "#dcdce2", input: "#b8b8c2", primary: "#d92d20", primaryForeground: "#ffffff", destructive: "#c81e1e" },
  { id: "apple-snow", name: "Apple Snow", appearance: "light", defaultFont: "inter", background: "#ffffff", sidebar: "#f5f5f7", surface: "#fafafa", elevated: "#ededf0", foreground: "#1d1d1f", muted: "#5e5e63", border: "#dcdce0", input: "#bdbdc4", primary: "#0066cc", primaryForeground: "#ffffff", destructive: "#d70015" },
  { id: "swiss-chalk", name: "Swiss Chalk", appearance: "light", defaultFont: "space-grotesk", background: "#f9f9f7", sidebar: "#f1f1ed", surface: "#ffffff", elevated: "#e8e8e3", foreground: "#161614", muted: "#595952", border: "#dcdcd5", input: "#b8b8ae", primary: "#d71921", primaryForeground: "#ffffff", destructive: "#b91c1c" },
  { id: "ivory-ink", name: "Ivory Ink", appearance: "light", defaultFont: "dm-sans", background: "#faf8f2", sidebar: "#f2eee4", surface: "#fffefb", elevated: "#eae4d6", foreground: "#21201c", muted: "#5e5b52", border: "#ddd7c8", input: "#bab2a0", primary: "#1b5e3c", primaryForeground: "#ffffff", destructive: "#c23030" },
  { id: "porcelain-blue", name: "Porcelain Blue", appearance: "light", background: "#f6f9fc", sidebar: "#edf3f9", surface: "#ffffff", elevated: "#e2ecf6", foreground: "#162436", muted: "#50647a", border: "#d0deec", input: "#a8bed4", primary: "#1d4ed8", primaryForeground: "#ffffff", destructive: "#dc2626" },
  { id: "mint-paper", name: "Mint Paper", appearance: "light", background: "#f4faf7", sidebar: "#eaf4ef", surface: "#ffffff", elevated: "#dfede6", foreground: "#172b22", muted: "#4b6659", border: "#cce0d6", input: "#a2c2b2", primary: "#047857", primaryForeground: "#ffffff", destructive: "#dc2626" },
  { id: "lavender-mist", name: "Lavender Mist", appearance: "light", background: "#f8f6fc", sidebar: "#f0ecf8", surface: "#ffffff", elevated: "#e7e1f4", foreground: "#231c36", muted: "#5c5373", border: "#dad2ec", input: "#b7abd4", primary: "#6d28d9", primaryForeground: "#ffffff", destructive: "#d12755" },
  { id: "rose-quartz", name: "Rose Quartz", appearance: "light", background: "#fdf6f8", sidebar: "#f7ebef", surface: "#ffffff", elevated: "#f0dfe5", foreground: "#301b22", muted: "#6b5059", border: "#e6cfd7", input: "#c9aab5", primary: "#be123c", primaryForeground: "#ffffff", destructive: "#b91c1c" },
  { id: "sand-dune", name: "Sand Dune", appearance: "light", defaultFont: "dm-sans", background: "#faf6f0", sidebar: "#f2ebe0", surface: "#fffdfa", elevated: "#eae0d1", foreground: "#2c241b", muted: "#66594b", border: "#ded3c3", input: "#bdb09d", primary: "#b45309", primaryForeground: "#ffffff", destructive: "#c23030" },
  { id: "sky-frost", name: "Sky Frost", appearance: "light", background: "#f4f9fd", sidebar: "#e9f3fa", surface: "#ffffff", elevated: "#deecf6", foreground: "#13293d", muted: "#4c657a", border: "#cde0ee", input: "#a3c0d6", primary: "#0369a1", primaryForeground: "#ffffff", destructive: "#dc2626" },
  { id: "alabaster-sage", name: "Alabaster Sage", appearance: "light", background: "#f6f8f5", sidebar: "#ecf0ea", surface: "#ffffff", elevated: "#e2e8df", foreground: "#212920", muted: "#546152", border: "#d2dbd0", input: "#adbba9", primary: "#3f6212", primaryForeground: "#ffffff", destructive: "#c23030" },
] satisfies Palette[]).map(editorTheme);
