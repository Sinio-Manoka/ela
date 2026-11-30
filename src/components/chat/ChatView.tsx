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
  sendAgentPrompt,
  setSessionModel,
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
import { AgentIcon, AgentPicker } from "@/components/chat/AgentPicker";
import type { AgentCatalog } from "@/lib/agent-catalog";
import { loadProviderCatalog, type CatalogProvider } from "@/lib/provider-catalog";
import type { Workspace } from "@/lib/backend/workspaces";
import { describeApprovalCommand } from "@/lib/approval-command";
import { loadChatProviderModel, loadComposerDraft, saveChatProviderModel, saveComposerDraft } from "@/lib/chat-drafts";
import { useIconPack } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";

interface ChatViewProps {
  workspace: Workspace;
  session: Session | null;
  agentCatalog: AgentCatalog;
  draftVersion: number;
  onEnsureSession: (
    firstPrompt: string,
    runtime: AgentRuntime,
    providerId?: string,
    modelId?: string,
  ) => Promise<Session | null>;
  onSessionModelChanged: (session: Session) => void;
  onSessionReply: (sessionId: string) => void;
  onSessionTitleUpdated?: (
    workspaceId: string,
    sessionId: string,
    title: string,
  ) => void;
}

const agentDefaultModel = "$agent-default";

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
  const rawInput = isRecord(acpTool.rawInput) ? acpTool.rawInput : {};
  const command = details.command ?? rawInput.command;
  const isCommand = event.method.includes("command") || acpTool.kind === "execute" || typeof command === "string" || Array.isArray(command);
  const isFile = event.method.includes("file");

  const commandStr =
    typeof command === "string"
      ? command
      : Array.isArray(command)
        ? command.join(" ")
        : null;
  const description = commandStr ? describeApprovalCommand(commandStr) : undefined;

  const tool = isCommand
    ? "bash"
    : isFile
      ? "write_file"
      : typeof details.toolName === "string"
        ? details.toolName
        : "tool";

  const title = description?.title ?? (isCommand
    ? "Run a command"
    : isFile
      ? "Edit a file"
    : typeof acpTool.title === "string"
      ? acpTool.title
      : "Review tool call");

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
    preview: description?.preview,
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

interface LiveChatTurn {
  prompt: Message;
  turnId: string | null;
  timeline: TurnTimelineEntry[];
  plan: AgentStep[];
  pendingApprovals: ToolCall[];
  decisions: ApprovalRecord[];
}

