"use client";

/**
 * @author: @kokonutui
 * @description: AI Tool Calls
 * @version: 1.1.0
 * @date: 2026-10-31
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

import {
  CalendarCheck,
  ChevronRight,
  FileCode2,
  FileText,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import AICodeRun from "@/components/kokonutui/ai-code-run";
import { useLayoutPreference } from "@/hooks/use-layout-preference";

/**
 * The states an AI SDK tool part goes through, so `part.state` can be passed
 * straight in. `output-available`, `output-error` and `output-denied` end
 * a call; the rest show it running.
 */
export type ToolCallState =
  | "input-streaming"
  | "input-available"
  | "approval-requested"
  | "approval-responded"
  | "output-available"
  | "output-error"
  | "output-denied";

export interface ToolCallItem {
  /** Stable across renders, e.g. the part's `toolCallId`. */
  id: string;
  /** The tool's name, such as `web_search`. Picks the icon. */
  tool: string;
  /** While it runs, e.g. "Searching the web". Defaults to the tool's name. */
  running?: string;
  /** Once done, e.g. "Searched the web". Defaults to `running`. */
  done?: string;
  /** The main argument: a query, a URL, a file. */
  detail?: string;
  /** A short result, e.g. "8 results". */
  result?: string;
  /**
   * Where the call is. Give every call a state to drive the list from your
   * stream; leave them all out and the calls play through on `duration`.
   */
  state?: ToolCallState;
  /** Shown in place of the result when the call fails. */
  error?: string;
  /** Demo only: how long the call takes, in ms. */
  duration?: number;
  codeRun?: boolean;
  runDurationMs?: number;
  icon?: ReactNode;
}

export type ToolTraceItem =
  | { id: string; type: "text"; text: string }
  | { id: string; type: "tool"; call: ToolCallItem };

export interface AIToolCallsProps {
  /** The user's message, drawn as a bubble. Only the demo draws one by default. */
  prompt?: string;
  /** The calls in this reply, oldest first. Demo calls when omitted. */
  calls?: ToolCallItem[];
  /** Optional full chronological trace (intermediate narration + tool calls) shown when expanded. */
  trace?: ToolTraceItem[];
  /** Keep completed calls expanded while the surrounding assistant turn is still active. */
  keepOpen?: boolean;
  turnHistory?: { durationMs: number | null; preference?: string };
  /** The reply under the calls, shown once every call has ended. */
  answer?: ReactNode;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const FOLD_DELAY = 650;
const MAX_STACK_ICONS = 5;
const DEMO_DURATION = 1000;
const SEARCH_TOOL = /search|grep|glob|find/i;
const READ_TOOL = /read|fetch|page|open|cat|view/i;
const EDIT_TOOL = /edit|write|patch|file|diff|create/i;
const SHELL_TOOL = /bash|shell|command|exec|run|terminal/i;
const BOOK_TOOL = /calendar|availab|book/i;
const SEPARATORS = /[_-]+/g;

const DEMO_PROMPT = "Find me a quiet hotel in Alfama for Nov 14–16, under €200";

const DEMO_CALLS: ToolCallItem[] = [
  {
    id: "search",
    tool: "web_search",
    running: "Searching the web",
    done: "Searched the web",
    detail: "quiet hotels Alfama Lisbon",
    result: "8 results",
    duration: 1300,
  },
  {
    id: "read",
    tool: "read_page",
    running: "Reading",
    done: "Read",
    detail: "memmo-alfama.com/rooms",
    result: "1 page",
    duration: 900,
  },
  {
    id: "rooms",
    tool: "check_availability",
    running: "Checking rooms",
    done: "Checked rooms",
    detail: "Memmo Alfama · Nov 14–16",
    result: "€184 / night",
    duration: 1200,
  },
];

const DEMO_ANSWER =
  "Memmo Alfama has a terrace room free for Nov 14–16 at €184 a night. It sits on a pedestrian lane above the river, so it stays quiet after dark, and breakfast is included.";

const iconFor = (tool: string) => {
  if (SEARCH_TOOL.test(tool)) {
    return Search;
  }
  if (SHELL_TOOL.test(tool)) {
    return Terminal;
  }
  if (EDIT_TOOL.test(tool)) {
    return FileCode2;
  }
  if (READ_TOOL.test(tool)) {
    return FileText;
  }
  if (BOOK_TOOL.test(tool)) {
    return CalendarCheck;
  }
  return Wrench;
};

/** Accent-tinted badge for the folded icon stack. */
const tintFor = (_tool: string) =>
  "bg-primary/12 text-primary ring-primary/25";

/** Accent tint for tool icons in the open list. */
const inkFor = (_tool: string) => "text-primary";

const PATH_TOKEN = /^\/?(?:[A-Za-z]:)?[\\/]|^[A-Za-z]:[\\/]/;

/**
 * Shows files by name only: any absolute path in the text collapses to its
 * last segment. The caller keeps the full text for the hover title.
 */
const shortenPaths = (text: string) =>
  text
    .split(/(\s+)/)
    .map((token) => {
      if (!PATH_TOKEN.test(token) || token.includes("://")) {
        return token;
      }
      const parts = token.split(/[\\/]+/).filter(Boolean);
      return parts.length > 1 ? parts[parts.length - 1] : token;
    })
    .join("");

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const ended = (state?: ToolCallState) =>
  state === "output-available" ||
  state === "output-error" ||
  state === "output-denied";

const failed = (state?: ToolCallState) =>
  state === "output-error" || state === "output-denied";

const runningLabel = (call: ToolCallItem) =>
  call.running ?? call.tool.replace(SEPARATORS, " ");

/**
 * Plays calls one after another on their `duration`, as the states a stream
 * would give them. Only runs while `active`.
 */
function usePlayback(calls: ToolCallItem[], active: boolean) {
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    if (!active || current >= calls.length) {
      return;
    }
    const next = setTimeout(
      () => setCurrent((i) => i + 1),
      calls[current].duration ?? DEMO_DURATION
    );
    return () => clearTimeout(next);
  }, [active, current, calls]);

  return calls
    .slice(0, Math.min(current + 1, calls.length))
    .map<ToolCallItem>((call, i) => ({
      ...call,
      state: i < current ? "output-available" : "input-available",
    }));
}

