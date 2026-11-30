import { useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export const settingsField = "flex h-7 w-full items-center gap-2 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/60 disabled:opacity-50";

export interface SettingOption {
  id: string;
  label: string;
  icon?: ReactNode;
}

export function SettingsChoice({ label, options, value, placeholder, disabled, searchable, onChange }: {
  label: string;
  options: SettingOption[];
  value: string;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.id === value);
  const trigger = (
    <button className={settingsField} type="button" aria-label={label} disabled={disabled || !options.length}>
      {selected?.icon}
      <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? placeholder ?? value}</span>
      <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
    </button>
  );
  const renderOption = (option: SettingOption) => (
    <>
      {option.icon}
      <span className="min-w-0 flex-1 truncate">{option.label}</span>
      {option.id === value && <Check className="size-3 shrink-0 text-primary" aria-hidden="true" />}
    </>
  );

  if (searchable) {
    return (
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>{trigger}</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className="z-50 w-(--radix-popover-trigger-width) rounded-lg bg-popover ring-1 ring-foreground/10">
            <Command label={`Search ${label.toLowerCase()}`}>
              <CommandInput placeholder="Search…" />
              <CommandList className="max-h-[min(15rem,calc(var(--radix-popover-content-available-height)-3rem))]">
                <CommandEmpty className="py-3 text-xs text-muted-foreground">No matches</CommandEmpty>
                {options.map((option) => (
                  <CommandItem key={option.id} value={option.id} keywords={[option.label]} className="px-2 text-xs" onSelect={() => {
                    onChange(option.id);
                    setOpen(false);
                  }}>{renderOption(option)}</CommandItem>
                ))}
              </CommandList>
            </Command>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((option) => (
          <DropdownMenuItem key={option.id} className="px-2 py-1.5 text-xs" onSelect={() => onChange(option.id)}>
            {renderOption(option)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
