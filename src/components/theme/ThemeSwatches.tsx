import type { ElaTheme } from "@/lib/themes";

export function ThemeSwatches({ theme }: { theme: ElaTheme }) {
  return (
    <span className="flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {[theme.colors.sidebar, theme.colors.background, theme.colors.foreground, theme.colors.primary].map((color, index) => (
        <span key={index} className="size-2.5 rounded-full ring-1 ring-border" style={{ backgroundColor: color }} />
      ))}
    </span>
  );
}