/**
 * When each call started and ended, as this component saw it. Calls that
 * were already over when it mounted (an older message) have no times, so
 * their reply shows no duration rather than a wrong one.
 */
function useTimings(calls: ToolCallItem[]) {
  const times = useRef(new Map<string, { start?: number; end?: number }>());
  const mounted = useRef(false);
  const [now, setNow] = useState(0);
  const anyRunning = calls.some((call) => !ended(call.state));

  for (const call of calls) {
    const entry = times.current.get(call.id);
    if (!entry) {
      const fresh = mounted.current || !ended(call.state);
      times.current.set(call.id, fresh ? { start: performance.now() } : {});
    } else if (ended(call.state) && entry.start !== undefined && !entry.end) {
      entry.end = performance.now();
    }
  }

  useEffect(() => {
    mounted.current = true;
  }, []);

  useEffect(() => {
    if (!anyRunning) {
      return;
    }
    const tick = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(tick);
  }, [anyRunning]);

  const elapsed = (id: string) => {
    const entry = times.current.get(id);
    if (entry?.start === undefined) {
      return;
    }
    return (entry.end ?? Math.max(now, entry.start)) - entry.start;
  };

  return { elapsed };
}

/** A value, or the demo's when the component runs as the demo. */
function withDemo<T>(value: T | undefined, isDemo: boolean, demo: T) {
  return value ?? (isDemo ? demo : undefined);
}

/** The calls as they stand: from props when they carry states, else played. */
function useCalls(source: ToolCallItem[]) {
  const playing = source.every((call) => call.state === undefined);
  const played = usePlayback(source, playing);
  return playing ? played : source;
}

/** What the header and the screen reader line say about the calls. */
function summarize(
  calls: ToolCallItem[],
  elapsed: (id: string) => number | undefined
) {
  const finished = calls.length > 0 && calls.every((call) => ended(call.state));
  const failures = calls.filter((call) => failed(call.state)).length;
  const durations = calls.map((call) => elapsed(call.id));
  const timed = calls.length > 0 && durations.every((d) => d !== undefined);
  const noun = calls.length === 1 ? "tool" : "tools";
  const failedNote = failures > 0 ? `, ${failures} failed` : "";
  return {
    finished,
    summary: `Used ${calls.length} ${noun}${failedNote}`,
    total: timed
      ? durations.reduce<number>((sum, d) => sum + (d ?? 0), 0)
      : undefined,
    active: calls.find((call) => !ended(call.state)),
  };
}

/**
 * Folds the list away a beat after the last call ends, then shows the
 * answer. A reply that was already done when it mounted starts folded.
 */
function useFold(finished: boolean, keepOpen: boolean) {
  const [doneAtMount] = useState(finished && !keepOpen);
  const [open, setOpen] = useState(!finished || keepOpen);
  const [answered, setAnswered] = useState(finished && !keepOpen);

  useEffect(() => {
    if (keepOpen) {
      setOpen(true);
      setAnswered(false);
      return;
    }
    if (!finished) {
      setAnswered(false);
      return;
    }
    if (answered) {
      return;
    }
    const fold = setTimeout(() => {
      setOpen(false);
      setAnswered(true);
    }, FOLD_DELAY);
    return () => clearTimeout(fold);
  }, [finished, answered, keepOpen]);

  return { doneAtMount, open, setOpen, answered };
}

