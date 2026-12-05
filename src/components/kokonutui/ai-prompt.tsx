"use client";

/**
 * @author: @kokonutui
 * @description: AI Prompt Input
 * @version: 2.0.0
 * @date: 2026-10-15
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  CornerDownLeft,
  FileText,
  Languages,
  Lightbulb,
  ListPlus,
  Paperclip,
  Plus,
  Slash,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PromptEditor, type PromptEditorHandle } from "@/components/chat/PromptEditor";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { EffortMeter } from "@/components/chat/EffortMeter";
import { cn, formatSize } from "@/lib/utils";
import { projectPathName, referenceAtCursor, type ProjectPathResults } from "@/lib/project-references";
import { useIconPack } from "@/lib/icon-packs";
import { pickChatAttachments, readChatAttachment, releaseChatAttachments, type SelectedAttachment } from "@/lib/backend/attachments";

export interface PromptSubOption {
  id: string;
  label: string;
  icon?: ReactNode;
  active?: boolean;
  toggle?: boolean;
  subOptions?: PromptSubOption[];
  onSelect: () => void | Promise<boolean>;
}

export interface PromptCommand {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  allowEmptySubmit?: boolean;
  /** Optional inline drill-down options (e.g. /permissions modes). */
  subOptions?: PromptSubOption[];
  onSelect?: () => void;
  panel?: ReactNode;
}

function findPromptItem(
  items: Array<PromptCommand | PromptSubOption>,
  id: string,
): PromptCommand | PromptSubOption | null {
  for (const item of items) {
    if (item.id === id) return item;
    const nested = item.subOptions
      ? findPromptItem(item.subOptions, id)
      : null;
    if (nested) return nested;
  }
  return null;
}

export interface PromptAttachment {
  id: string;
  file: File;
  sourceId?: string;
}

export interface PromptModel {
  name: string;
  label?: string;
  icon?: ReactNode;
  /** One line under the name in the menu. */
  description?: string;
  /**
   * Effort levels, lowest first, e.g. ["Low", "Medium", "High"]. Leave out
   * for a model without a thinking control: the Effort button hides.
   */
  efforts?: string[];
  /** Effort to start on when the model is picked fresh. */
  defaultEffort?: string;
}

interface AIPromptProps {
  models?: PromptModel[];
  modelValue?: string;
  onModelChange?: (model: string) => void;
  modelPicker?: ReactNode;
  providerPicker?: ReactNode;
  contextPicker?: ReactNode;
  /** Name of the model selected at first. */
  defaultModel?: string;
  placeholder?: string;
  /** One line above the box, e.g. a promo. Pass "" to hide the header. */
  headerText?: string;
  /** Label of the header button, which switches to `promotedModel`. */
  headerAction?: string;
  /** The model the header talks about; its icon leads the header. */
  promotedModel?: string;
  /**
   * Sends the message. Return a promise to show the Stop button until it
   * settles; `signal` aborts when the user presses Stop. Return `false` to
   * preserve the draft and attachments when the message cannot be sent.
   * Without it, the component plays a short pretend reply so the demo feels alive.
   */
  onSubmit?: (
    value: string,
    model: string,
    options: {
      /** The effort level, or null for a model without one. */
      effort: string | null;
      files: File[];
      sourceIds: (string | null)[];
      signal: AbortSignal;
      command: PromptCommand | null;
    }
  ) => unknown;
  /** Commands available from the slash menu. */
  commands?: PromptCommand[];
  /** Enable the "/" typing pop-up menu. Defaults to false (use the + menu instead). */
  slashMenu?: boolean;
  /** Called when the user presses Stop while a reply is in progress. */
  onStop?: () => void;
  /** Called with the files picked, dropped or pasted into the prompt. */
  onAttach?: (files: FileList | File[]) => void;
  onAttachmentError?: (error: unknown) => void;
  /** External responding flag (e.g. when Retry starts a turn outside the composer). */
  responding?: boolean;
  submissionBlocked?: boolean;
  initialText?: string;
  onTextChange?: (text: string) => void;
  findProjectReferences?: (query: string, limit: number) => Promise<ProjectPathResults>;
  /** Optional external draft injected into the textarea (e.g. when reverting a message). */
  draft?: { text: string; key: number } | null;
  /** Current effort, controlled by the chat when provided. */
  effortValue?: string | null;
  onEffortChange?: (effort: string | null) => void;
  className?: string;
  footerTools?: ReactNode;
  onQueue?: (text: string, effort: string | null) => boolean;
  queuePanel?: ReactNode;
}

const DEFAULT_COMMANDS: PromptCommand[] = [
  {
    id: "summarize",
    label: "Summarize",
    description: "Shorten text or files",
    icon: <AlignLeft className="size-4" />,
  },
  {
    id: "translate",
    label: "Translate",
    description: "Into another language",
    icon: <Languages className="size-4" />,
  },
  {
    id: "explain",
    label: "Explain",
    description: "Step by step, in plain words",
    icon: <Lightbulb className="size-4" />,
  },
  {
    id: "code",
    label: "Write code",
    description: "Functions, tests and fixes",
    icon: <Code2 className="size-4" />,
  },
];

const DEFAULT_MODELS: PromptModel[] = [
  {
    name: "Claude Opus 5.5",
    description: "Most capable, for complex work",
    efforts: ["Low", "Medium", "High", "Max"],
    defaultEffort: "High",
  },
  {
    name: "Claude Sonnet 5.5",
    description: "Fast and smart for everyday tasks",
    efforts: ["Low", "Medium", "High", "Max"],
    defaultEffort: "Medium",
  },
  {
    name: "Claude Fable 5.1",
    description: "Newest model, free to try this weekend",
    efforts: ["Low", "Medium", "High"],
    defaultEffort: "Medium",
  },
  {
    name: "Claude Haiku 5.5",
    description: "Fastest, no thinking step",
  },
];

/** Hints for the usual effort names; other names show without one. */
const EFFORT_HINTS: Record<string, string> = {
  Minimal: "Skips reasoning almost entirely",
  Low: "Answers right away",
  Medium: "Thinks briefly first",
  High: "Thinks longer on hard problems",
  Max: "No limit on thinking",
};

