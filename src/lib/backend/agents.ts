import { Channel, invoke } from "@tauri-apps/api/core";
import type { ProjectReference } from "@/lib/project-references";
import type { TerminalEvent } from "./terminal";

export type AgentRuntime = "codex" | "claude" | "antigravity" | "copilot" | "openCode";

export const agentRuntimeLabels: Record<AgentRuntime, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Google Antigravity",
  copilot: "GitHub Copilot",
  openCode: "OpenCode",
};
export type TurnStatus = "completed" | "cancelled" | "failed" | "interrupted";
export type ApprovalDecision = "allowOnce" | "deny";

export interface RuntimeInfo {
  kind: AgentRuntime;
  executable: string;
  available: boolean;
  source: "managed" | "path" | "localInstall" | null;
  needsAdapter?: boolean;
}

export interface RuntimeModel {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
}

export interface RuntimeProbe {
  runtime: RuntimeInfo;
  protocol: "codexAppServer" | "acpV1";
  version: string | null;
  signedIn: boolean | null;
  canResume: boolean;
  providerProfiles: boolean;
}

export interface Session {
  id: string;
  workspaceId: string | null;
  runtime: AgentRuntime;
  providerId?: string;
  modelId?: string;
  title: string;
  createdAt: number;
  lastUsedAt: number;
  archived: boolean;
  providerHandoffPending?: boolean;
  runtimeSessionId?: string;
}

export interface ApprovalRecord {
  id: string;
  title: string;
  target: string;
  allowed: boolean;
  automatic: boolean;
}

export type MessageTraceEntry =
  | { type: "text"; text: string }
  | { type: "contextCompaction" }
  | ContextUsage
  | { type: "approval"; record: ApprovalRecord }
  | { type: "plan"; steps: { label: string; status: "done" | "running" | "pending" }[] }
  | { type: "pendingApproval"; id: string; target: string }
  | {
      type: "tool";
      id: string;
      tool: string;
      running: string;
      done: string;
      detail?: string;
      result?: string;
      durationMs?: number;
      state:
        | "input-streaming"
        | "input-available"
        | "approval-requested"
        | "approval-responded"
        | "output-available"
        | "output-error"
        | "output-denied";
    };

export interface ContextUsage {
  type: "contextUsage";
  used: number | null;
  limit: number | null;
  runtime: AgentRuntime;
  model: string | null;
  provider: string | null;
}

export interface Message {
  turnId: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  status: TurnStatus | null;
  attachments?: MessageAttachment[];
  trace?: MessageTraceEntry[];
}

export interface MessageAttachment {
  name: string;
  mimeType: string;
  size: number;
  projectReference?: ProjectReference;
}

export interface SessionSearchResults {
  hits: {
    sessionId: string;
    title: string;
    turnId: string | null;
    role: Message["role"] | null;
    excerpt: string;
  }[];
  truncated: boolean;
}

export interface AgentPrompt {
  text: string;
  includeGlobalMemory?: boolean;
  includeWorkspaceMemory?: boolean;
  attachments?: AgentPromptAttachment[];
  attachmentSourceIds?: (string | null)[];
  effort?: string | null;
  readOnlyWorkspace?: boolean;
}

export type AgentPromptAttachment =
  | { type: "text"; name: string; content: string; projectReference?: ProjectReference }
  | { type: "image"; name: string; mimeType: string; data: string; projectReference: ProjectReference }
  | {
      type: "pdf";
      name: string;
      projectReference?: ProjectReference;
      data: string;
      content: string;
      pageImages: { pageNumber: number; data: string }[];
      scannedPages: number[];
      pageCount: number;
      textTruncated: boolean;
      imagePagesTruncated: boolean;
    };

export type AgentEvent = { turnId: string } & (
  | { type: "started" }
  | { type: "text"; delta: string }
  | { type: "update"; method: string; data: unknown }
  | { type: "approval"; approvalId: string; method: string; details: unknown; canAllow: boolean }
  | { type: "approvalClosed"; approvalId: string; record: ApprovalRecord | null }
  | { type: "titleUpdated"; title: string }
  | { type: "finished"; status: TurnStatus }
);

