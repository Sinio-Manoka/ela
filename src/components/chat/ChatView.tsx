import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";

import AILoadingState, {
  type AgentStep,
} from "@/components/kokonutui/ai-loading";
import AI_Prompt, {
  type PromptCommand,
  type PromptModel,
} from "@/components/kokonutui/ai-prompt";
import AITextLoading from "@/components/kokonutui/ai-text-loading";
import AIToolApproval, {
  type ToolCall,
} from "@/components/kokonutui/ai-tool-approval";
import AIToolCalls, {
  type ToolCallItem,
} from "@/components/kokonutui/ai-tool-calls";
import {
  answerAgentApproval,
  cancelAgentTurn,
  getSessionHistory,
  runtimeInventory,
  sendAgentPrompt,
  type AgentEvent,
  type Message,
  type Session,
} from "@/lib/backend/agents";
import { listProviders, type Provider } from "@/lib/backend/providers";
import type { Workspace } from "@/lib/backend/workspaces";
import { useIconPack } from "@/lib/icon-packs";

interface ChatViewProps {
  workspace: Workspace;
  session: Session | null;
  onEnsureSession: (firstPrompt: string) => Promise<Session | null>;
}

const FALLBACK_MODELS: PromptModel[] = [
  {
    name: "Claude",
    description: "Claude Agent ACP runtime",
    efforts: ["Low", "Medium", "High"],
    defaultEffort: "Medium",
  },
  {
    name: "Codex",
    description: "OpenAI Codex App Server",
    efforts: ["Low", "Medium", "High"],
    defaultEffort: "Medium",
  },
  {
    name: "OpenCode",
    description: "OpenCode ACP runtime",
    efforts: ["Low", "Medium", "High"],
    defaultEffort: "Medium",
  },
];

