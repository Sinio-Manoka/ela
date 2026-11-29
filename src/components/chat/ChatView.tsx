import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  Check,
  Copy,
  Lightbulb,
  ListTodo,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";

import { ChatDetails } from "@/components/chat/ChatDetails";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import AIToolApproval, {
  type ToolCall,
} from "@/components/kokonutui/ai-tool-approval";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import AILoadingState, {
  type AgentStep,
} from "@/components/kokonutui/ai-loading";
import AI_Prompt, {
  type PromptCommand,
  type PromptModel,
} from "@/components/kokonutui/ai-prompt";
import AITextLoading from "@/components/kokonutui/ai-text-loading";
import AIToolCalls, {
  type ToolCallItem,
  type ToolTraceItem,
} from "@/components/kokonutui/ai-tool-calls";
import {
  agentRuntimeLabels,
  answerAgentApproval,
  cancelAgentTurn,
  getSessionHistory,
  revertSessionTurn,
  runtimeInventory,
  sendAgentPrompt,
  type AgentEvent,
  type AgentRuntime,
  type ApprovalRecord,
  type Message,
  type MessageTraceEntry,
  type Session,
} from "@/lib/backend/agents";
import {
  getPermissions,
  setPermissionMode,
  type PermissionMode,
  type PermissionScope,
} from "@/lib/backend/permissions";
import { listProviders } from "@/lib/backend/providers";
import type { Workspace } from "@/lib/backend/workspaces";
import { useIconPack } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";

interface ChatViewProps {
  workspace: Workspace;
  session: Session | null;
  onEnsureSession: (
    firstPrompt: string,
    runtime: AgentRuntime,
    providerId?: string,
  ) => Promise<Session | null>;
  onSessionReply: (sessionId: string) => void;
  onSessionTitleUpdated?: (
    workspaceId: string,
    sessionId: string,
    title: string,
  ) => void;
}

type AgentChoice = PromptModel & { runtime: AgentRuntime; providerId?: string };

function agentErrorMessage(cause: unknown, fallback: string) {
  if (typeof cause === "string" && cause.trim()) return cause;
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    if (typeof cause.message === "string" && cause.message.trim()) return cause.message;
  }
  return fallback;
}

const CHAT_COMMANDS: PromptCommand[] = [
  {
    id: "explain",
    label: "Explain",
    description: "Walk through how this works",
    icon: <Lightbulb className="size-3.5" />,
  },
  {
    id: "review",
    label: "Review",
    description: "Audit changes for bugs and edge cases",
    icon: <SearchCheck className="size-3.5" />,
  },
  {
    id: "fix",
    label: "Fix",
    description: "Diagnose and repair an issue",
    icon: <Wrench className="size-3.5" />,
  },
  {
    id: "plan",
    label: "Plan",
    description: "Break down an approach before editing",
    icon: <ListTodo className="size-3.5" />,
  },
];

const DESTRUCTIVE_PATTERN = /\b(rm|del|rmdir|reset\s+--hard|drop|truncate|format)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toApprovalCall(
  event: Extract<AgentEvent, { type: "approval" }>,
): ToolCall {
  const details = isRecord(event.details) ? event.details : {};
  const acpTool = isRecord(details.toolCall) ? details.toolCall : {};
  const isCommand = event.method.includes("command");
  const isFile = event.method.includes("file");

  const commandStr =
    typeof details.command === "string"
      ? details.command
      : Array.isArray(details.command)
        ? details.command.join(" ")
        : null;

  const tool = isCommand
    ? "bash"
    : isFile
      ? "write_file"
      : typeof details.toolName === "string"
        ? details.toolName
        : "tool";

  const title = isCommand
    ? "Run a command"
    : isFile
      ? "Edit a file"
    : typeof acpTool.title === "string"
      ? acpTool.title
      : "Review tool call";

  let input: ToolCall["input"];
  if (commandStr) {
    input = commandStr;
  } else if (isFile && Array.isArray(details.changes)) {
    input = details.changes
      .flatMap((change: unknown) =>
        isRecord(change) && typeof change.path === "string" ? [change.path] : [],
      )
      .join("\n");
  } else {
    const fields: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(details)) {
      if (
        typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean"
      ) {
        fields[k] = v;
      }
    }
    input =
      Object.keys(fields).length > 0
        ? fields
        : JSON.stringify(event.details ?? {}, null, 2);
  }

  const reason =
    typeof details.reason === "string" ? details.reason : undefined;
  const destructive =
    typeof input === "string" && DESTRUCTIVE_PATTERN.test(input);

  return {
    id: event.approvalId,
    tool,
    title,
    input,
    reason,
    destructive,
    canAllow: event.canAllow,
    state: "approval-requested",
  };
}

