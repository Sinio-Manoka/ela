import { useMemo } from "react";
import type { Viewport } from "@xyflow/react";
import { useLayoutPreference } from "@/hooks/use-layout-preference";

export function useGraphViewport(key: string | null) {
  const [stored, save] = useLayoutPreference(key);
  const viewport = useMemo((): Viewport | undefined => {
    try {
      const value = JSON.parse(stored ?? "null") as Partial<Viewport> | null;
      if (value && typeof value.x === "number" && Number.isFinite(value.x) &&
          typeof value.y === "number" && Number.isFinite(value.y) &&
          typeof value.zoom === "number" && value.zoom > 0 && Number.isFinite(value.zoom)) {
        return { x: value.x, y: value.y, zoom: value.zoom };
      }
    } catch {
      // Start with a fitted graph if the saved viewport cannot be read.
    }
  }, [stored]);
  return { viewport, saveViewport: (next: Viewport) => save(JSON.stringify(next)) };
}