const CHAT_COMMANDS: PromptCommand[] = [
  {
    id: "explain",
    label: "Explain",
    description: "Walk through how this works",
  },
  {
    id: "review",
    label: "Review",
    description: "Audit changes for bugs and edge cases",
  },
  {
    id: "fix",
    label: "Fix",
    description: "Diagnose and repair an issue",
  },
  {
    id: "plan",
    label: "Plan",
    description: "Break down an approach before editing",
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
      : event.method.replace(/[/_]/g, " ");

  let input: ToolCall["input"];
  if (commandStr) {
    input = commandStr;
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
    state: "approval-requested",
  };
}

export function ChatView({
  workspace,
  session,
  onEnsureSession,
}: ChatViewProps) {
  const { pack } = useIconPack();
  const WorkspaceIcon = pack.icons.workspaces;

  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [isResponding, setIsResponding] = useState(false);
  const [toolCalls, setToolCalls] = useState<ToolCallItem[]>([]);
  const [planSteps, setPlanSteps] = useState<AgentStep[]>([]);
  const [approvalCalls, setApprovalCalls] = useState<ToolCall[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<PromptModel[]>(FALLBACK_MODELS);
  const activeSessionRef = useRef<string | null>(session?.id ?? null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  activeSessionRef.current = session?.id ?? null;

  // Load models from configured providers + available runtimes
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void Promise.all([
      listProviders().catch(() => ({ selectedProviderId: null, providers: [] })),
      runtimeInventory().catch(() => []),
    ]).then(([catalog, runtimes]) => {
      if (!active) return;
      const items: PromptModel[] = [];

      for (const provider of catalog.providers as Provider[]) {
        items.push({
          name: `${provider.name} (${provider.model})`,
          description: provider.baseUrl ?? provider.kind,
          efforts: ["Low", "Medium", "High"],
          defaultEffort: "Medium",
        });
      }

      for (const rt of runtimes) {
        const label =
          rt.kind === "claude"
            ? "Claude"
            : rt.kind === "codex"
              ? "Codex"
              : "OpenCode";
        if (!items.some((m) => m.name === label)) {
          items.push({
            name: label,
            description: rt.available
              ? `${rt.executable} (${rt.source ?? "ready"})`
              : `${rt.executable} (not installed)`,
            efforts: ["Low", "Medium", "High"],
            defaultEffort: "Medium",
          });
        }
      }

      if (items.length > 0) {
        setModels(items);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Load persisted history whenever the active session changes
  useEffect(() => {
    setError(null);
    setStreamingText("");
    setIsResponding(false);
    setToolCalls([]);
    setPlanSteps([]);
    setApprovalCalls([]);
    if (!session || !isTauri()) {
      setMessages([]);
      return;
    }
    let active = true;
    void getSessionHistory(session.id)
      .then((history) => {
        if (active) setMessages(history);
      })
      .catch((cause) => {
        if (active) {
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
  }, [session?.id]);

  // Keep latest message / tool activity in view
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    messages.length,
    streamingText,
    toolCalls.length,
    planSteps.length,
    approvalCalls.length,
  ]);

  const handleUpdateEvent = useCallback(
    (method: string, data: unknown) => {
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
        const itemId =
          typeof item.id === "string" ? item.id : `item-${Date.now()}`;
        const itemType =
          typeof item.type === "string" ? item.type : "tool";
        const detail =
          typeof item.command === "string"
            ? item.command
            : typeof item.path === "string"
              ? item.path
              : typeof item.toolName === "string"
                ? item.toolName
                : undefined;

        setToolCalls((prev) => {
          const nextState =
            method === "item/completed"
              ? "output-available"
              : "input-available";
          const existing = prev.find((c) => c.id === itemId);
          if (existing) {
            return prev.map((c) =>
              c.id === itemId ? { ...c, state: nextState } : c,
            );
          }
          return [
            ...prev,
            {
              id: itemId,
              tool: itemType,
              running: `Running ${itemType}`,
              done: `Ran ${itemType}`,
              detail,
              state: nextState,
            },
          ];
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
            typeof update.title === "string" ? update.title : "Tool call";
          const status =
            typeof update.status === "string" ? update.status : "in_progress";
          const nextState: ToolCallItem["state"] =
            status === "completed"
              ? "output-available"
              : status === "failed"
                ? "output-error"
                : "input-available";

          setToolCalls((prev) => {
            const existing = prev.find((c) => c.id === id);
            if (existing) {
              return prev.map((c) =>
                c.id === id ? { ...c, running: title, done: title, state: nextState } : c,
              );
            }
            return [
              ...prev,
              {
                id,
                tool: title.toLowerCase(),
                running: title,
                done: title,
                state: nextState,
              },
            ];
          });
        }
      }
    },
    [],
  );

  const handleSubmit = useCallback(
    async (
      rawText: string,
      _model: string,
      options: {
        effort: string | null;
        files: File[];
        signal: AbortSignal;
        command: PromptCommand | null;
      },
    ) => {
      setError(null);
      const prefix = options.command ? `/${options.command.id} ` : "";
      const text = `${prefix}${rawText}`.trim();
      if (!text) return;

      const targetSession = session ?? (await onEnsureSession(text));
      if (!targetSession) return;
      activeSessionRef.current = targetSession.id;

      const optimisticId = `local-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          turnId: optimisticId,
          role: "user",
          text,
          at: Date.now(),
          status: null,
        },
      ]);

      if (!isTauri()) {
        return;
      }

      setIsResponding(true);
      setStreamingText("");
      setToolCalls([]);
      setPlanSteps([]);
      setApprovalCalls([]);
      let accumulated = "";

      try {
        await sendAgentPrompt(
          targetSession.id,
          {
            text,
            includeGlobalMemory: true,
            includeWorkspaceMemory: true,
          },
          (event: AgentEvent) => {
            if (event.type === "text") {
              accumulated += event.delta;
              setStreamingText(accumulated);
            } else if (event.type === "update") {
              handleUpdateEvent(event.method, event.data);
            } else if (event.type === "approval") {
              setApprovalCalls((prev) => [...prev, toApprovalCall(event)]);
            } else if (event.type === "approvalClosed") {
              setApprovalCalls((prev) =>
                prev.map((call) =>
                  call.id === event.approvalId &&
                  call.state === "approval-requested"
                    ? { ...call, state: "output-available" }
                    : call,
                ),
              );
            }
          },
        );
        const updated = await getSessionHistory(targetSession.id);
        setMessages(updated);
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : "Agent turn failed.",
        );
      } finally {
        setIsResponding(false);
        setStreamingText("");
      }
    },
    [handleUpdateEvent, onEnsureSession, session],
  );

  const handleStop = useCallback(() => {
    const id = activeSessionRef.current;
    if (!id || !isTauri()) return;
    void cancelAgentTurn(id).catch(() => {});
  }, []);

  const handleApprovalRespond = useCallback(
    (approvalId: string, approved: boolean) => {
      const id = activeSessionRef.current;
      setApprovalCalls((prev) =>
        prev.map((call) =>
          call.id === approvalId
            ? {
                ...call,
                state: approved ? "approval-responded" : "output-denied",
              }
            : call,
        ),
      );
      if (!id || !isTauri()) return;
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

  const defaultModelName = useMemo(() => models[0]?.name ?? "Claude", [models]);
  const hasConversation =
    messages.length > 0 ||
    isResponding ||
    streamingText.length > 0 ||
    toolCalls.length > 0 ||
    planSteps.length > 0 ||
    approvalCalls.length > 0;

  return (
    <div className="flex h-full w-full flex-col">
      {/* Scrollable conversation area */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8">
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
                  className="flex w-full justify-end"
                >
                  <div className="max-w-[78%] rounded-2xl border border-border bg-card px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                    {msg.text}
                  </div>
                </div>
              ) : (
                <div
                  key={`${msg.turnId}-assistant-${idx}`}
                  className="w-full text-sm leading-relaxed whitespace-pre-wrap text-foreground/90"
                >
                  {msg.text}
                </div>
              ),
            )}

            {/* Kokonut UI AI State Loading for multi-step plans */}
            {planSteps.length > 0 && (
              <AILoadingState
                className="max-w-none py-0"
                collapseWhenDone
                steps={planSteps}
              />
            )}

            {/* Kokonut UI AI Tool Calls for streaming tool execution */}
            {toolCalls.length > 0 && (
              <AIToolCalls
                calls={toolCalls}
                className="max-w-none py-0"
              />
            )}

            {/* Kokonut UI AI Tool Approval for consequential actions */}
            {approvalCalls.length > 0 && (
              <AIToolApproval
                calls={approvalCalls}
                className="max-w-none py-0"
                onRespond={(id, approved) =>
                  handleApprovalRespond(id, approved)
                }
              />
            )}

            {/* Kokonut UI AI Text Loading while waiting for first tokens */}
            {isResponding &&
              !streamingText &&
              planSteps.length === 0 &&
              toolCalls.length === 0 &&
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

            {/* Live streaming assistant reply */}
            {streamingText && (
              <div className="w-full text-sm leading-relaxed whitespace-pre-wrap text-foreground/90">
                {streamingText}
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* Error banner */}
      {error && (
        <div className="mx-auto w-full max-w-4xl px-8 pb-1">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        </div>
      )}

      {/* Kokonut UI AI Prompt composer */}
      <div className="mx-auto w-full max-w-4xl shrink-0 px-8 pb-3">
        <AI_Prompt
          className="max-w-none py-2"
          commands={CHAT_COMMANDS}
          defaultModel={defaultModelName}
          headerText=""
          models={models}
          onStop={handleStop}
          onSubmit={handleSubmit}
          placeholder={`Ask anything about ${workspace.name}. Type / for commands`}
        />
      </div>
    </div>
  );
}