const effortsOf = (model: PromptModel | undefined) => model?.efforts ?? [];

const startEffort = (model: PromptModel | undefined) => {
  const efforts = effortsOf(model);
  if (efforts.length === 0) {
    return null;
  }
  return model?.defaultEffort && efforts.includes(model.defaultEffort)
    ? model.defaultEffort
    : (efforts[efforts.length - 1] ?? null);
};

/**
 * The effort to keep when switching models: the same level if the new model
 * has it, otherwise the one at the same height on its scale.
 */
function carryEffort(
  from: PromptModel | undefined,
  to: PromptModel,
  effort: string | null
) {
  const next = effortsOf(to);
  if (next.length === 0) {
    return null;
  }
  if (effort && next.includes(effort)) {
    return effort;
  }
  const previous = effortsOf(from);
  if (!effort || previous.length < 2) {
    return startEffort(to);
  }
  const share = previous.indexOf(effort) / (previous.length - 1);
  return next[Math.round(share * (next.length - 1))] ?? startEffort(to);
}

// Decorative: the icon sits next to the model name, which carries the label.
const CLAUDE_ICON = (
  <svg
    aria-hidden="true"
    fill="#D57156"
    height="1em"
    style={{ flex: "none", lineHeight: "1" }}
    viewBox="0 0 256 257"
    width="1em"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" />
  </svg>
);

const getModelIcon = (model: string) =>
  model.startsWith("Claude") ? (
    CLAUDE_ICON
  ) : (
    <Bot aria-hidden="true" className="h-4 w-4 opacity-50" />
  );

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const DEMO_REPLY_MS = 2400;
const WHITESPACE = /\s/;

const waitFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const id = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(id);
        resolve();
      },
      { once: true }
    );
  });

function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: PromptAttachment;
  onRemove: () => void;
}) {
  const { file } = attachment;
  const isImage = file.type.startsWith("image/");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Object URLs are created after mount and revoked on unmount, so a
  // removed chip doesn't keep its image in memory.
  useEffect(() => {
    if (!isImage) {
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, isImage]);

  return (
    <motion.li
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 hover:bg-accent/60"
      exit={{
        opacity: 0,
        filter: "blur(2px)",
        transition: { duration: 0.12, ease: EASE_OUT },
      }}
      initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
      layout="position"
      transition={{ duration: 0.2, ease: EASE_OUT }}
    >
      <span className="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground">
        {previewUrl ? (
          // biome-ignore lint/performance/noImgElement: object URL preview, nothing to optimise
          <img
            alt=""
            className="size-full object-cover"
            height={32}
            src={previewUrl}
            width={32}
          />
        ) : (
          <FileText aria-hidden="true" className="size-4" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-foreground" title={file.name}>{file.name}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{formatSize(file.size)}</span>
      <button
        aria-label={`Remove ${file.name}`}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
        onClick={onRemove}
        type="button"
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </motion.li>
  );
}

/** Bolds the part of the label the user has typed after "/". */
function MatchedLabel({ label, query }: { label: string; query: string }) {
  const start = query ? label.toLowerCase().indexOf(query) : -1;
  if (start < 0) {
    return <>{label}</>;
  }
  const end = start + query.length;
  return (
    <>
      {label.slice(0, start)}
      <span className="font-semibold text-foreground">
        {label.slice(start, end)}
      </span>
      {label.slice(end)}
    </>
  );
}

function CommandMenuHeader({
  activeSubCommand,
  title,
  onBack,
  panel,
}: {
  activeSubCommand: PromptCommand | PromptSubOption | null;
  title: string;
  onBack: () => void;
  panel: boolean;
}) {
  return (
    <div className="ml-auto flex min-w-0 items-center gap-3 text-[10px] text-muted-foreground/75">
      <span className="pointer-events-none absolute left-1/2 -translate-x-1/2">
        {activeSubCommand ? (
          <button
            className="pointer-events-auto inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            onClick={onBack}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" />
            <span className="max-w-28 truncate">{activeSubCommand.label}</span>
          </button>
        ) : (
          <span className="whitespace-nowrap text-[11px] font-medium text-muted-foreground">
            {title}
          </span>
        )}
      </span>
      {!panel && <span className="inline-flex items-center gap-1">
        <span className="inline-flex items-center gap-0.5 text-muted-foreground">
          <ArrowUp aria-hidden="true" className="size-3" />
          <ArrowDown aria-hidden="true" className="size-3" />
        </span>
        move
      </span>}
      {!panel && <span className="inline-flex items-center gap-1">
        <CornerDownLeft
          aria-hidden="true"
          className="size-3 text-muted-foreground"
        />
        pick
      </span>}
      <span className="inline-flex items-center gap-1">
        <X aria-hidden="true" className="size-3 text-muted-foreground" />
        close
      </span>
    </div>
  );
}

function CommandMenu({
  id,
  commands,
  activeSubCommand,
  query,
  activeIndex,
  label,
  status,
  panel,
  shouldReduceMotion,
  onHover,
  onSelect,
  onSelectSubOption,
}: {
  id: string;
  commands: PromptCommand[];
  activeSubCommand: PromptCommand | PromptSubOption | null;
  query: string | null;
  activeIndex: number;
  label: string;
  status?: string;
  panel?: ReactNode;
  shouldReduceMotion: boolean | null;
  onHover: (index: number) => void;
  onSelect: (command: PromptCommand) => void;
  onSelectSubOption: (option: PromptSubOption) => void;
}) {
  const subOptions = activeSubCommand?.subOptions ?? [];
  const optionRowClass =
    "box-border flex h-7 min-h-7 max-h-7 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2";
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = panel ? activeSubCommand?.id : undefined;

  useEffect(() => {
    if (panelId) panelRef.current?.focus();
  }, [panelId]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, activeSubCommand?.id, query]);

  return (
    <motion.div
      animate={{ height: "auto", opacity: 1 }}
      className="overflow-hidden"
      exit={{
        height: 0,
        opacity: 0,
        transition: {
          duration: shouldReduceMotion ? 0 : 0.14,
          ease: EASE_OUT,
        },
      }}
      initial={{ height: 0, opacity: 0 }}
      transition={{
        duration: shouldReduceMotion ? 0 : 0.18,
        ease: EASE_OUT,
      }}
    >
      <div className="px-1 pb-1.5">
        {/* The highlight follows the keyboard instantly, without a transition. */}
        {panel ? <div id={id} role="group" aria-label={activeSubCommand?.label ?? label}
          className="max-h-[202px] overflow-y-auto overscroll-contain outline-none" ref={panelRef} tabIndex={-1}>{panel}</div> : <div
          aria-label={activeSubCommand?.label ?? label}
          className="max-h-[202px] flex flex-col gap-0.5 overflow-y-auto overscroll-contain"
          id={id}
          ref={listRef}
          role="listbox"
        >
          {activeSubCommand
            ? subOptions.map((option, i) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: options are driven from the textarea with the arrow keys
                <div
                  aria-selected={i === activeIndex}
                  className={cn(
                    optionRowClass,
                    i === activeIndex && "bg-accent text-accent-foreground"
                  )}
                  id={`${id}-${option.id}`}
                  key={option.id}
                  onClick={() => void onSelectSubOption(option)}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerMove={() => onHover(i)}
                  role="option"
                  tabIndex={-1}
                >
                  {option.icon && (
                    <span className={cn(
                      "flex size-5 shrink-0 items-center justify-center [&_svg]:size-3.5",
                      option.toggle ? "text-primary" : "text-muted-foreground",
                    )}>
                      {option.icon}
                    </span>
                  )}
                  <span className="flex-1 text-xs text-foreground">
                    {option.label}
                  </span>
                  {option.toggle ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "ml-auto grid size-3.5 shrink-0 place-items-center rounded-[3px] border",
                        option.active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-transparent",
                      )}
                    >
                      {option.active && <Check className="size-2.5" />}
                    </span>
                  ) : option.active ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                  ) : null}
                </div>
              ))
            : commands.map((command, i) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: options are driven from the textarea with the arrow keys
                <div
                  aria-selected={i === activeIndex}
                  className={cn(
                    optionRowClass,
                    i === activeIndex && "bg-accent text-accent-foreground"
                  )}
                  id={`${id}-${command.id}`}
                  key={command.id}
                  onClick={() => onSelect(command)}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerMove={() => onHover(i)}
                  role="option"
                  tabIndex={-1}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-primary [&_svg]:size-3.5">
                    {command.icon ?? <Slash />}
                  </span>
                  <span className="min-w-0 truncate text-xs text-foreground" title={command.label}>
                    <MatchedLabel label={command.label} query={query ?? ""} />
                  </span>
                  {command.description && (
                    <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                      {command.description}
                    </span>
                  )}
                  {command.subOptions?.length || command.panel ? (
                    <ChevronRight
                      aria-hidden="true"
                      className="ml-auto size-3.5 shrink-0 text-muted-foreground/70"
                    />
                  ) : null}
                </div>
              ))}
        </div>}
        {status && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{status}</p>}
      </div>
    </motion.div>
  );
}

