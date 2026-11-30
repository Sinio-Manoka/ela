import { cloneElement, type ReactElement } from "react";

import { cn } from "@/lib/utils";

interface ChatActivityIndicatorProps {
  icon: ReactElement<{ className?: string }>;
  isGenerating: boolean;
  hasUnread?: boolean;
}

export function ChatActivityIndicator({
  icon,
  isGenerating,
  hasUnread = false,
}: ChatActivityIndicatorProps) {
  return (
    <span className="relative grid size-4 shrink-0 place-items-center">
      {icon}
      {isGenerating ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 grid place-items-center"
        >
          {cloneElement(icon, {
            className: cn(
              icon.props.className,
              "chat-icon-trace text-destructive opacity-100",
            ),
          })}
        </span>
      ) : hasUnread ? (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-destructive ring-1 ring-background"
        />
      ) : null}
    </span>
  );
}