export function runtimeInventory() {
  return invoke<RuntimeInfo[]>("runtime_inventory");
}

export function listRuntimeModels(kind: AgentRuntime) {
  return invoke<RuntimeModel[]>("list_runtime_models", { kind });
}

export function probeRuntime(kind: AgentRuntime) {
  return invoke<RuntimeProbe>("probe_runtime", { kind });
}

export function installRuntime(kind: AgentRuntime) {
  return invoke<RuntimeInfo>("install_runtime", { kind });
}

export function runtimeHasApiKey(kind: AgentRuntime) {
  return invoke<boolean>("runtime_has_api_key", { kind });
}

/** Saves the key in the OS credential vault; `null` removes it. */
export function setRuntimeApiKey(kind: AgentRuntime, key: string | null) {
  return invoke<void>("set_runtime_api_key", { kind, key });
}

export function startRuntimeSignIn(kind: AgentRuntime, cols: number, rows: number, onEvent: (event: TerminalEvent) => void) {
  return invoke<string>("start_runtime_sign_in", { kind, cols, rows, events: new Channel(onEvent) });
}

export function createSession(workspaceId: string, runtime: AgentRuntime, title: string, providerId: string | null = null, modelId: string | null = null) {
  return invoke<Session>("create_session", { workspaceId, runtime, title, providerId, modelId });
}

export function createStandaloneSession(runtime: AgentRuntime, title: string, providerId: string | null = null, modelId: string | null = null) {
  return invoke<Session>("create_standalone_session", { runtime, title, providerId, modelId });
}

export function setSessionModel(id: string, modelId: string | null) {
  return invoke<Session>("set_session_model", { id, modelId });
}

export function setSessionProvider(
  id: string,
  runtime: AgentRuntime,
  providerId: string | null,
  modelId: string | null,
) {
  return invoke<Session>("set_session_provider", {
    id,
    runtime,
    providerId,
    modelId,
  });
}

export function listSessions(workspaceId: string, includeArchived = false) {
  return invoke<Session[]>("list_sessions", { workspaceId, includeArchived });
}

export function listStandaloneSessions(includeArchived = false) {
  return invoke<Session[]>("list_standalone_sessions", { includeArchived });
}

export function moveSessionToScope(id: string, workspaceId: string | null) {
  return invoke<Session>("move_session_to_scope", { id, workspaceId });
}

export function getSessionHistory(id: string) {
  return invoke<Message[]>("get_session_history", { id });
}

export function renameSession(id: string, title: string) {
  return invoke<Session>("rename_session", { id, title });
}

export function archiveSession(id: string, archived: boolean) {
  return invoke<Session>("archive_session", { id, archived });
}

export function deleteSession(id: string) {
  return invoke<void>("delete_session", { id });
}

export function searchSessions(workspaceId: string, query: string, includeArchived = false) {
  return invoke<SessionSearchResults>("search_sessions", { workspaceId, query, includeArchived });
}

export function searchStandaloneSessions(query: string, includeArchived = false) {
  return invoke<SessionSearchResults>("search_standalone_sessions", { query, includeArchived });
}

export function sendAgentPrompt(id: string, prompt: AgentPrompt, onEvent: (event: AgentEvent) => void) {
  return invoke<TurnStatus>("send_agent_prompt", { id, prompt, events: new Channel(onEvent) });
}

export function cancelAgentTurn(id: string) {
  return invoke<void>("cancel_agent_turn", { id });
}

export function compactAgentContext(id: string) {
  return invoke<Message | null>("compact_agent_context", { id });
}

export interface RevertResult {
  messages: Message[];
  restoredFiles: boolean;
}

export function answerAgentApproval(id: string, approvalId: string, decision: ApprovalDecision) {
  return invoke<void>("answer_agent_approval", { id, approvalId, decision });
}

export function revertSessionTurn(sessionId: string, turnId: string, restoreFiles = true) {
  return invoke<RevertResult>("revert_session_turn", { sessionId, turnId, restoreFiles });
}