export default function AIToolCalls({
  prompt,
  calls: callsProp,
  trace,
  keepOpen = false,
  turnHistory,
  answer,
  className,
}: AIToolCallsProps) {
  const listId = useId();
  const isDemo = callsProp === undefined;
  const calls = useCalls(callsProp ?? DEMO_CALLS);
  const { elapsed } = useTimings(calls);
  const { finished, summary, total, active } = summarize(calls, elapsed);
  const { doneAtMount, open: defaultOpen, setOpen, answered } = useFold(finished, keepOpen);
  const [savedOpen, saveOpen] = useLayoutPreference(turnHistory?.preference ?? null);
  const open = finished && !keepOpen && savedOpen !== null ? savedOpen === "true" : defaultOpen;
  // The demo brings its own question and answer; a real reply only shows
  // what it's given, since the app draws the conversation around it.
  const shownPrompt = withDemo(prompt, isDemo, DEMO_PROMPT);
  const shownAnswer = withDemo(answer, isDemo, DEMO_ANSWER);

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn("flex w-full max-w-md flex-col gap-4", className)}
        data-state={finished ? "done" : "running"}
      >
        {shownPrompt ? (
          <p className="max-w-[85%] self-end text-pretty rounded-2xl rounded-br-md bg-zinc-100 px-3.5 py-2 text-[14px] text-zinc-800 leading-snug dark:bg-zinc-800 dark:text-zinc-100">
            {shownPrompt}
          </p>
        ) : null}

        <div>
          <button
            aria-controls={listId}
            aria-expanded={open}
            className="group flex h-7 items-center gap-2 rounded-md text-[13px] outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
            disabled={!finished || keepOpen || (Boolean(turnHistory) && calls.length === 0)}
            onClick={() => {
              if (turnHistory?.preference) saveOpen(String(!open));
              else setOpen(!open);
            }}
            type="button"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {finished && !turnHistory ? (
                <motion.span
                  animate={{ opacity: 1 }}
                  className="flex items-center"
                  initial={{ opacity: 0 }}
                  key="stack"
                  transition={{ duration: 0.2 }}
                >
                  <IconStack calls={calls} still={doneAtMount} />
                </motion.span>
              ) : !finished && (
                <motion.span
                  className="flex size-5 items-center justify-center"
                  exit={{ opacity: 0 }}
                  key="spin"
                >
                  <Spinner />
                </motion.span>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                className={cn(
                  "font-medium transition-colors duration-150",
                  finished
                    ? "text-muted-foreground group-hover:text-foreground"
                    : "text-foreground"
                )}
                exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
                initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
                key={finished ? "used" : "working"}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                {turnHistory ? "History" : finished ? summary : "Working"}
              </motion.span>
            </AnimatePresence>
            {(turnHistory ? turnHistory.durationMs : total) != null && (
              <span className="font-mono text-[11.5px] text-muted-foreground/75 tabular-nums">
                {seconds((turnHistory ? turnHistory.durationMs : total) ?? 0)}
              </span>
            )}
            {finished && calls.length > 0 && (
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-3.5 text-muted-foreground/75 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  open && "rotate-90"
                )}
              />
            )}
          </button>

          <AnimatePresence initial={false}>
            {open && calls.length > 0 && (
              <motion.div
                animate={{ height: "auto", opacity: 1 }}
                className="overflow-hidden"
                exit={{ height: 0, opacity: 0 }}
                id={listId}
                initial={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3, ease: EASE_OUT }}
              >
                <ol className="ml-[9.5px] border-l border-border pt-1 pl-[18px]">
                  <AnimatePresence initial={false}>
                    {trace && trace.length > 0
                      ? trace.map((entry) =>
                          entry.type === "tool" ? (
                            <CallRow
                              call={entry.call}
                              elapsed={elapsed(entry.call.id)}
                              key={entry.id}
                            />
                          ) : (
                            <motion.li
                              animate={{ height: "auto", opacity: 1 }}
                              className="list-none py-1 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground"
                              initial={{ height: 0, opacity: 0 }}
                              key={entry.id}
                              transition={{ duration: 0.2, ease: EASE_OUT }}
                            >
                              {entry.text}
                            </motion.li>
                          )
                        )
                      : calls.map((call) => (
                          <CallRow
                            call={call}
                            elapsed={elapsed(call.id)}
                            key={call.id}
                          />
                        ))}
                  </AnimatePresence>
                </ol>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <AnimatePresence>
          {answered && shownAnswer ? (
            <motion.div
              animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
              className="text-pretty text-[15px] text-zinc-800 leading-7 dark:text-zinc-200"
              initial={
                doneAtMount ? false : { opacity: 0, filter: "blur(4px)", y: 4 }
              }
              transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.1 }}
            >
              {shownAnswer}
            </motion.div>
          ) : null}
        </AnimatePresence>
        <p aria-live="polite" className="sr-only">
          {finished ? summary : active && runningLabel(active)}
        </p>
      </div>
    </MotionConfig>
  );
}

