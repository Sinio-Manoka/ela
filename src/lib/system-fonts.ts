import { invoke, isTauri } from "@tauri-apps/api/core";

export interface AvailableFont {
  id: string;
  name: string;
  stack: string;
  bundled?: boolean;
}

export const BUNDLED_FONTS: readonly AvailableFont[] = [
  {
    id: "space-grotesk",
    name: "Space Grotesk",
    stack:
      '"Space Grotesk Variable", "Segoe UI Variable", -apple-system, sans-serif',
    bundled: true,
  },
  {
    id: "inter",
    name: "Inter",
    stack: '"Inter Variable", "Segoe UI Variable", -apple-system, sans-serif',
    bundled: true,
  },
  {
    id: "dm-sans",
    name: "DM Sans",
    stack: '"DM Sans Variable", "Segoe UI Variable", -apple-system, sans-serif',
    bundled: true,
  },
  {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    stack: '"JetBrains Mono Variable", Consolas, monospace',
    bundled: true,
  },
  {
    id: "system",
    name: "System UI",
    stack:
      '"Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif',
    bundled: true,
  },
];

let cachedFonts: AvailableFont[] | null = null;

function mergeFamilies(families: string[]): AvailableFont[] {
  const byLowerName = new Map<string, AvailableFont>();
  for (const font of BUNDLED_FONTS) {
    byLowerName.set(font.name.toLowerCase(), font);
  }

  const sorted = [...families].sort((a, b) => a.localeCompare(b));
  for (const family of sorted) {
    const key = family.toLowerCase();
    if (byLowerName.has(key)) continue;
    const escaped = family.replace(/"/g, '\\"');
    byLowerName.set(key, {
      id: `sys:${family}`,
      name: family,
      stack: `"${escaped}", "Segoe UI Variable", -apple-system, sans-serif`,
    });
  }

  return Array.from(byLowerName.values());
}

export async function loadAvailableFonts(): Promise<AvailableFont[]> {
  if (cachedFonts) return cachedFonts;

  if (!isTauri()) {
    cachedFonts = [...BUNDLED_FONTS];
    return cachedFonts;
  }

  try {
    const families = await invoke<string[]>("list_system_fonts");
    cachedFonts = mergeFamilies(families);
  } catch {
    cachedFonts = [...BUNDLED_FONTS];
  }

  return cachedFonts;
}

export function resolveFontStack(fontId: string): string {
  const bundled = BUNDLED_FONTS.find((f) => f.id === fontId);
  if (bundled) return bundled.stack;

  if (fontId.startsWith("sys:")) {
    const family = fontId.slice(4).trim();
    if (family) {
      const escaped = family.replace(/"/g, '\\"');
      return `"${escaped}", "Segoe UI Variable", -apple-system, sans-serif`;
    }
  }

  return BUNDLED_FONTS[0].stack;
}