function CommandPill({
  command,
  onRemove,
}: {
  command: PromptCommand;
  onRemove: () => void;
}) {
  return (
    <motion.li
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-accent/70 pr-1 pl-2 text-xs text-foreground"
      exit={{
        opacity: 0,
        filter: "blur(2px)",
        transition: { duration: 0.12, ease: EASE_OUT },
      }}
      initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
      layout="position"
      transition={{ duration: 0.2, ease: EASE_OUT }}
    >
      <span aria-hidden="true" className="text-primary">
        /
      </span>
      {command.label}
      <button
        aria-label={`Remove ${command.label} command`}
        className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
        onClick={onRemove}
        type="button"
      >
        <X aria-hidden="true" className="size-3" />
      </button>
    </motion.li>
  );
}

function SendButton({
  responding,
  canSend,
  onSend,
  onStop,
}: {
  responding: boolean;
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
}) {
  // One button with two faces. The faces crossfade with a little blur, so
  // Send turning into Stop reads as the same control changing state.
  const face =
    "absolute inset-0 flex items-center justify-center transition-[opacity,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]";
  return (
    <button
      aria-label={responding ? "Stop response" : "Send message"}
      className={cn(
        "relative size-8 shrink-0 rounded-md",
        "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring",
        "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        // Fills in once there is something to send, so the button says
        // "ready" before it is pressed. Stop keeps the same fill.
        responding || canSend
          ? "bg-primary text-primary-foreground hover:bg-primary/90"
          : "bg-muted text-muted-foreground/50"
      )}
      disabled={!(responding || canSend)}
      onClick={responding ? onStop : onSend}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          face,
          responding ? "opacity-0 blur-[2px]" : "opacity-100 blur-0"
        )}
      >
        <ArrowUp className="size-4" strokeWidth={2.25} />
      </span>
      <span
        aria-hidden="true"
        className={cn(
          face,
          responding ? "opacity-100 blur-0" : "opacity-0 blur-[2px]"
        )}
      >
        <span className="size-2.5 rounded-[2px] bg-current" />
      </span>
    </button>
  );
}

function PromoHeader({
  model,
  text,
  action,
  canSwitch,
  inUse,
  onAction,
}: {
  model: string;
  text: string;
  action: string;
  /** False when the promoted model is not in the menu: no button then. */
  canSwitch: boolean;
  inUse: boolean;
  onAction: () => void;
}) {
  return (
    <div className="flex h-9 items-center gap-2 pr-1.5 pl-3 text-xs">
      <span className="flex size-3.5 shrink-0 items-center justify-center text-black dark:text-white [&_svg]:size-3.5">
        {getModelIcon(model)}
      </span>
      <p className="min-w-0 flex-1 truncate text-black/60 dark:text-white/60">
        {text}
      </p>
      {action && canSwitch && (
        <button
          className={cn(
            "flex h-6 shrink-0 items-center gap-1 rounded-full px-2 font-medium",
            "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
            "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-blue-500",
            inUse
              ? "text-black/40 dark:text-white/40"
              : "text-black hover:bg-black/5 dark:text-white dark:hover:bg-white/10"
          )}
          disabled={inUse}
          onClick={onAction}
          type="button"
        >
          {inUse ? (
            <>
              <Check aria-hidden="true" className="size-3" />
              In use
            </>
          ) : (
            action
          )}
        </button>
      )}
    </div>
  );
}

