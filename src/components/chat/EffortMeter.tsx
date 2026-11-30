import { cn } from "@/lib/utils";

export function EffortMeter({ count, level }: { count: number; level: number }) {
  return (
    <span aria-hidden="true" className="flex h-3 items-end gap-[2px]">
      {Array.from({ length: count }, (_, index) => (
        <span
          className={cn(
            "w-[3px] rounded-[1px] transition-colors duration-200",
            index <= level ? "bg-primary" : "bg-muted-foreground/25",
          )}
          key={index}
          style={{
            height: `${((index + 1) / count) * 100}%`,
            transitionDelay: `${(index <= level ? index : count - 1 - index) * 30}ms`,
          }}
        />
      ))}
    </span>
  );
}
