import { Channel, invoke } from "@tauri-apps/api/core";

export type LanguageServer = "rust" | "typeScript" | "python" | "cpp" | "go";
export type LanguageFeature = "hover" | "definition" | "references" | "completion" | "documentSymbols";

export interface Position {
  line: number;
  character: number;
}

export type LanguageEvent =
  | { type: "diagnostics"; data: unknown }
  | { type: "notice"; severity: number; message: string }
  | { type: "disconnected" };

export interface StartedLanguageServer {
  id: string;
  capabilities: Record<string, unknown>;
}

export function startLanguageServer(workspaceId: string, kind: LanguageServer, onEvent: (event: LanguageEvent) => void) {
  return invoke<StartedLanguageServer>("start_language_server", { workspaceId, kind, events: new Channel(onEvent) });
}

export function stopLanguageServer(id: string) {
  return invoke<void>("stop_language_server", { id });
}

export function openLanguageDocument(id: string, path: string, languageId: string, text: string) {
  return invoke<void>("open_language_document", { id, path, languageId, text });
}

export function changeLanguageDocument(id: string, path: string, text: string, expectedVersion: number) {
  return invoke<number>("change_language_document", { id, path, text, expectedVersion });
}

export function saveLanguageDocument(id: string, path: string) {
  return invoke<void>("save_language_document", { id, path });
}

export function closeLanguageDocument(id: string, path: string) {
  return invoke<void>("close_language_document", { id, path });
}

export function queryLanguageServer(id: string, path: string, feature: LanguageFeature, position: Position | null = null) {
  return invoke<unknown>("query_language_server", { id, path, feature, position });
}
