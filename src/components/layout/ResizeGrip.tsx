import type { PointerEvent } from "react";
import { cn } from "@/lib/utils";

export function resizeGripPosition(event: PointerEvent<HTMLElement>, horizontal = false) {
  const bounds = event.currentTarget.getBoundingClientRect();
  const length = horizontal ? bounds.width : bounds.height;
  const position = horizontal ? event.clientX - bounds.left : event.clientY - bounds.top;
  return Math.min(length - 16, Math.max(16, position));
}

export function ResizeGrip({ position, horizontal = false }: {
  position: number | null;
  horizontal?: boolean;
}) {
  const offset = position === null ? "50%" : `${position}px`;
  return (
    <span aria-hidden="true" style={horizontal ? { left: offset } : { top: offset }}
      className={cn(
        "pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-foreground/60 transition-opacity duration-150",
        horizontal ? "top-1/2 h-1 w-5" : "left-1/2 h-5 w-1",
        position === null ? "opacity-0" : "opacity-100",
        "group-data-[separator=active]/resize:bg-primary group-data-[separator=active]/resize:opacity-100",
      )} />
  );
}