const NON_TOOL_CODEX_ITEMS = new Set([
  "agentMessage",
  "userMessage",
  "reasoning",
  "plan",
]);

function formatCodexToolLabels(itemType: string): {
  running: string;
  done: string;
  toolKey: string;
} {
  switch (itemType) {
    case "commandExecution":
      return {
        running: "Running command",
        done: "Ran command",
        toolKey: "command",
      };
    case "fileChange":
      return {
        running: "Editing files",
        done: "Edited files",
        toolKey: "edit_file",
      };
    case "webSearch":
      return {
        running: "Searching the web",
        done: "Searched the web",
        toolKey: "web_search",
      };
    case "mcpToolCall":
      return {
        running: "Calling tool",
        done: "Called tool",
        toolKey: "tool",
      };
    default:
      return {
        running: `Running ${itemType}`,
        done: `Ran ${itemType}`,
        toolKey: itemType,
      };
  }
}

function extractDetail(source: Record<string, unknown>): string | undefined {
  if (typeof source.command === "string" && source.command.trim()) {
    return source.command.trim();
  }
  if (Array.isArray(source.command)) {
    const joined = source.command.filter((x) => typeof x === "string").join(" ");
    if (joined) return joined;
  }
  for (const key of ["path", "file_path", "filePath", "query", "pattern", "url"]) {
    const val = source[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  if (Array.isArray(source.changes) && source.changes.length > 0) {
    const first = source.changes[0];
    if (isRecord(first) && typeof first.path === "string") {
      return source.changes.length > 1
        ? `${first.path} (+${source.changes.length - 1})`
        : first.path;
    }
  }
  if (Array.isArray(source.locations) && source.locations.length > 0) {
    const first = source.locations[0];
    if (isRecord(first) && typeof first.path === "string") {
      return first.path;
    }
  }
  if (isRecord(source.rawInput)) {
    return extractDetail(source.rawInput);
  }
  if (typeof source.toolName === "string" && source.toolName.trim()) {
    return source.toolName.trim();
  }
  return undefined;
}

function CopyButton({
  text,
  label = "Copy",
}: {
  text: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          type="button"
        >
          {copied ? (
            <Check className="size-3 text-primary" />
          ) : (
            <Copy className="size-3" />
          )}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

type TurnTimelineEntry =
  | { id: string; type: "text"; text: string }
  | { id: string; type: "tools"; calls: ToolCallItem[] };

function hydrateTimelineFromTrace(
  trace: MessageTraceEntry[] | undefined,
): TurnTimelineEntry[] | undefined {
  if (!trace || trace.length === 0) return undefined;
  const entries: TurnTimelineEntry[] = [];
  for (let i = 0; i < trace.length; i += 1) {
    const item = trace[i];
    if (item.type === "approval") continue;
    if (item.type === "text") {
      const last = entries[entries.length - 1];
      if (last?.type === "text") last.text += item.text;
      else entries.push({ id: `persisted-text-${i}`, type: "text", text: item.text });
    } else {
      const call: ToolCallItem = {
        id: item.id,
        tool: item.tool,
        running: item.running,
        done: item.done,
        detail: item.detail,
        state: item.state,
      };
      const last = entries[entries.length - 1];
      if (last && last.type === "tools") {
        last.calls.push(call);
      } else {
        entries.push({
          id: `persisted-tools-${i}`,
          type: "tools",
          calls: [call],
        });
      }
    }
  }
  return entries;
}

function splitCompletedTurn(
  timeline: TurnTimelineEntry[] | undefined,
  persistedTrace: MessageTraceEntry[] | undefined,
  fallbackText: string,
): {
  allCalls: ToolCallItem[];
  trace: ToolTraceItem[];
  finalText: string;
} {
  const effective = persistedTrace?.length
    ? hydrateTimelineFromTrace(persistedTrace)
    : timeline;
  if (!effective || effective.length === 0) {
    return { allCalls: [], trace: [], finalText: fallbackText };
  }
  const allCalls: ToolCallItem[] = [];
  for (const entry of effective) {
    if (entry.type === "tools") {
      allCalls.push(...entry.calls);
    }
  }
  if (allCalls.length === 0) {
    return { allCalls: [], trace: [], finalText: fallbackText };
  }

  // If the last entry is non-empty text after the final tool block, treat it as the clean final summary.
  const lastEntry = effective[effective.length - 1];
  const hasTrailingSummary =
    lastEntry?.type === "text" && lastEntry.text.trim().length > 0;
  const traceEntries = hasTrailingSummary ? effective.slice(0, -1) : effective;

  const trace: ToolTraceItem[] = [];
  for (const entry of traceEntries) {
    if (entry.type === "text") {
      const trimmed = entry.text.trim();
      if (trimmed) {
        trace.push({ id: entry.id, type: "text", text: trimmed });
      }
    } else {
      for (const call of entry.calls) {
        trace.push({ id: `${entry.id}-${call.id}`, type: "tool", call });
      }
    }
  }

  return {
    allCalls,
    trace,
    finalText: hasTrailingSummary ? lastEntry.text.trim() : fallbackText,
  };
}

export function ChatView({
  workspace,
  session,
  onEnsureSession,
  onSessionReply,
  onSessionTitleUpdated,
}: ChatViewProps) {
  const { pack } = useIconPack();
  const WorkspaceIcon = pack.icons.workspaces;

  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [isResponding, setIsResponding] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [includeGlobalMemory, setIncludeGlobalMemory] = useState(true);
  const [includeWorkspaceMemory, setIncludeWorkspaceMemory] = useState(true);
  const [timelineByTurn, setTimelineByTurn] = useState<
    Record<string, TurnTimelineEntry[]>
  >({});
  const [planSteps, setPlanSteps] = useState<AgentStep[]>([]);
  const [approvalCalls, setApprovalCalls] = useState<ToolCall[]>([]);
  const [liveApprovals, setLiveApprovals] = useState<ApprovalRecord[]>([]);
  const [draft, setDraft] = useState<{ text: string; key: number } | null>(
    null,
  );
  const [permissionMode, setLocalPermissionMode] =
    useState<PermissionMode>("ask");
  const permissionSaveRef = useRef<Promise<boolean> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [availableAgents, setAvailableAgents] = useState<AgentChoice[]>([]);
  const [agentInventoryLoaded, setAgentInventoryLoaded] = useState(false);
  const activeSessionRef = useRef<string | null>(session?.id ?? null);
  const selectionRef = useRef({
    workspaceId: workspace.id,
    sessionId: session?.id ?? null,
  });
  const turnRef = useRef<{ workspaceId: string; sessionId: string } | null>(
    null,
  );
  const historyRequestRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const approvalTitleRef = useRef<HTMLHeadingElement | null>(null);
  const preApprovalFocusRef = useRef<HTMLElement | null>(null);

  const sessionId = session?.id ?? null;
  if (
    selectionRef.current.workspaceId !== workspace.id ||
    selectionRef.current.sessionId !== sessionId
  ) {
    selectionRef.current = { workspaceId: workspace.id, sessionId };
    activeSessionRef.current = sessionId;
  }

  const chatPermissionScope = useMemo<PermissionScope>(
    () =>
      session
        ? { scope: "session", sessionId: session.id }
        : { scope: "workspace", workspaceId: workspace.id },
    [session, workspace.id],
  );

  // Load effective permission mode for this chat (inherits from Global unless overridden).
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const sync = () => {
      void getPermissions(chatPermissionScope)
        .then((view) => {
          if (active) setLocalPermissionMode(view.effectiveMode);
        })
        .catch(() => {});
    };
    sync();
    window.addEventListener("ela:permissions-changed", sync);
    return () => {
      active = false;
      window.removeEventListener("ela:permissions-changed", sync);
    };
  }, [chatPermissionScope]);

  const handleSelectPermissionMode = useCallback(
    (mode: PermissionMode) => {
      if (!isTauri()) return;
      const previousSave = permissionSaveRef.current;
      const save = Promise.resolve(previousSave)
        .then(() => setPermissionMode(chatPermissionScope, mode))
        .then(() => {
          window.dispatchEvent(new Event("ela:permissions-changed"));
          return true;
        })
        .catch((cause) => {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not update permission mode.",
          );
          return false;
        });
      permissionSaveRef.current = save;
      void save.then(() => {
        if (permissionSaveRef.current === save) permissionSaveRef.current = null;
      });
    },
    [chatPermissionScope],
  );

  const composerCommands = useMemo<PromptCommand[]>(
    () => [
      {
        id: "permissions",
        label: "Permissions",
        description:
          permissionMode === "ask"
            ? "Ask for review"
            : permissionMode === "auto"
              ? "Let AI decide"
              : "Allow all",
        icon: <ShieldCheck className="size-3.5" />,
        subOptions: [
          {
            id: "ask",
            label: "Ask for review",
            icon: <ShieldAlert className="size-3.5" />,
            active: permissionMode === "ask",
            onSelect: () => handleSelectPermissionMode("ask"),
          },
          {
            id: "auto",
            label: "Let AI decide",
            icon: <Sparkles className="size-3.5" />,
            active: permissionMode === "auto",
            onSelect: () => handleSelectPermissionMode("auto"),
          },
          {
            id: "allowAll",
            label: "Allow all",
            icon: <ShieldCheck className="size-3.5" />,
            active: permissionMode === "allowAll",
            onSelect: () => handleSelectPermissionMode("allowAll"),
          },
        ],
      },
      ...CHAT_COMMANDS,
    ],
    [permissionMode, handleSelectPermissionMode],
  );

  // Load models from configured providers + available runtimes
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void Promise.all([
      listProviders().catch(() => ({ selectedProviderId: null, providers: [] })),
      runtimeInventory().catch(() => []),
    ]).then(([catalog, runtimes]) => {
      if (!active) return;
      const items: AgentChoice[] = runtimes
        .filter((runtime) => runtime.available)
        .map((runtime) => ({
          name: agentRuntimeLabels[runtime.kind],
          description: runtime.executable,
          runtime: runtime.kind,
        }));
      const openCodeAvailable = items.some((choice) => choice.runtime === "openCode");
      for (const provider of openCodeAvailable ? catalog.providers : []) {
        items.push({
          name: `${provider.name} (${provider.model})`,
          description: provider.baseUrl ?? provider.kind,
          runtime: "openCode",
          providerId: provider.id,
        });
      }
      setAvailableAgents(items);
      setAgentInventoryLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Load persisted history whenever the active session changes
  useEffect(() => {
    const turn = turnRef.current;
    if (turn?.workspaceId === workspace.id && turn.sessionId === sessionId) {
      // Creating a chat from the composer selects the session during its first turn.
      return;
    }
    turnRef.current = null;
    setError(null);
    setStreamingText("");
    setIsResponding(false);
    setActiveTurnId(null);
    setTimelineByTurn({});
    setPlanSteps([]);
    setApprovalCalls([]);
    setLiveApprovals([]);
    setDraft(null);
    setMessages([]);
    if (!sessionId || !isTauri()) return;
    let active = true;
    const request = ++historyRequestRef.current;
    void getSessionHistory(sessionId)
      .then((history) => {
        if (active && !turnRef.current && request === historyRequestRef.current) {
          setMessages(history);
        }
      })
      .catch((cause) => {
        if (active && !turnRef.current && request === historyRequestRef.current) {
          setMessages([]);
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not load chat history.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [sessionId, workspace.id]);

  const activeTimeline = useMemo(
    () => (activeTurnId ? (timelineByTurn[activeTurnId] ?? []) : []),
    [activeTurnId, timelineByTurn],
  );
  const approvalHistory = useMemo(() => {
    const records = new Map<string, ApprovalRecord>();
    for (const message of messages) {
      for (const entry of message.trace ?? []) {
        if (entry.type === "approval") records.set(entry.record.id, entry.record);
      }
    }
    for (const record of liveApprovals) records.set(record.id, record);
    return Array.from(records.values());
  }, [messages, liveApprovals]);

  // Keep latest message / tool activity in view
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    messages.length,
    streamingText,
    activeTimeline.length,
    planSteps.length,
  ]);

  const appendTurnText = useCallback((turnId: string, delta: string) => {
    if (!delta) return;
    setTimelineByTurn((prev) => {
      const list = prev[turnId] ?? [];
      const last = list[list.length - 1];
      if (last && last.type === "text") {
        const nextList = [...list];
        nextList[nextList.length - 1] = {
          ...last,
          text: last.text + delta,
        };
        return { ...prev, [turnId]: nextList };
      }
      return {
        ...prev,
        [turnId]: [
          ...list,
          { id: `text-${list.length}`, type: "text", text: delta },
        ],
      };
    });
  }, []);

  const upsertTurnToolCall = useCallback(
    (turnId: string, incoming: ToolCallItem) => {
      setTimelineByTurn((prev) => {
        const list = prev[turnId] ?? [];
        // Update existing tool call in whichever tools block already holds it.
        let found = false;
        const updatedList = list.map((entry) => {
          if (entry.type !== "tools") return entry;
          if (!entry.calls.some((c) => c.id === incoming.id)) return entry;
          found = true;
          return {
            ...entry,
            calls: entry.calls.map((c) =>
              c.id === incoming.id
                ? {
                    ...c,
                    ...incoming,
                    detail: incoming.detail ?? c.detail,
                    result: incoming.result ?? c.result,
                  }
                : c,
            ),
          };
        });
        if (found) {
          return { ...prev, [turnId]: updatedList };
        }
        // Otherwise append to the trailing tools block or create a new one.
        const last = list[list.length - 1];
        if (last && last.type === "tools") {
          const nextList = [...list];
          nextList[nextList.length - 1] = {
            ...last,
            calls: [...last.calls, incoming],
          };
          return { ...prev, [turnId]: nextList };
        }
        return {
          ...prev,
          [turnId]: [
            ...list,
            { id: `tools-${list.length}`, type: "tools", calls: [incoming] },
          ],
        };
      });
    },
    [],
  );

  const handleUpdateEvent = useCallback(
    (turnId: string, method: string, data: unknown) => {
      const payload = isRecord(data) ? data : {};

      // Plan updates → Kokonut UI AILoadingState steps
      if (method === "turn/plan/updated") {
        const rawPlan = Array.isArray(payload.plan) ? payload.plan : [];
        const mapped: AgentStep[] = rawPlan.map((entry, idx) => {
          const item = isRecord(entry) ? entry : {};
          const rawStatus =
            typeof item.status === "string" ? item.status : "pending";
          const status: AgentStep["status"] =
            rawStatus === "completed"
              ? "done"
              : rawStatus === "inProgress" || rawStatus === "in_progress"
                ? "running"
                : "pending";
          return {
            id: `plan-${idx}`,
            label:
              typeof item.step === "string"
                ? item.step
                : `Step ${idx + 1}`,
            status,
          };
        });
        if (mapped.length > 0) setPlanSteps(mapped);
        return;
      }

      // Codex item/started & item/completed → Kokonut UI AIToolCalls
      if (method === "item/started" || method === "item/completed") {
        const item = isRecord(payload.item) ? payload.item : {};
        const itemType =
          typeof item.type === "string" ? item.type : "tool";
        if (NON_TOOL_CODEX_ITEMS.has(itemType)) {
          return;
        }
        const itemId =
          typeof item.id === "string" ? item.id : `item-${Date.now()}`;
        const detail = extractDetail(item);
        const { running, done, toolKey } = formatCodexToolLabels(itemType);
        const status = typeof item.status === "string" ? item.status : "";
        const nextState: ToolCallItem["state"] =
          method === "item/completed"
            ? status === "failed" || status === "error"
              ? "output-error"
              : "output-available"
            : "input-available";

        upsertTurnToolCall(turnId, {
          id: itemId,
          tool: toolKey,
          running,
          done,
          detail,
          state: nextState,
        });
        return;
      }

      // ACP session/update tool_call & tool_call_update
      if (method === "session/update") {
        const update = isRecord(payload.update) ? payload.update : {};
        const kind = update.sessionUpdate;
        if (kind === "tool_call" || kind === "tool_call_update") {
          const id =
            typeof update.toolCallId === "string"
              ? update.toolCallId
              : `tc-${Date.now()}`;
          const title =
            typeof update.title === "string" && update.title.trim()
              ? update.title.trim()
              : "Tool call";
          const toolKind =
            typeof update.kind === "string" ? update.kind : title.toLowerCase();
          const detail = extractDetail(update);
          const status =
            typeof update.status === "string" ? update.status : "in_progress";
          const nextState: ToolCallItem["state"] =
            status === "completed"
              ? "output-available"
              : status === "failed"
                ? "output-error"
                : "input-available";

          upsertTurnToolCall(turnId, {
            id,
            tool: `${toolKind} ${title}`.toLowerCase(),
            running: title,
            done: title,
            detail,
            state: nextState,
          });
        }
      }
    },
    [upsertTurnToolCall],
  );

  const sendPromptText = useCallback(
    async (text: string, choice?: AgentChoice) => {
      setError(null);
      const trimmed = text.trim();
      if (!trimmed || !isTauri()) return;

      while (permissionSaveRef.current) {
        const save = permissionSaveRef.current;
        const saved = await save;
        if (!saved && !permissionSaveRef.current) return;
      }

      if (!session && !choice) {
        setError(
          agentInventoryLoaded
            ? "No supported local agent is installed."
            : "Local agents are still loading.",
        );
        return;
      }
      const targetSession = session ?? (choice
        ? await onEnsureSession(trimmed, choice.runtime, choice.providerId)
        : null);
      if (!targetSession) return;
      if (selectionRef.current.workspaceId !== targetSession.workspaceId) return;
      const selected = selectionRef.current.sessionId;
      if (selected !== null && selected !== targetSession.id) return;
      activeSessionRef.current = targetSession.id;
      const currentTurn = {
        workspaceId: targetSession.workspaceId,
        sessionId: targetSession.id,
      };
      const isCurrentTurn = () =>
        turnRef.current === currentTurn &&
        activeSessionRef.current === targetSession.id;
      const canUpdateHistory = () =>
        isCurrentTurn() ||
        (turnRef.current === null && selectionRef.current.sessionId === targetSession.id);
      turnRef.current = currentTurn;

      const optimisticId = `local-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          turnId: optimisticId,
          role: "user",
          text: trimmed,
          at: Date.now(),
          status: null,
        },
      ]);

      setIsResponding(true);
      setActiveTurnId(null);
      setStreamingText("");
      setPlanSteps([]);
      setApprovalCalls([]);
      let accumulated = "";
      let currentTurnId: string | null = null;
      let turnError: string | null = null;

      try {
        await sendAgentPrompt(
          targetSession.id,
          {
            text: trimmed,
            includeGlobalMemory,
            includeWorkspaceMemory,
          },
          (event: AgentEvent) => {
            if (event.type === "text" && event.delta.trim()) {
              onSessionReply(targetSession.id);
            }
            if (event.type === "titleUpdated") {
              onSessionTitleUpdated?.(
                targetSession.workspaceId,
                targetSession.id,
                event.title,
              );
              return;
            }
            if (!isCurrentTurn()) return;
            if (event.turnId && event.turnId !== currentTurnId) {
              currentTurnId = event.turnId;
              setActiveTurnId(event.turnId);
            }
            if (event.type === "text") {
              accumulated += event.delta;
              setStreamingText(accumulated);
              appendTurnText(event.turnId, event.delta);
            } else if (event.type === "update") {
              handleUpdateEvent(event.turnId, event.method, event.data);
            } else if (event.type === "approval") {
              setApprovalCalls((prev) => [...prev, toApprovalCall(event)]);
            } else if (event.type === "approvalClosed") {
              setApprovalCalls((prev) =>
                prev.filter((call) => call.id !== event.approvalId),
              );
              const record = event.record;
              if (record) setLiveApprovals((prev) => [...prev, record]);
            }
          },
        );
        if (!canUpdateHistory()) return;
        // Ensure any still-running tool call for this turn closes cleanly so AIToolCalls folds.
        if (currentTurnId) {
          const finishedId = currentTurnId;
          setTimelineByTurn((prev) => {
            const list = prev[finishedId];
            if (!list) return prev;
            return {
              ...prev,
              [finishedId]: list.map((entry) =>
                entry.type !== "tools"
                  ? entry
                  : {
                      ...entry,
                      calls: entry.calls.map((call) =>
                        call.state === "input-available" ||
                        call.state === "input-streaming"
                          ? { ...call, state: "output-available" }
                          : call,
                      ),
                    },
              ),
            };
          });
        }
      } catch (cause) {
        turnError = agentErrorMessage(cause, "Agent turn failed.");
      } finally {
        if (canUpdateHistory()) {
          const request = ++historyRequestRef.current;
          try {
            const updated = await getSessionHistory(targetSession.id);
            if (canUpdateHistory() && request === historyRequestRef.current) {
              setMessages(updated);
              setLiveApprovals([]);
            }
          } catch (cause) {
            turnError ??= agentErrorMessage(cause, "Could not reload chat history.");
          }
        }
        if (isCurrentTurn()) {
          if (turnError) setError(turnError);
          turnRef.current = null;
          setApprovalCalls([]);
          setIsResponding(false);
          setActiveTurnId(null);
          setStreamingText("");
        }
      }
    },
    [
      appendTurnText,
      handleUpdateEvent,
      includeGlobalMemory,
      includeWorkspaceMemory,
      onEnsureSession,
      onSessionReply,
      onSessionTitleUpdated,
      agentInventoryLoaded,
      session,
    ],
  );

  const handleSubmit = useCallback(
    async (
      rawText: string,
      model: string,
      options: {
        effort: string | null;
        files: File[];
        signal: AbortSignal;
        command: PromptCommand | null;
      },
    ) => {
      const prefix = options.command ? `/${options.command.id} ` : "";
      const text = `${prefix}${rawText}`.trim();
      if (!text) return;
      await sendPromptText(text, availableAgents.find((choice) => choice.name === model));
    },
    [availableAgents, sendPromptText],
  );

  const handleRevertToMessage = useCallback(
    async (index: number, turnId: string, promptText: string) => {
      if (isResponding) return;
      setError(null);
      const id = activeSessionRef.current;
      if (id && isTauri() && !turnId.startsWith("local-")) {
        try {
          const result = await revertSessionTurn(id, turnId, true);
          const keptTurns = new Set(result.messages.map((m) => m.turnId));
          setMessages(result.messages);
          setTimelineByTurn((prev) => {
            const next: Record<string, TurnTimelineEntry[]> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (keptTurns.has(k)) next[k] = v;
            }
            return next;
          });
        } catch (cause) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not revert changes for that turn.",
          );
          return;
        }
      } else {
        setMessages((prev) => prev.slice(0, index));
      }
      setDraft({ text: promptText, key: Date.now() });
    },
    [isResponding],
  );

  const handleRetryFromAssistant = useCallback(
    async (assistantIndex: number, turnId: string) => {
      if (isResponding) return;
      let userPrompt: string | null = null;
      let cutIndex = assistantIndex;
      for (let i = assistantIndex - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === "user") {
          userPrompt = messages[i].text;
          cutIndex = i;
          break;
        }
      }
      if (!userPrompt) return;

      setError(null);
      const id = activeSessionRef.current;
      if (id && isTauri() && !turnId.startsWith("local-")) {
        try {
          const result = await revertSessionTurn(id, turnId, true);
          const keptTurns = new Set(result.messages.map((m) => m.turnId));
          setMessages(result.messages);
          setTimelineByTurn((prev) => {
            const next: Record<string, TurnTimelineEntry[]> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (keptTurns.has(k)) next[k] = v;
            }
            return next;
          });
        } catch (cause) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not revert changes before retrying.",
          );
          return;
        }
      } else {
        setMessages((prev) => prev.slice(0, cutIndex));
      }

      await sendPromptText(userPrompt);
    },
    [isResponding, messages, sendPromptText],
  );

  const handleStop = useCallback(() => {
    const id = activeSessionRef.current;
    if (!id || !isTauri()) return;
    void cancelAgentTurn(id).catch(() => {});
  }, []);

  const handleApprovalRespond = useCallback(
    (approvalId: string, approved: boolean) => {
      const id = activeSessionRef.current;
      if (!id || !isTauri()) return;
      setError(null);
      void answerAgentApproval(
        id,
        approvalId,
        approved ? "allowOnce" : "deny",
      ).catch((cause) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not submit approval decision.",
        );
      });
    },
    [],
  );

  const models: PromptModel[] = session
    ? [availableAgents.find((choice) =>
        choice.runtime === session.runtime &&
        choice.providerId === session.providerId,
      ) ?? { name: agentRuntimeLabels[session.runtime] }]
    : availableAgents;
  const defaultModelName = models[0]?.name ?? "Select an agent";
  const approvalOpen = approvalCalls.length > 0;
  const hasConversation =
    messages.length > 0 ||
    isResponding ||
    streamingText.length > 0 ||
    activeTimeline.length > 0 ||
    planSteps.length > 0;

  return (
    <div className="@container h-full w-full">
      <Dialog open={approvalOpen}>
        <DialogContent
          showCloseButton={false}
          className="max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] gap-3 overflow-y-auto sm:max-w-lg"
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const focused = document.activeElement;
            preApprovalFocusRef.current =
              focused instanceof HTMLElement ? focused : null;
            approvalTitleRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previous = preApprovalFocusRef.current;
            if (previous?.isConnected) previous.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle
              ref={approvalTitleRef}
              tabIndex={-1}
              className="outline-none"
            >
              Permission required
            </DialogTitle>
            <DialogDescription>
              Review this tool request before it runs.
            </DialogDescription>
          </DialogHeader>
          <AIToolApproval
            calls={approvalCalls}
            className="max-w-none"
            onRespond={handleApprovalRespond}
          />
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </DialogContent>
      </Dialog>
      <div className="grid h-full grid-rows-[auto_minmax(0,1fr)_auto_auto] @min-[880px]:grid-cols-[minmax(0,1fr)_20rem] @min-[880px]:grid-rows-[minmax(0,1fr)_auto_auto]">
        <aside className="row-start-1 max-h-[42vh] w-[min(20rem,100%)] justify-self-end overflow-y-auto px-3 pb-2 pt-3 @min-[880px]:col-start-2 @min-[880px]:row-span-3 @min-[880px]:row-start-1 @min-[880px]:max-h-full @min-[880px]:self-start">
          <ChatDetails
            key={workspace.id}
            workspace={workspace}
            pendingCount={approvalCalls.length}
            approvals={approvalHistory}
          />
        </aside>
      {/* Scrollable conversation area */}
      <div className="row-start-2 flex min-h-0 min-w-0 flex-col overflow-y-auto px-8 @min-[880px]:col-start-1 @min-[880px]:row-start-1">
        {!hasConversation ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <div className="flex max-w-lg flex-col items-center gap-3">
              <WorkspaceIcon className="size-8 text-foreground/70" />
              <h1 className="text-xl font-medium tracking-tight text-foreground">
                {session
                  ? session.title
                  : `What should we work on in ${workspace.name}?`}
              </h1>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 py-7">
            {messages.map((msg, idx) =>
              msg.role === "user" ? (
                <div
                  key={`${msg.turnId}-user-${idx}`}
                  className="group flex w-full flex-col items-end gap-1"
                >
                  <p className="max-w-[78%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2 text-[14px] leading-snug text-pretty whitespace-pre-wrap text-foreground">
                    {msg.text}
                  </p>
                  <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                    <CopyButton label="Copy message" text={msg.text} />
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          aria-label="Revert to this message"
                          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                          disabled={isResponding}
                          onClick={() =>
                            void handleRevertToMessage(
                              idx,
                              msg.turnId,
                              msg.text,
                            )
                          }
                          type="button"
                        >
                          <RotateCcw className="size-3" />
                          <span>Revert</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        Revert changes & edit
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              ) : (() => {
                const { allCalls, trace, finalText } = splitCompletedTurn(
                  timelineByTurn[msg.turnId],
                  msg.trace,
                  msg.text,
                );
                return (
                  <div
                    key={`${msg.turnId}-assistant-${idx}`}
                    className="group flex w-full flex-col gap-2"
                  >
                    {allCalls.length > 0 && (
                      <AIToolCalls
                        calls={allCalls}
                        className="max-w-none py-0"
                        trace={trace}
                      />
                    )}
                    {finalText.trim() && (
                      <MarkdownMessage
                        content={finalText}
                        workspaceRoot={workspace.path}
                      />
                    )}
                    <div
                      className={cn(
                        "flex items-center gap-0.5 transition-opacity duration-150",
                        idx === messages.length - 1 && !isResponding
                          ? "opacity-75 hover:opacity-100"
                          : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                      )}
                    >
                      <CopyButton label="Copy response" text={finalText} />
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            aria-label="Retry response"
                            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                            disabled={isResponding}
                            onClick={() =>
                              void handleRetryFromAssistant(idx, msg.turnId)
                            }
                            type="button"
                          >
                            <RefreshCw className="size-3" />
                            <span>Retry</span>
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="bottom">
                          Revert & retry
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                );
              })(),
            )}

            {/* Kokonut UI AI State Loading for multi-step plans */}
            {planSteps.length > 0 && (
              <AILoadingState
                className="max-w-none py-0"
                collapseWhenDone
                steps={planSteps}
              />
            )}

            {/* Live interleaved timeline while the active turn is streaming */}
            {isResponding && activeTimeline.length > 0 && (
              <div className="flex w-full flex-col gap-3">
                {activeTimeline.map((entry) =>
                  entry.type === "tools" ? (
                    <AIToolCalls
                      calls={entry.calls}
                      className="max-w-none py-0"
                      key={entry.id}
                    />
                  ) : (
                    <MarkdownMessage
                      content={entry.text}
                      key={entry.id}
                      workspaceRoot={workspace.path}
                    />
                  ),
                )}
              </div>
            )}

            {/* Kokonut UI AI Text Loading while waiting for first tokens */}
            {isResponding &&
              !streamingText &&
              planSteps.length === 0 &&
              activeTimeline.length === 0 &&
              approvalCalls.length === 0 && (
                <div className="flex items-center justify-start py-1">
                  <AITextLoading
                    className="justify-start text-sm font-medium text-muted-foreground"
                    showElapsed
                    texts={[
                      "Thinking...",
                      "Reading workspace...",
                      "Analyzing...",
                      "Working...",
                    ]}
                  />
                </div>
              )}

            {/* Fallback live streaming text if timeline has not received turnId yet */}
            {isResponding && streamingText && activeTimeline.length === 0 && (
              <MarkdownMessage
                content={streamingText}
                workspaceRoot={workspace.path}
              />
            )}

            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* Error banner */}
      {error && !approvalOpen && (
        <div className="row-start-3 mx-auto w-full max-w-4xl px-8 pb-1 @min-[880px]:col-start-1 @min-[880px]:row-start-2">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        </div>
      )}

      {/* Kokonut UI AI Prompt composer */}
      <div className="row-start-4 mx-auto w-full max-w-4xl px-8 pb-3 @min-[880px]:col-start-1 @min-[880px]:row-start-3">
        <AI_Prompt
          className="max-w-none py-2"
          commands={composerCommands}
          defaultModel={defaultModelName}
          draft={draft}
          headerText=""
          models={models}
          onStop={handleStop}
          onSubmit={handleSubmit}
          placeholder={`Ask anything about ${workspace.name}. Type / for commands`}
          responding={isResponding}
          slashMenu
          toggles={[
            {
              id: "workspace-memory",
              label: "Project memory",
              checked: includeWorkspaceMemory,
              onChange: setIncludeWorkspaceMemory,
            },
            {
              id: "global-memory",
              label: "Global memory",
              checked: includeGlobalMemory,
              onChange: setIncludeGlobalMemory,
            },
          ]}
        />
      </div>
      </div>
    </div>
  );
}
