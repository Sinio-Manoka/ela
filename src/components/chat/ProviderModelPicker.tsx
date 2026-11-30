import { useState } from "react";
import { Check, ChevronDown, ChevronLeft, LoaderCircle } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PromptModel } from "@/components/kokonutui/ai-prompt";
import type { AgentSource } from "@/lib/agent-catalog";
import { AgentIcon } from "@/components/chat/AgentPicker";
import { cn } from "@/lib/utils";

interface ProviderModelPickerProps {
  sources: AgentSource[];
  selected?: AgentSource;
  selectedModel: string;
  models: PromptModel[];
  disabled: boolean;
  loading: boolean;
  error?: string;
  historyFollows: boolean;
  onSelectProvider: (source: AgentSource) => void | Promise<boolean>;
  onSelectModel: (model: string) => void;
}

export function ProviderModelPicker({
  sources,
  selected,
  selectedModel,
  models,
  disabled,
  loading,
  error,
  historyFollows,
  onSelectProvider,
  onSelectModel,
}: ProviderModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const [transitionDirection, setTransitionDirection] = useState(1);
  const shouldReduceMotion = useReducedMotion();
  const providers = sources.filter(
    (source) => source.available || source.key === selected?.key,
  );
  const currentModel = models.find((model) => model.name === selectedModel);
  const panelVariants = {
    enter: (direction: number) => ({
      opacity: 0,
      x: shouldReduceMotion ? 0 : direction * 10,
    }),
    center: { opacity: 1, x: 0 },
    exit: (direction: number) => ({
      opacity: 0,
      x: shouldReduceMotion ? 0 : direction * -10,
    }),
  };

  return (
    <DropdownMenu
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) setTransitionDirection(1);
        setShowModels(false);
      }}
      open={open}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`Model: ${selected?.name ?? "select provider"}, ${currentModel?.label ?? currentModel?.name ?? "select model"}`}
          className={cn(
            "flex h-8 min-w-0 max-w-64 items-center gap-1.5 rounded-md px-2 text-xs text-foreground/75",
            "hover:bg-accent/60 hover:text-foreground data-[state=open]:bg-accent/70 data-[state=open]:text-foreground",
            "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
            "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring",
          )}
          disabled={disabled || (!selected && providers.length === 0)}
          title={selected?.name ?? "Choose provider"}
          type="button"
        >
          <AgentIcon source={selected} />
          <span className="shrink-0 text-[11px] text-muted-foreground">Model</span>
          <span className="min-w-0 truncate font-medium">
            {currentModel?.label ?? currentModel?.name ?? "Select"}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-72"
        side="top"
        sideOffset={8}
      >
        <AnimatePresence
          custom={transitionDirection}
          initial={false}
          mode="wait"
        >
          <motion.div
            animate="center"
            custom={transitionDirection}
            exit="exit"
            initial="enter"
            key={showModels ? "models" : "providers"}
            transition={{
              duration: shouldReduceMotion ? 0 : 0.16,
              ease: "easeOut",
            }}
            variants={panelVariants}
          >
            {showModels ? (
              <>
                <DropdownMenuItem
                  className="h-8 gap-1.5 px-2 py-0 text-xs text-muted-foreground"
                  onSelect={(event) => {
                    event.preventDefault();
                    setTransitionDirection(-1);
                    setShowModels(false);
                  }}
                >
                  <ChevronLeft aria-hidden="true" className="size-3.5" />
                  Providers
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="flex items-center gap-2 px-2 text-[11px] font-normal text-muted-foreground">
                  <AgentIcon source={selected} />
                  {selected?.name ?? "Models"}
                </DropdownMenuLabel>
                {loading && (
                  <DropdownMenuItem className="h-8 gap-2 px-2 py-0 text-xs" disabled>
                    <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
                    Loading models…
                  </DropdownMenuItem>
                )}
                {error && (
                  <DropdownMenuItem className="h-8 whitespace-normal px-2 py-0 text-xs text-destructive" disabled>
                    {error}
                  </DropdownMenuItem>
                )}
                {models.map((model) => (
                  <DropdownMenuItem
                    className="h-8 gap-2.5 px-2 py-0"
                    disabled={disabled}
                    key={model.name}
                    onSelect={() => onSelectModel(model.name)}
                    title={model.description ?? model.label ?? model.name}
                  >
                    {model.icon ?? <AgentIcon source={selected} />}
                    <span className="min-w-0 flex-1 truncate text-xs">
                      {model.label ?? model.name}
                    </span>
                    {model.name === selectedModel && (
                      <Check
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-primary"
                      />
                    )}
                  </DropdownMenuItem>
                ))}
              </>
            ) : (
              <>
                <DropdownMenuLabel className="px-2 text-[11px] font-normal text-muted-foreground">
                  Choose a provider
                  {historyFollows && (
                    <span className="mt-0.5 block text-[10px]">
                      Full chat history carries over on your next message
                    </span>
                  )}
                </DropdownMenuLabel>
                {providers.length === 0 && (
                  <DropdownMenuItem className="h-8 px-2 py-0 text-xs text-muted-foreground" disabled>
                    No providers are available
                  </DropdownMenuItem>
                )}
                {providers.map((source) => (
                  <DropdownMenuItem
                    className="h-8 gap-2.5 px-2 py-0"
                    disabled={disabled}
                    key={source.key}
                    onSelect={(event) => {
                      event.preventDefault();
                      const result = source.key === selected?.key
                        ? true
                        : onSelectProvider(source);
                      void Promise.resolve(result).then((success) => {
                        if (success === false) return;
                        setTransitionDirection(1);
                        setShowModels(true);
                      });
                    }}
                  >
                    <AgentIcon source={source} />
                    <span className="min-w-0 flex-1 truncate text-xs">
                      {source.name}
                    </span>
                    {source.key === selected?.key && (
                      <Check
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-primary"
                      />
                    )}
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </motion.div>
        </AnimatePresence>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
