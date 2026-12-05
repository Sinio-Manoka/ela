import type { ComponentProps } from "react";
import { useLayoutPreference } from "@/hooks/use-layout-preference";

type PersistentDetailsProps = Omit<ComponentProps<"details">, "open" | "onToggle"> & {
  preference: string;
};

export function PersistentDetails({ preference, ...props }: PersistentDetailsProps) {
  const [value, save] = useLayoutPreference(preference);
  const open = value === "true";
  return (
    <details
      {...props}
      key={preference}
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open !== open) save(String(event.currentTarget.open));
      }}
    />
  );
}