function hydrateTimelineFromTrace(
  trace: MessageTraceEntry[] | undefined,
): TurnTimelineEntry[] | undefined {
  if (!trace || trace.length === 0) return undefined;
  const entries: TurnTimelineEntry[] = [];
  for (let i = 0; i < trace.length; i += 1) {
    const item = trace[i];
    if (item.type === "text") {
      const last = entries[entries.length - 1];
      if (last?.type === "text") last.text += item.text;
      else entries.push({ id: `persisted-text-${i}`, type: "text", text: item.text });
    } else if (item.type === "tool") {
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
  persistedTrace: MessageTraceEntry[] | undefined,
  fallbackText: string,
): {
  allCalls: ToolCallItem[];
  trace: ToolTraceItem[];
  finalText: string;
} {
  const effective = hydrateTimelineFromTrace(persistedTrace);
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
  agentCatalog,
  draftVersion,
  onEnsureSession,
  onSessionModelChanged,
  onSessionReply,
  onSessionTitleUpdated,
}: ChatViewProps) {
  const { pack } = useIconPack();
  const WorkspaceIcon = pack.icons.workspaces;

  const [history, setHistory] = useState<{
    sessionId: string;
    messages: Message[];
  } | null>(null);
  const [liveTurns, setLiveTurns] = useState<Record<string, LiveChatTurn>>({});
  const runningSessions = useRef(new Set<string>());
  const [includeGlobalMemory, setIncludeGlobalMemory] = useState(true);
  const [includeWorkspaceMemory, setIncludeWorkspaceMemory] = useState(true);
  const [draft, setDraft] = useState<{ text: string; key: number } | null>(
    null,
  );
  const [permissionMode, setLocalPermissionMode] =
    useState<PermissionMode>("ask");
  const permissionSaveRef = useRef<Promise<boolean> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftSelection, setDraftSelection] = useState<{
    workspaceId: string;
    version: number;
    sourceKey: string;
    modelId: string | null;
  } | null>(null);
  const modelSaveRef = useRef<Promise<boolean> | null>(null);
  const activeSessionRef = useRef<string | null>(session?.id ?? null);
  const selectionRef = useRef({
    workspaceId: workspace.id,
    sessionId: session?.id ?? null,
  });
  const historyRequestRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const approvalTitleRef = useRef<HTMLHeadingElement | null>(null);
  const preApprovalFocusRef = useRef<HTMLElement | null>(null);

  const sessionId = session?.id ?? null;
  const { defaultSource, defaultModelId, loadModels, runtimeModels, sources } = agentCatalog;
  const draftChoice = !session && draftSelection?.workspaceId === workspace.id &&
    draftSelection.version === draftVersion ? draftSelection : null;
  const source = session
    ? sources.find((candidate) => candidate.key === (session.providerId ?? session.runtime)) ??
      { key: session.providerId ?? session.runtime, runtime: session.runtime, name: agentRuntimeLabels[session.runtime], available: true }
    : draftChoice ? sources.find((candidate) => candidate.key === draftChoice.sourceKey) : defaultSource;
  const modelRuntime = source?.available && !source.profile ? source.runtime : null;
  const catalog = modelRuntime ? runtimeModels[modelRuntime] : undefined;
  const profileModel = source?.profile?.model;
  const catalogProviderId = source?.profile?.kind === "openCodeCatalog" ? source.profile.model.split("/")[0] : undefined;
  const [providerCatalog, setProviderCatalog] = useState<CatalogProvider[]>([]);
  const defaultSourceKey = defaultSource?.key;
  const defaultProfile = defaultSource?.profile;
  const defaultProfileModel = defaultProfile?.kind === "openCodeCatalog"
    ? loadChatProviderModel(defaultProfile.id, defaultProfile.model)
    : defaultProfile?.model;
  const modelId = (session
    ? session.modelId
    : draftChoice && draftChoice.sourceKey === source?.key
      ? draftChoice.modelId
      : defaultModelId ?? defaultProfileModel) ?? profileModel;

  useEffect(() => {
    if (sessionId || agentCatalog.loading || draftChoice || !defaultSourceKey) return;
    setDraftSelection({
      workspaceId: workspace.id,
      version: draftVersion,
      sourceKey: defaultSourceKey,
      modelId: defaultModelId ?? defaultProfileModel ?? null,
    });
  }, [sessionId, agentCatalog.loading, draftChoice, defaultSourceKey, defaultModelId, defaultProfileModel, workspace.id, draftVersion]);

  useEffect(() => {
    if (modelRuntime) void loadModels(modelRuntime);
  }, [loadModels, modelRuntime]);
  useEffect(() => {
    if (!catalogProviderId) return;
    let active = true;
    void loadProviderCatalog().then((providers) => {
      if (active) setProviderCatalog(providers);
    }).catch(() => {
      // The saved model is still usable if the public catalog is unreachable.
    });
    return () => { active = false; };
  }, [catalogProviderId]);
  const draftScope = sessionId ?? workspace.id;
  const initialDraft = useMemo(() => loadComposerDraft(draftScope), [draftScope]);
  const saveDraft = useCallback(
    (text: string) => saveComposerDraft(draftScope, text),
    [draftScope],
  );
  if (
    selectionRef.current.workspaceId !== workspace.id ||
    selectionRef.current.sessionId !== sessionId
  ) {
    selectionRef.current = { workspaceId: workspace.id, sessionId };
    activeSessionRef.current = sessionId;
  }
  const visibleSessionId = activeSessionRef.current;
  const liveTurn = visibleSessionId ? liveTurns[visibleSessionId] : undefined;
  const storedMessages =
    history?.sessionId === visibleSessionId ? history.messages : [];
  const messages =
    liveTurn &&
    !storedMessages.some(
      (message) => message.role === "user" && message.turnId === liveTurn.turnId,
    )
      ? [...storedMessages, liveTurn.prompt]
      : storedMessages;
  const isResponding = Boolean(liveTurn);
  const activeTimeline = liveTurn?.timeline ?? [];
  const planSteps = liveTurn?.plan ?? [];
  const approvalCalls = liveTurn?.pendingApprovals ?? [];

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

  // Load persisted history whenever the active session changes
  useEffect(() => {
    setError(null);
    setDraft(null);
    if (sessionId) setDraftSelection(null);
    if (!sessionId) setHistory(null);
    if (!sessionId || !isTauri()) return;
    let active = true;
    const request = ++historyRequestRef.current;
    void getSessionHistory(sessionId)
      .then((history) => {
        if (active && request === historyRequestRef.current) {
          setHistory({ sessionId, messages: history });
        }
      })
      .catch((cause) => {
        if (active && request === historyRequestRef.current) {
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

  const approvalHistory = useMemo(() => {
    const records = new Map<string, ApprovalRecord>();
    const messages = history?.sessionId === visibleSessionId ? history.messages : [];
    for (const message of messages) {
      for (const entry of message.trace ?? []) {
        if (entry.type === "approval") records.set(entry.record.id, entry.record);
      }
    }
    for (const record of liveTurn?.decisions ?? []) records.set(record.id, record);
    return Array.from(records.values());
  }, [history, visibleSessionId, liveTurn?.decisions]);

  // Keep latest message / tool activity in view
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, liveTurn?.timeline, planSteps.length]);

  const updateLiveTurn = useCallback(
    (id: string, update: (turn: LiveChatTurn) => LiveChatTurn) => {
      setLiveTurns((previous) => {
        const turn = previous[id];
        return turn ? { ...previous, [id]: update(turn) } : previous;
      });
    },
    [],
  );

  const appendTurnText = useCallback(
    (id: string, delta: string) => {
      if (!delta) return;
      updateLiveTurn(id, (turn) => {
        const timeline = [...turn.timeline];
        const last = timeline[timeline.length - 1];
        if (last?.type === "text") {
          timeline[timeline.length - 1] = { ...last, text: last.text + delta };
        } else {
          timeline.push({ id: `text-${timeline.length}`, type: "text", text: delta });
        }
        return { ...turn, timeline };
      });
    },
    [updateLiveTurn],
  );

  const upsertTurnToolCall = useCallback(
    (id: string, incoming: ToolCallItem) => {
      updateLiveTurn(id, (turn) => {
        const timeline = [...turn.timeline];
        const block = timeline.findIndex(
          (entry) =>
            entry.type === "tools" &&
            entry.calls.some((call) => call.id === incoming.id),
        );
        const existing = timeline[block];
        if (existing?.type === "tools") {
          timeline[block] = {
            ...existing,
            calls: existing.calls.map((call) =>
              call.id === incoming.id
                ? {
                    ...call,
                    ...incoming,
                    detail: incoming.detail ?? call.detail,
                    result: incoming.result ?? call.result,
                  }
                : call,
            ),
          };
        } else {
          const last = timeline[timeline.length - 1];
          if (last?.type === "tools") {
            timeline[timeline.length - 1] = { ...last, calls: [...last.calls, incoming] };
          } else {
            timeline.push({ id: `tools-${timeline.length}`, type: "tools", calls: [incoming] });
          }
        }
        return { ...turn, timeline };
      });
    },
    [updateLiveTurn],
  );

  const handleUpdateEvent = useCallback(
    (id: string, method: string, data: unknown) => {
      const payload = isRecord(data) ? data : {};
      const update = isRecord(payload.update) ? payload.update : {};

      // Plan updates → Kokonut UI AILoadingState steps
      const rawPlan = method === "turn/plan/updated" ? payload.plan
        : method === "session/update" && update.sessionUpdate === "plan" ? update.entries : null;
      if (Array.isArray(rawPlan)) {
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
                : typeof item.content === "string" ? item.content
                : `Step ${idx + 1}`,
            status,
          };
        });
        updateLiveTurn(id, (turn) => ({ ...turn, plan: mapped }));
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

        upsertTurnToolCall(id, {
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
        const kind = update.sessionUpdate;
        if (kind === "tool_call" || kind === "tool_call_update") {
          const toolId =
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

          upsertTurnToolCall(id, {
            id: toolId,
            tool: `${toolKind} ${title}`.toLowerCase(),
            running: title,
            done: title,
            detail,
            state: nextState,
          });
        }
      }
    },
    [updateLiveTurn, upsertTurnToolCall],
  );

  const sendPromptText = useCallback(
    async (text: string, selectedModel?: string) => {
      setError(null);
      const trimmed = text.trim();
      if (!trimmed || !isTauri()) return;

      while (permissionSaveRef.current) {
        const save = permissionSaveRef.current;
        const saved = await save;
        if (!saved && !permissionSaveRef.current) return;
      }
      if (modelSaveRef.current && !(await modelSaveRef.current)) return;

      if (!session && !source?.available) {
        setError(
          agentCatalog.loading
            ? "Local providers are still loading."
            : source
              ? `Set up ${source.name} in Providers before starting a chat.`
              : "Set up a provider before starting a chat.",
        );
        return;
      }
      const targetSession =
        session ??
        (source
          ? await onEnsureSession(
              trimmed,
              source.runtime,
              source.profile?.id,
              (source.profile && source.profile.kind !== "openCodeCatalog") || selectedModel === agentDefaultModel
                ? undefined
                : selectedModel,
            )
          : null);
      if (!targetSession) return;
      if (selectionRef.current.workspaceId !== targetSession.workspaceId) return;
      const selected = selectionRef.current.sessionId;
      if (selected !== null && selected !== targetSession.id) return;
      activeSessionRef.current = targetSession.id;
      const id = targetSession.id;
      if (runningSessions.current.has(id)) return;
      runningSessions.current.add(id);
      setLiveTurns((previous) => ({
        ...previous,
        [id]: {
          prompt: {
            turnId: `local-${Date.now()}`,
            role: "user",
            text: trimmed,
            at: Date.now(),
            status: null,
          },
          turnId: null,
          timeline: [],
          plan: [],
          pendingApprovals: [],
          decisions: [],
        },
      }));
      let turnError: string | null = null;

      try {
        await sendAgentPrompt(
          id,
          {
            text: trimmed,
            includeGlobalMemory,
            includeWorkspaceMemory,
          },
          (event: AgentEvent) => {
            switch (event.type) {
              case "started":
                updateLiveTurn(id, (turn) => ({ ...turn, turnId: event.turnId }));
                break;
              case "text":
                if (event.delta.trim()) onSessionReply(id);
                appendTurnText(id, event.delta);
                break;
              case "update":
                handleUpdateEvent(id, event.method, event.data);
                break;
              case "approval":
                updateLiveTurn(id, (turn) => ({
                  ...turn,
                  pendingApprovals: [...turn.pendingApprovals, toApprovalCall(event)],
                }));
                break;
              case "approvalClosed": {
                const record = event.record;
                updateLiveTurn(id, (turn) => ({
                  ...turn,
                  pendingApprovals: turn.pendingApprovals.filter(
                    (call) => call.id !== event.approvalId,
                  ),
                  decisions: record ? [...turn.decisions, record] : turn.decisions,
                }));
                break;
              }
              case "titleUpdated":
                onSessionTitleUpdated?.(targetSession.workspaceId, id, event.title);
                break;
            }
          },
        );
      } catch (cause) {
        turnError = agentErrorMessage(cause, "Agent turn failed.");
      } finally {
        if (activeSessionRef.current === id) {
          const request = ++historyRequestRef.current;
          try {
            const updated = await getSessionHistory(id);
            if (activeSessionRef.current === id && request === historyRequestRef.current) {
              setHistory({ sessionId: id, messages: updated });
            }
          } catch (cause) {
            turnError ??= agentErrorMessage(cause, "Could not reload chat history.");
          }
          if (turnError && activeSessionRef.current === id) setError(turnError);
        }
        runningSessions.current.delete(id);
        setLiveTurns((previous) => {
          const next = { ...previous };
          delete next[id];
          return next;
        });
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
      agentCatalog.loading,
      session,
      source,
      updateLiveTurn,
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
      await sendPromptText(text, model);
    },
    [sendPromptText],
  );

  const handleRevertToMessage = useCallback(
    async (index: number, turnId: string, promptText: string) => {
      if (isResponding) return;
      setError(null);
      const id = activeSessionRef.current;
      if (id && isTauri() && !turnId.startsWith("local-")) {
        try {
          const result = await revertSessionTurn(id, turnId, true);
          if (activeSessionRef.current !== id) return;
          setHistory({ sessionId: id, messages: result.messages });
        } catch (cause) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not revert changes for that turn.",
          );
          return;
        }
      } else {
        setHistory(id ? { sessionId: id, messages: messages.slice(0, index) } : null);
      }
      setDraft({ text: promptText, key: Date.now() });
    },
    [isResponding, messages],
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
          if (activeSessionRef.current !== id) return;
          setHistory({ sessionId: id, messages: result.messages });
        } catch (cause) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not revert changes before retrying.",
          );
          return;
        }
      } else {
        setHistory(id ? { sessionId: id, messages: messages.slice(0, cutIndex) } : null);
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

  const reportedDefault = catalog?.models.find((model) => model.isDefault);
  const providerModels = providerCatalog.find((provider) => provider.id === catalogProviderId)?.models ?? [];
  const models: PromptModel[] = profileModel ? providerModels.map(({ id, name }) => ({ name: id, label: name })) : [
    {
      name: agentDefaultModel,
      label: catalog?.loading ? "Loading models…" : reportedDefault ? `Default (${reportedDefault.name})` : "Agent default",
      description: catalog?.error,
    },
    ...(catalog?.models.map((model) => ({
      name: model.id,
      label: model.name,
      description: model.description ?? undefined,
    })) ?? []),
  ];
  if (profileModel && !models.some((model) => model.name === profileModel)) models.push({ name: profileModel });
  if (modelId && !models.some((model) => model.name === modelId)) models.push({ name: modelId });
  const modelOptions = models.map((model) => ({ ...model, icon: <AgentIcon source={source} /> }));

  function handlePickModel(choice: string) {
    if (!source || (source.profile && !catalogProviderId) || choice === modelId || isResponding || modelSaveRef.current) return;
    const selectedModel = choice === agentDefaultModel ? null : choice;
    const profile = source.profile;
    if (!session) {
      if (profile && selectedModel) saveChatProviderModel(profile.id, profile.model, selectedModel);
      setDraftSelection({ workspaceId: workspace.id, version: draftVersion, sourceKey: source.key, modelId: selectedModel });
      return;
    }
    const save = setSessionModel(session.id, selectedModel ?? reportedDefault?.id ?? null)
      .then((updated) => {
        if (profile && updated.modelId) saveChatProviderModel(profile.id, profile.model, updated.modelId);
        onSessionModelChanged(updated);
        return true;
      })
      .catch((cause: unknown) => {
        if (activeSessionRef.current === session.id) setError(agentErrorMessage(cause, "Could not change the model."));
        return false;
      });
    modelSaveRef.current = save;
    void save.finally(() => {
      if (modelSaveRef.current === save) modelSaveRef.current = null;
    });
  }
  const approvalOpen = approvalCalls.length > 0;
  const hasConversation =
    messages.length > 0 ||
    isResponding ||
    activeTimeline.length > 0 ||
    planSteps.length > 0;

  return (
    <div className="@container h-full w-full">
      <Dialog open={approvalOpen}>
        <DialogContent
          showCloseButton={false}
          className="max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] gap-3 overflow-y-auto sm:max-w-sm"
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
          <DialogHeader className="flex-row items-center justify-between gap-3">
            <DialogTitle
              ref={approvalTitleRef}
              tabIndex={-1}
              className="outline-none"
            >
              Permission required
            </DialogTitle>
            {approvalCalls.length > 1 && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                1 of {approvalCalls.length} waiting
              </span>
            )}
            <DialogDescription className="sr-only">
              Review this tool request before it runs.
            </DialogDescription>
          </DialogHeader>
          <AIToolApproval
            calls={approvalCalls}
            compact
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
                  msg.trace,
                  msg.text,
                );
                const plan = msg.trace?.find((entry) => entry.type === "plan");
                const expired = msg.trace?.filter((entry) => entry.type === "pendingApproval") ?? [];
                return (
                  <div
                    key={`${msg.turnId}-assistant-${idx}`}
                    className="group flex w-full flex-col gap-2"
                  >
                    {msg.status === "interrupted" && (
                      <p className="text-xs font-medium text-muted-foreground">
                        {finalText.trim()
                          ? "Turn interrupted · Partial reply recovered"
                          : "Turn interrupted"}
                      </p>
                    )}
                    {plan && plan.steps.length > 0 && (
                      <details className="text-xs text-muted-foreground">
                        <summary className="cursor-pointer">Plan</summary>
                        <ul className="mt-1 space-y-1 pl-4">
                          {plan.steps.map((step, index) => (
                            <li key={index}>
                              {step.label} · {step.status === "done" ? "Done" : step.status === "running" ? "In progress when the turn ended" : "Pending"}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {expired.length > 0 && (
                      <details className="text-xs text-muted-foreground">
                        <summary className="cursor-pointer">Expired permission requests</summary>
                        <ul className="mt-1 space-y-1 pl-4">
                          {expired.map((request) => (
                            <li key={request.id} className="break-all font-mono">
                              {request.target || "Tool approval"}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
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
            {liveTurn &&
              planSteps.length === 0 &&
              activeTimeline.length === 0 &&
              approvalCalls.length === 0 && (
                <div className="flex items-center justify-start py-1">
                  <AITextLoading
                    className="justify-start text-sm font-medium text-muted-foreground"
                    showElapsed
                    startedAt={liveTurn.prompt.at}
                    texts={[
                      "Thinking...",
                      "Reading workspace...",
                      "Analyzing...",
                      "Working...",
                    ]}
                  />
                </div>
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
          key={sessionId ?? workspace.id}
          className="max-w-none py-2"
          commands={composerCommands}
          draft={draft}
          initialText={initialDraft}
          headerText=""
          models={modelOptions}
          modelValue={modelId ?? agentDefaultModel}
          onModelChange={handlePickModel}
          providerPicker={
            <AgentPicker
              sources={sources}
              selected={source}
              label="Chat provider"
              locked={Boolean(session)}
              onSelect={(next) => {
                if (next.key === source?.key) return;
                setError(null);
                setDraftSelection({
                  workspaceId: workspace.id, version: draftVersion, sourceKey: next.key,
                  modelId: next.profile?.kind === "openCodeCatalog"
                    ? loadChatProviderModel(next.profile.id, next.profile.model)
                    : next.profile?.model ?? (next.key === defaultSourceKey ? defaultModelId : null),
                });
              }}
            />
          }
          onStop={handleStop}
          onSubmit={handleSubmit}
          onTextChange={saveDraft}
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