const ghostButton = cn(
  "flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-foreground/75",
  "hover:bg-accent/60 hover:text-foreground data-[state=open]:bg-accent/70 data-[state=open]:text-foreground",
  "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
  "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
);

const menuPanel =
  "origin-(--radix-dropdown-menu-content-transform-origin) rounded-lg border border-border bg-popover p-1";

function ModelMenu({
  models,
  selected,
  onSelect,
}: {
  models: PromptModel[];
  selected: string;
  onSelect: (model: PromptModel) => void;
}) {
  const current = models.find((model) => model.name === selected);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label="Model" className={cn(ghostButton, "group min-w-0 pr-2")} type="button">
          <span className="flex items-center [&_svg]:size-3.5">
            {current?.icon ?? getModelIcon(selected)}
          </span>
          {/* Only the name swaps; the chevron stays put. */}
          <span className="relative inline-grid min-w-0 max-w-36">
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                animate={{ opacity: 1, filter: "blur(0px)" }}
                className="col-start-1 row-start-1 truncate font-medium"
                exit={{ opacity: 0, filter: "blur(2px)" }}
                initial={{ opacity: 0, filter: "blur(2px)" }}
                key={selected}
                transition={{ duration: 0.15, ease: EASE_OUT }}
              >
                {current?.label ?? selected}
              </motion.span>
            </AnimatePresence>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-3 opacity-50 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:rotate-180"
          />
        </button>
      </DropdownMenuTrigger>
      {/* Opens upward, as the prompt sits at the bottom of a chat, and
          grows out of its trigger. */}
      <DropdownMenuContent
        align="start"
        className={cn(menuPanel, "max-h-72 w-72 overflow-y-auto")}
        side="top"
        sideOffset={8}
      >
        <DropdownMenuLabel className="px-2 pt-1.5 pb-1 font-normal text-[11px] text-muted-foreground">
          Model
        </DropdownMenuLabel>
        {models.map((model) => (
          <DropdownMenuItem
            className="flex items-center gap-2.5 rounded-md px-2 py-1.5"
            key={model.name}
            onSelect={() => onSelect(model)}
          >
            <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
              {model.icon ?? getModelIcon(model.name)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-foreground">
                {model.label ?? model.name}
              </span>
              {model.description && (
                <span className="block truncate text-[11px] text-muted-foreground">
                  {model.description}
                </span>
              )}
            </span>
            <Check
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-primary",
                model.name !== selected && "invisible"
              )}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How hard the model thinks. A separate control from the model, so it can
 * be turned up for one hard question without opening the model list.
 */
function EffortMenu({
  efforts,
  value,
  onChange,
}: {
  efforts: string[];
  value: string;
  onChange: (effort: string) => void;
}) {
  const level = Math.max(0, efforts.indexOf(value));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`Effort: ${value}. Change`}
          className={ghostButton}
          type="button"
        >
          <EffortMeter count={efforts.length} level={level} />
          <span className="tabular-nums">{value}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={cn(menuPanel, "w-60")}
        side="top"
        sideOffset={8}
      >
        <DropdownMenuLabel className="px-2 pt-1.5 pb-1 font-normal text-[11px] text-muted-foreground">
          Effort
        </DropdownMenuLabel>
        {/* Highest first, so the list reads like the bars: up is more. */}
        <DropdownMenuRadioGroup onValueChange={onChange} value={value}>
          {[...efforts].reverse().map((effort) => (
              <DropdownMenuRadioItem
                className="flex items-center gap-2.5 rounded-md py-1.5 pr-2 pl-2 [&>span:first-child]:hidden"
                key={effort}
                value={effort}
              >
                <EffortMeter count={efforts.length} level={efforts.indexOf(effort)} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs text-foreground">
                    {effort}
                  </span>
                  {EFFORT_HINTS[effort] && (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {EFFORT_HINTS[effort]}
                    </span>
                  )}
                </span>
                <Check
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 text-primary",
                    effort !== value && "invisible"
                  )}
                />
              </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function AI_Prompt({
  models = DEFAULT_MODELS,
  modelValue,
  onModelChange,
  modelPicker,
  providerPicker,
  contextPicker,
  defaultModel = "Claude Opus 5.5",
  placeholder = "Ask anything…",
  headerText = "Claude Fable 5.1 is free this weekend",
  headerAction = "Try it",
  promotedModel = "Claude Fable 5.1",
  onSubmit,
  onStop,
  onAttach,
  onAttachmentError,
  commands = DEFAULT_COMMANDS,
  slashMenu = false,
  responding: respondingProp,
  submissionBlocked = false,
  initialText = "",
  onTextChange,
  findProjectReferences,
  draft,
  effortValue,
  onEffortChange,
  className,
  footerTools,
  onQueue,
  queuePanel,
}: AIPromptProps) {
  const { pack } = useIconPack();
  const FolderIcon = pack.icons.folder;
  const [value, setValue] = useState(initialText);
  const updateText = useCallback((text: string) => {
    setValue(text);
    onTextChange?.(text);
  }, [onTextChange]);
  const [command, setCommand] = useState<PromptCommand | null>(null);
  const [activeMenuPath, setActiveMenuPath] = useState<string[]>([]);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [manualMenuOpen, setManualMenuOpen] = useState(false);
  const menuId = useId();
  const [caret, setCaret] = useState(initialText.length);
  const [referenceDismissed, setReferenceDismissed] = useState(true);
  const dismissedReferenceStart = useRef<number | null>(null);
  const [referencePage, setReferencePage] = useState<{ query: string; limit: number }>();
  const [referenceResult, setReferenceResult] = useState<{
    query: string;
    lookup: NonNullable<AIPromptProps["findProjectReferences"]>;
    result: ProjectPathResults | null;
    error: boolean;
  } | null>(null);
  const reference = findProjectReferences && !referenceDismissed ? referenceAtCursor(value, caret) : null;
  const referenceQuery = reference?.query;
  const referenceLimit = referencePage && referencePage.query === referenceQuery ? referencePage.limit : 24;
  const currentReferences = referenceResult?.query === referenceQuery &&
    referenceResult?.lookup === findProjectReferences ? referenceResult : null;
  const referenceMatches = currentReferences?.result?.items ?? [];
  useEffect(() => {
    if (referenceQuery === undefined || !findProjectReferences) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const search = () => {
      void findProjectReferences(referenceQuery, referenceLimit).then((result) => {
        if (!active) return;
        setReferenceResult({ query: referenceQuery, lookup: findProjectReferences, result, error: false });
        timer = setTimeout(search, result.indexing ? 300 : 2_000);
      }).catch(() => {
        if (active) setReferenceResult({ query: referenceQuery, lookup: findProjectReferences, result: null, error: true });
      });
    };
    timer = setTimeout(search, 80);
    return () => { active = false; clearTimeout(timer); };
  }, [referenceQuery, referenceLimit, findProjectReferences]);
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const pendingNativeFilesRef = useRef<SelectedAttachment[]>([]);
  const [addingAttachments, setAddingAttachments] = useState(false);
  const [internalResponding, setInternalResponding] = useState(false);
  const responding = Boolean(respondingProp || internalResponding);
  const [isDragging, setIsDragging] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const preparingAttachmentsRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dropTargetRef = useRef<HTMLDivElement | null>(null);
  const nextIdRef = useRef(0);
  const lastDraftKeyRef = useRef<number | null>(null);
  // The last message sent, for ↑ in an empty prompt (as in a terminal).
  const lastSentRef = useRef("");
  const editorRef = useRef<PromptEditorHandle>(null);
  // A default that is not in `models` would show a model the menu can't pick.
  const [preferredModel, setSelectedModel] = useState(() =>
    models.some((m) => m.name === defaultModel)
      ? defaultModel
      : (models[0]?.name ?? defaultModel)
  );
  const selectedModel = modelValue ?? (models.some((model) => model.name === preferredModel)
    ? preferredModel
    : models.some((model) => model.name === defaultModel)
      ? defaultModel
      : (models[0]?.name ?? defaultModel));
  const currentModel = models.find((m) => m.name === selectedModel);
  const [localEffort, setLocalEffort] = useState(() => startEffort(currentModel));
  const effortTouchedRef = useRef(false);
  const effort = effortValue === undefined ? localEffort : effortValue;
  const commitEffort = (next: string | null) => {
    effortTouchedRef.current = true;
    if (effortValue === undefined) setLocalEffort(next);
    onEffortChange?.(next);
  };
  const availableEfforts = effortsOf(currentModel);
  const effortCommand: PromptCommand | null = availableEfforts.length
    ? {
        id: "effort",
        label: "Effort",
        description: effort ? `Current: ${effort}` : "Choose reasoning effort",
        icon: (
          <EffortMeter
            count={availableEfforts.length}
            level={Math.max(0, availableEfforts.indexOf(effort ?? ""))}
          />
        ),
        subOptions: availableEfforts.map((level, index) => ({
          id: `effort-${level.toLowerCase()}`,
          label: level,
          icon: <EffortMeter count={availableEfforts.length} level={index} />,
          active: effort === level,
          onSelect: () => commitEffort(level),
        })),
      }
    : null;
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (effortValue !== undefined || effortTouchedRef.current) return;
    setLocalEffort(startEffort(currentModel));
  }, [currentModel?.name, currentModel?.defaultEffort, effortValue]);

  useEffect(() => {
    if (!draft || draft.key === lastDraftKeyRef.current) {
      return;
    }
    lastDraftKeyRef.current = draft.key;
    updateText(draft.text);
    setManualMenuOpen(false);
    setCommand(null);
    setActiveMenuPath([]);
    setMenuDismissed(true);
    setReferenceDismissed(true);
    requestAnimationFrame(() => editorRef.current?.focusEnd());
  }, [draft, updateText]);

  const pickModel = (next: PromptModel) => {
    commitEffort(carryEffort(currentModel, next, effort));
    setSelectedModel(next.name);
    onModelChange?.(next.name);
  };

  const addFiles = useCallback((files: FileList | File[], sourceIds: (string | undefined)[] = []) => {
    const list = Array.from(files);
    if (list.length === 0) {
      return;
    }
    onAttach?.(files);
    setAttachments((current) => [
      ...current,
      ...list.map((file, index) => {
        nextIdRef.current += 1;
        return { id: `attachment-${nextIdRef.current}`, file, sourceId: sourceIds[index] };
      }),
    ]);
  }, [onAttach]);

  const addNativeFiles = useCallback(async (selected: SelectedAttachment[]) => {
    if (!selected.length) return;
    try {
      const current = attachmentsRef.current.map(({ file }) => ({ name: file.name, size: file.size }));
      const all = [...current, ...pendingNativeFilesRef.current, ...selected];
      const pdfBytes = all.filter((file) => file.name.toLowerCase().endsWith(".pdf"))
        .reduce((sum, file) => sum + file.size, 0);
      const textBytes = all.filter((file) => !file.name.toLowerCase().endsWith(".pdf"))
        .reduce((sum, file) => sum + file.size, 0);
      if (all.length > 12 || pdfBytes > 10 * 1024 * 1024 || textBytes > 512 * 1024) {
        throw new Error("Selected attachments exceed the per-message size limit.");
      }
      pendingNativeFilesRef.current.push(...selected);
      setAddingAttachments(true);
      const files = await Promise.all(selected.map(async ({ id, name }) => {
        const bytes = await readChatAttachment(id);
        return new File([bytes], name, { type: name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/plain" });
      }));
      addFiles(files, selected.map(({ id }) => id));
    } catch (error) {
      await releaseChatAttachments(selected.map(({ id }) => id)).catch((releaseError: unknown) => onAttachmentError?.(releaseError));
      onAttachmentError?.(error);
    } finally {
      const ids = new Set(selected.map(({ id }) => id));
      pendingNativeFilesRef.current = pendingNativeFilesRef.current.filter(({ id }) => !ids.has(id));
      setAddingAttachments(pendingNativeFilesRef.current.length > 0);
    }
  }, [addFiles, onAttachmentError]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlistenDrop: (() => void) | undefined;
    let unlistenDrag: (() => void) | undefined;
    const inside = (position: { x: number; y: number }) => {
      const rect = dropTargetRef.current?.getBoundingClientRect();
      const x = position.x / window.devicePixelRatio;
      const y = position.y / window.devicePixelRatio;
      return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    void listen<{ files?: SelectedAttachment[]; error?: unknown; position: { x: number; y: number } }>(
      "ela://attachment-drop",
      (event) => {
        if (!inside(event.payload.position)) {
          if (event.payload.files) void releaseChatAttachments(event.payload.files.map(({ id }) => id))
            .catch((error: unknown) => onAttachmentError?.(error));
          return;
        }
        if (event.payload.error) onAttachmentError?.(event.payload.error);
        else if (event.payload.files) void addNativeFiles(event.payload.files);
      },
    ).then((unlisten) => { if (disposed) unlisten(); else unlistenDrop = unlisten; })
      .catch((error: unknown) => onAttachmentError?.(error));
    void getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      setIsDragging((payload.type === "enter" || payload.type === "over") && inside(payload.position));
    }).then((unlisten) => { if (disposed) unlisten(); else unlistenDrag = unlisten; })
      .catch((error: unknown) => onAttachmentError?.(error));
    return () => { disposed = true; unlistenDrop?.(); unlistenDrag?.(); };
  }, [addNativeFiles, onAttachmentError]);

  const removeAttachment = (id: string) => {
    const sourceId = attachments.find((attachment) => attachment.id === id)?.sourceId;
    if (sourceId) void releaseChatAttachments([sourceId]).catch((error: unknown) => onAttachmentError?.(error));
    setAttachments((current) => current.filter((a) => a.id !== id));
    editorRef.current?.focus();
  };

  // "/" at the very start opens the menu only when slashMenu is enabled.
  const slashQuery =
    slashMenu && !command && value.startsWith("/") && !WHITESPACE.test(value)
      ? value.slice(1).toLowerCase()
      : null;
  const canQueue = Boolean(onQueue && responding && value.trim() && slashQuery === null && !attachments.length && !command && !addingAttachments);
  const chooseFiles = () => {
    if (!isTauri()) {
      fileInputRef.current?.click();
      return;
    }
    void pickChatAttachments().then(addNativeFiles).catch((error: unknown) => onAttachmentError?.(error));
  };
  const availableCommands: PromptCommand[] = [
    { id: "@attach", label: "Attach files", icon: <Paperclip />, onSelect: chooseFiles },
    ...(attachments.length || addingAttachments ? [{
      id: "@attachments", label: "Attachments", icon: <FileText />,
      description: addingAttachments ? "Adding files…" : `${attachments.length} attached`,
      panel: <ul className="space-y-0.5">
        {attachments.map((attachment) => <AttachmentChip attachment={attachment} key={attachment.id}
          onRemove={() => removeAttachment(attachment.id)} />)}
        {addingAttachments && <li role="status" className="px-2 py-1 text-xs text-muted-foreground">Adding files…</li>}
      </ul>,
    }] : []),
    ...commands.filter((item) => !effortCommand || item.id !== "effort"),
    ...(effortCommand ? [effortCommand] : []),
  ];
  const activeSubCommand = !reference && activeMenuPath.length
    ? findPromptItem(availableCommands, activeMenuPath[activeMenuPath.length - 1]!)
    : null;
  const matches: PromptCommand[] = reference
    ? [...referenceMatches.map((item) => ({
        id: encodeURIComponent(item.path),
        label: projectPathName(item.path),
        description: item.path.includes("/") ? item.path.split("/").slice(0, -1).join(" › ") : undefined,
        icon: item.directory ? <FolderIcon /> : <FileText />,
      })), ...(currentReferences?.result?.hasMore ? [{ id: "@more-project-files", label: "Show more results", icon: <Plus /> }] : [])]
    : manualMenuOpen ? availableCommands
      : slashQuery === null
      ? []
    : availableCommands.filter((c) => c.label.toLowerCase().includes(slashQuery));
  const subOptions = activeSubCommand?.subOptions ?? [];
  const activePanel = activeSubCommand && "panel" in activeSubCommand ? activeSubCommand.panel : undefined;
  const menuItemCount = activeSubCommand ? subOptions.length : matches.length;
  const menuOpen = Boolean(reference) ||
    (!menuDismissed && (activeSubCommand ? Boolean(activePanel) || subOptions.length > 0 : matches.length > 0));
  const activeIndex = Math.max(0, Math.min(menuIndex, menuItemCount - 1));

  const pickCommand = (picked: PromptCommand) => {
    if (reference) {
      if (picked.id === "@more-project-files") {
        setReferencePage({ query: reference.query, limit: referenceLimit + 24 });
        return;
      }
      const path = referenceMatches.find((item) => item.path === decodeURIComponent(picked.id));
      if (path) {
        editorRef.current?.insertReference(reference.start, reference.end, path);
        setReferenceDismissed(true);
      }
      return;
    }
    if (picked.subOptions?.length || picked.panel) {
      if (picked.panel && slashQuery !== null) {
        updateText("");
        setManualMenuOpen(true);
      }
      setActiveMenuPath([picked.id]);
      setMenuDismissed(false);
      setMenuIndex(
        Math.max(
          0,
          picked.subOptions?.findIndex((o) => o.active) ?? 0
        )
      );
      editorRef.current?.focus();
      return;
    }
    if (picked.onSelect) {
      setManualMenuOpen(false);
      setMenuDismissed(true);
      if (slashQuery !== null) updateText("");
      picked.onSelect();
      return;
    }
    setCommand(picked);
    setManualMenuOpen(false);
    setActiveMenuPath([]);
    if (slashQuery !== null) updateText("");
    setMenuIndex(0);
    editorRef.current?.focus();
  };

  const pickSubOption = async (option: PromptSubOption) => {
    const selected = await option.onSelect();
    if (selected === false) return;
    if (option.subOptions?.length) {
      setActiveMenuPath((path) => [...path, option.id]);
      setMenuIndex(
        Math.max(0, option.subOptions.findIndex((child) => child.active)),
      );
      editorRef.current?.focus();
      return;
    }
    if (option.toggle) {
      editorRef.current?.focus();
      return;
    }
    setActiveMenuPath([]);
    setManualMenuOpen(false);
    if (slashQuery !== null) updateText("");
    setMenuIndex(0);
    setMenuDismissed(true);
    editorRef.current?.focus();
  };

  // A dropped screenshot with no text is still a message.
  const canSend =
    (value.trim().length > 0 ||
      attachments.length > 0 ||
      command?.allowEmptySubmit === true) &&
    !responding &&
    !submissionBlocked &&
    !addingAttachments;

  const submit = async () => {
    if (canQueue && onQueue?.(value.trim(), effort ?? null)) {
      updateText("");
      setManualMenuOpen(false);
      setActiveMenuPath([]);
      return;
    }
    if (!canSend) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const sentAttachments = attachments;
    const files = attachments.map((a) => a.file);
    preparingAttachmentsRef.current = files.length > 0;
    const sentCommand = command;
    lastSentRef.current = value;
    updateText("");
    setAttachments([]);
    setCommand(null);
    setActiveMenuPath([]);
    setInternalResponding(true);
    try {
      const result = await (onSubmit
        ? onSubmit(value, selectedModel, {
            effort,
            files,
            sourceIds: sentAttachments.map((attachment) => attachment.sourceId ?? null),
            signal: controller.signal,
            command: sentCommand,
          })
        : waitFor(DEMO_REPLY_MS, controller.signal));
      if (result === false && !controller.signal.aborted) {
        updateText(value);
        setAttachments(sentAttachments);
        setCommand(sentCommand);
      } else {
        const ids = sentAttachments.flatMap((attachment) => attachment.sourceId ? [attachment.sourceId] : []);
        if (ids.length) void releaseChatAttachments(ids).catch((error: unknown) => onAttachmentError?.(error));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        preparingAttachmentsRef.current = false;
        setInternalResponding(false);
      }
    }
  };

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    preparingAttachmentsRef.current = false;
    setInternalResponding(false);
    onStop?.();
    editorRef.current?.focus();
  };

  const handleMenuKey = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && menuItemCount > 0) {
      e.preventDefault();
      setMenuIndex((activeIndex + step + menuItemCount) % menuItemCount);
      return true;
    }
    if (menuItemCount && (e.key === "Enter" || e.key === "Tab")) {
      e.preventDefault();
      if (activeSubCommand) {
        const chosen = subOptions[activeIndex];
        if (chosen) void pickSubOption(chosen);
      } else {
        const chosen = matches[activeIndex];
        if (chosen) pickCommand(chosen);
      }
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (reference) {
        dismissedReferenceStart.current = reference.start;
        setReferenceDismissed(true);
      } else if (activeSubCommand) {
        setActiveMenuPath((path) => path.slice(0, -1));
        setMenuIndex(0);
        editorRef.current?.focus();
      } else {
        setMenuDismissed(true);
        setManualMenuOpen(false);
      }
      return true;
    }
    return false;
  };

  // ↑ in an empty prompt brings the last message back to edit.
  const recallLast = () => {
    updateText(lastSentRef.current);
    requestAnimationFrame(() => editorRef.current?.focusEnd());
  };

  const handleEmptyKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowUp" && lastSentRef.current) {
      e.preventDefault();
      recallLast();
      return true;
    }
    // Backspace in an empty prompt takes the command off first.
    if (e.key === "Backspace" && command) {
      e.preventDefault();
      setCommand(null);
      return true;
    }
    return false;
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    // Enter during IME composition confirms the candidate; it must not submit.
    if (e.isComposing) {
      return;
    }
    if (menuOpen && !(reference && e.key === "Enter" && e.shiftKey) && handleMenuKey(e)) {
      return;
    }
    if (value === "" && handleEmptyKey(e)) {
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && responding) {
      e.preventDefault();
      stop();
    }
  };

  const hasFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes("Files");

  const efforts = availableEfforts;
  return (
    <div
      ref={dropTargetRef}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setMenuDismissed(true);
        setManualMenuOpen(false);
        setActiveMenuPath([]);
        setReferenceDismissed(true);
      }}
      onKeyDown={(event) => {
        if (menuOpen && event.key === "Escape" && !event.defaultPrevented) handleMenuKey(event.nativeEvent);
      }}
      className={cn("relative w-full max-w-lg py-4", className)}
      onDragEnter={(e) => {
        if (hasFiles(e)) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setIsDragging(true);
        }
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <div className="rounded-[14px] border border-border/80 bg-sidebar p-1">
        {queuePanel && (
          <section aria-label="Queued messages" className="px-1">
            {queuePanel}
          </section>
        )}
        {(contextPicker || menuOpen) && (
          <div className="relative flex min-w-0 items-center gap-2 px-3 pt-1.5 pb-1">
            {contextPicker}
            {menuOpen && (
              <CommandMenuHeader
                activeSubCommand={activeSubCommand}
                title={reference ? "Project files" : "Commands"}
                panel={Boolean(activePanel)}
                onBack={() => {
                  setActiveMenuPath((path) => path.slice(0, -1));
                  setMenuIndex(0);
                  editorRef.current?.focus();
                }}
              />
            )}
          </div>
        )}
        {headerText && (
          <PromoHeader
            action={headerAction}
            canSwitch={models.some((m) => m.name === promotedModel)}
            inUse={selectedModel === promotedModel}
            model={promotedModel}
            onAction={() => {
              const promoted = models.find((m) => m.name === promotedModel);
              if (promoted) {
                pickModel(promoted);
              }
              editorRef.current?.focus();
            }}
            text={headerText}
          />
        )}
        <AnimatePresence initial={false}>
          {menuOpen && (
            <CommandMenu
              activeIndex={activeIndex}
              activeSubCommand={activeSubCommand}
              commands={matches}
              id={menuId}
              label={reference ? "Project references" : "Commands"}
              panel={activePanel}
              status={reference
                ? !currentReferences ? "Finding project files…" : currentReferences.error
                  ? "Could not load project files." : currentReferences.result?.indexing ? undefined
                    : currentReferences.result?.partial ? "Some workspace paths could not be read."
                      : !matches.length ? "No matching paths." : undefined
                : undefined}
              onHover={setMenuIndex}
              onSelect={pickCommand}
              onSelectSubOption={pickSubOption}
              query={referenceQuery ?? (manualMenuOpen ? null : slashQuery)}
              shouldReduceMotion={shouldReduceMotion}
            />
          )}
        </AnimatePresence>
        {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/noNoninteractiveElementInteractions: drop target for files; keyboard users have the attach button */}
        <div
          className={cn(
            "relative flex flex-col rounded-[10px] bg-card ring-1 ring-border",
            "transition-colors duration-150 has-[textarea:focus-visible]:ring-input",
            isDragging && "ring-primary/70"
          )}
        >
          <AnimatePresence initial={false}>
            {command && (
              <motion.div
                animate={{ height: "auto", opacity: 1 }}
                className="overflow-hidden"
                exit={{ height: 0, opacity: 0 }}
                initial={{ height: 0, opacity: 0 }}
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.2,
                  ease: EASE_OUT,
                }}
              >
                <ul
                  aria-label="Selected command"
                  className="flex flex-wrap gap-2 px-3 pt-3"
                >
                  <AnimatePresence initial={false} mode="popLayout">
                    {command && (
                      <CommandPill
                        command={command}
                        key={`command-${command.id}`}
                        onRemove={() => {
                          setCommand(null);
                          editorRef.current?.focus();
                        }}
                      />
                    )}
                  </AnimatePresence>
                </ul>
              </motion.div>
            )}
          </AnimatePresence>
          <PromptEditor
            activeOption={
              menuOpen && menuItemCount
                ? `${menuId}-${(activeSubCommand ? subOptions : matches)[activeIndex]?.id}`
                : undefined
            }
            controls={menuOpen ? menuId : undefined}
            onChange={(text, nextCaret) => {
              updateText(text);
              setManualMenuOpen(false);
              setActiveMenuPath([]);
              setMenuDismissed(false);
              setMenuIndex(0);
              setCaret(nextCaret);
              const nextReference = findProjectReferences ? referenceAtCursor(text, nextCaret) : null;
              if (!nextReference || nextReference.start !== dismissedReferenceStart.current) {
                dismissedReferenceStart.current = null;
                setReferenceDismissed(false);
              }
            }}
            onFocus={() => setMenuDismissed(false)}
            onKeyDown={handleKeyDown}
            onCaret={setCaret}
            onPasteFiles={addFiles}
            placeholder={
              internalResponding && !respondingProp && preparingAttachmentsRef.current
                ? "Preparing attachments… Esc to stop"
                : responding
                  ? "Replying… Esc to stop, or keep typing"
                  : placeholder
            }
            ref={editorRef}
            value={value}
          />

          <div className="flex items-center gap-1 px-2.5 pt-1 pb-2.5">
            <input
              ref={fileInputRef}
              aria-label="Choose attachment files"
              className="sr-only"
              tabIndex={-1}
              multiple
              onChange={(e) => {
                if (e.target.files?.length) {
                  addFiles(e.target.files);
                }
                e.target.value = "";
              }}
              type="file"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={attachments.length ? `Composer actions, ${attachments.length} attached` : "Composer actions"}
                  aria-expanded={menuOpen}
                  className={cn(
                    "relative mr-2 flex size-8 shrink-0 items-center justify-center rounded-md border border-border",
                    "text-foreground/75 hover:bg-accent/60 hover:text-foreground",
                    "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring",
                    "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  )}
                  onClick={() => {
                    const open = !menuOpen;
                    setManualMenuOpen(open);
                    setMenuDismissed(!open);
                    setActiveMenuPath([]);
                    setMenuIndex(0);
                    setReferenceDismissed(true);
                    if (open) editorRef.current?.focus();
                  }}
                  type="button"
                >
                  <Plus aria-hidden="true" className="size-4" />
                  {(attachments.length > 0 || addingAttachments) && <span
                    className="absolute -top-1 -right-1 min-w-3.5 rounded-full bg-primary px-0.5 text-center text-[9px] leading-3.5 text-primary-foreground tabular-nums"
                    aria-hidden="true">{attachments.length || "…"}</span>}
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">Composer actions</TooltipContent>
            </Tooltip>
            {modelPicker ?? (
              <>
                {providerPicker}
                <ModelMenu
                  models={models}
                  onSelect={pickModel}
                  selected={selectedModel}
                />
              </>
            )}
            {efforts.length > 0 && effort && (
              <EffortMenu
                efforts={efforts}
                onChange={commitEffort}
                value={effort}
              />
            )}
            <div className="flex-1" />
            {footerTools}
            {canQueue && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    aria-label="Queue message"
                    className="grid size-8 shrink-0 place-items-center rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => void submit()}
                    type="button"
                  >
                    <ListPlus aria-hidden="true" className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">Queue message</TooltipContent>
              </Tooltip>
            )}
            <SendButton
              canSend={canSend}
              onSend={submit}
              onStop={stop}
              responding={responding}
            />
          </div>

        </div>
      </div>
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 flex items-center justify-center rounded-[14px] border border-dashed border-primary/60 bg-card/90 text-xs text-foreground transition-opacity duration-150",
          isDragging ? "opacity-100" : "opacity-0",
        )}
      >
        Drop files to attach
      </div>
    </div>
  );
}
