import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Check, ShieldAlert, X } from "lucide-react";

import AI_Prompt, {
  type PromptCommand,
  type PromptModel,
} from "@/components/kokonutui/ai-prompt";
import { Button } from "@/components/ui/button";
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
import { cn } from "@/lib/utils";

interface PendingApproval {
  approvalId: string;
  method: string;
  details: unknown;
  canAllow: boolean;
}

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

export function ChatView({
  workspace,
  session,
  onEnsureSession,
}: ChatViewProps) {
  const { pack } = useIconPack();
  const WorkspaceIcon = pack.icons.workspaces;

  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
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
    setApprovals([]);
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

  // Keep latest message in view
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingText, approvals.length]);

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

      setStreamingText("");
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
            } else if (event.type === "approval") {
              setApprovals((prev) => [
                ...prev,
                {
                  approvalId: event.approvalId,
                  method: event.method,
                  details: event.details,
                  canAllow: event.canAllow,
                },
              ]);
            } else if (event.type === "approvalClosed") {
              setApprovals((prev) =>
                prev.filter((a) => a.approvalId !== event.approvalId),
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
        setStreamingText("");
        setApprovals([]);
      }
    },
    [onEnsureSession, session],
  );

  const handleStop = useCallback(() => {
    const id = activeSessionRef.current;
    if (!id || !isTauri()) return;
    void cancelAgentTurn(id).catch(() => {});
  }, []);

  const handleApproval = useCallback(
    async (approvalId: string, decision: "allowOnce" | "deny") => {
      const id = activeSessionRef.current;
      if (!id || !isTauri()) return;
      try {
        await answerAgentApproval(id, approvalId, decision);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not submit approval decision.",
        );
      }
    },
    [],
  );

  const defaultModelName = useMemo(() => models[0]?.name ?? "Claude", [models]);
  const hasConversation = messages.length > 0 || streamingText.length > 0;

  return (
    <div className="flex h-full w-full flex-col">
      {/* Scrollable conversation area */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">
        {!hasConversation ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <div className="flex max-w-md flex-col items-center gap-3">
              <WorkspaceIcon className="size-8 text-foreground/70" />
              <h1 className="text-xl font-medium tracking-tight text-foreground">
                {session
                  ? session.title
                  : `What should we work on in ${workspace.name}?`}
              </h1>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 py-6">
            {messages.map((msg, idx) => (
              <div
                key={`${msg.turnId}-${msg.role}-${idx}`}
                className={cn(
                  "flex w-full",
                  msg.role === "user" ? "justify-end" : "justify-start",
                )}
              >
                <div
                  className={cn(
                    "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap",
                    msg.role === "user"
                      ? "bg-accent text-foreground"
                      : "bg-transparent text-foreground/90",
                  )}
                >
                  {msg.text}
                </div>
              </div>
            ))}

            {streamingText && (
              <div className="flex w-full justify-start">
                <div className="max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground/90">
                  {streamingText}
                </div>
              </div>
            )}

            {approvals.map((approval) => (
              <div
                key={approval.approvalId}
                className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 text-xs"
              >
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <ShieldAlert className="size-4 text-primary" />
                  <span>Approval requested: {approval.method}</span>
                </div>
                <pre className="max-h-32 overflow-auto rounded-md bg-background/70 p-2 font-mono text-[11px] text-muted-foreground">
                  {JSON.stringify(approval.details, null, 2)}
                </pre>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void handleApproval(approval.approvalId, "deny")
                    }
                    className="gap-1"
                  >
                    <X className="size-3" />
                    <span>Deny</span>
                  </Button>
                  {approval.canAllow && (
                    <Button
                      size="xs"
                      onClick={() =>
                        void handleApproval(approval.approvalId, "allowOnce")
                      }
                      className="gap-1"
                    >
                      <Check className="size-3" />
                      <span>Allow once</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}

            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* Error banner */}
      {error && (
        <div className="mx-auto w-full max-w-2xl px-6 pb-1">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        </div>
      )}

      {/* Kokonut UI AI Prompt composer */}
      <div className="mx-auto w-full max-w-2xl shrink-0 px-4 pb-2">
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