function IconStack({
  calls,
  still,
}: {
  calls: ToolCallItem[];
  still: boolean;
}) {
  const hidden = calls.length - MAX_STACK_ICONS;
  const stack = calls.slice(0, MAX_STACK_ICONS).map((call, i) => {
    const Icon = iconFor(call.tool);
    return (
      <motion.span
        animate={{ x: 0, opacity: 1 }}
        className={cn(
          "-ml-1.5 flex size-5 items-center justify-center rounded-full ring-1 first:ml-0",
          failed(call.state)
            ? "bg-destructive/15 text-destructive ring-destructive/30"
            : tintFor(call.tool)
        )}
        initial={still ? false : { x: -6 * i, opacity: 0 }}
        key={call.id}
        style={{ zIndex: calls.length - i }}
        transition={{ duration: 0.3, ease: EASE_OUT }}
      >
        {call.icon ?? <Icon className="size-2.5" />}
      </motion.span>
    );
  });
  return (
    <>
      {stack}
      {hidden > 0 && (
        <span
          className="-ml-1.5 flex h-5 items-center rounded-full bg-primary/12 px-1.5 font-mono text-[10px] text-primary tabular-nums ring-1 ring-primary/25"
          title={`${hidden} more tool calls`}
        >
          +{hidden}
        </span>
      )}
    </>
  );
}

function CallRow({ call, elapsed }: { call: ToolCallItem; elapsed?: number }) {
  const Icon = iconFor(call.tool);
  const running = !ended(call.state);
  const error = failed(call.state);
  const label = running ? runningLabel(call) : (call.done ?? runningLabel(call));
  if (call.codeRun && call.detail && call.state !== "output-denied") {
    return <li className="list-none py-1">
      <AICodeRun className="max-w-3xl" filename="Command" language="shell" code={call.detail} stdout={typeof call.result === "string" ? call.result : undefined}
        status={running ? "running" : error ? "error" : "done"} duration={call.runDurationMs === undefined ? undefined : call.runDurationMs / 1000} />
    </li>;
  }
  let trailing: ReactNode = call.result;
  if (running) {
    trailing = elapsed === undefined ? null : seconds(elapsed);
  } else if (error) {
    trailing =
      call.error ?? (call.state === "output-denied" ? "Denied" : "Failed");
  }
  return (
    <motion.li
      animate={{ height: "auto", opacity: 1, filter: "blur(0px)" }}
      className="list-none"
      data-state={running ? "running" : call.state}
      initial={{ height: 0, opacity: 0, filter: "blur(3px)" }}
      transition={{ duration: 0.3, ease: EASE_OUT }}
    >
      <div className="flex h-8 items-center gap-2 text-[13px]">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            error ? "text-destructive" : inkFor(call.tool)
          )}
        />
        <span
          className={cn(
            "min-w-0 truncate",
            call.detail ? "shrink-0" : "",
            running ? "text-foreground" : "text-muted-foreground"
          )}
          title={label}
        >
          {shortenPaths(label)}
        </span>
        {call.detail && shortenPaths(call.detail) !== shortenPaths(label) ? (
          <span
            className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground/75"
            title={call.detail}
          >
            {shortenPaths(call.detail)}
          </span>
        ) : null}
        <span className="ml-auto shrink-0 pl-2 text-[12px] tabular-nums">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              className={cn(
                "block",
                running && "font-mono text-[11.5px] text-muted-foreground/75",
                !running && error && "text-destructive",
                !(running || error) && "text-muted-foreground"
              )}
              exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
              initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
              key={running ? "time" : "result"}
              transition={{ duration: 0.18, ease: EASE_OUT }}
            >
              {trailing}
            </motion.span>
          </AnimatePresence>
        </span>
      </div>
    </motion.li>
  );
}

function Spinner() {
  return (
    <motion.svg
      animate={{ rotate: 360 }}
      aria-hidden="true"
      className="size-3.5 text-primary"
      fill="none"
      transition={{
        duration: 0.6,
        ease: "linear",
        repeat: Number.POSITIVE_INFINITY,
      }}
      viewBox="0 0 16 16"
    >
      <circle
        cx="8"
        cy="8"
        opacity="0.15"
        r="6.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.5"
      />
    </motion.svg>
  );
}
