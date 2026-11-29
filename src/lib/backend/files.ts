import { Channel, invoke } from "@tauri-apps/api/core";

export interface Listing<T> {
  items: T[];
  truncated: boolean;
  nextOffset: number | null;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface FileText {
  text: string;
  revision: string;
}

export type WorkspaceWatchEvent =
  | { type: "changed"; workspaceId: string }
  | { type: "failed"; workspaceId: string; message: string };

export function listWorkspaceFiles(workspaceId: string, directory: string | null = null, offset = 0) {
  return invoke<Listing<string>>("list_workspace_files", { workspaceId, directory, offset });
}

export function searchWorkspace(workspaceId: string, query: string) {
  return invoke<Listing<SearchHit>>("search_workspace", { workspaceId, query });
}

export function readWorkspaceFile(workspaceId: string, path: string) {
  return invoke<FileText>("read_workspace_file", { workspaceId, path });
}

export function writeWorkspaceFile(workspaceId: string, path: string, text: string, expectedRevision: string | null) {
  return invoke<FileText>("write_workspace_file", { workspaceId, path, text, expectedRevision });
}

export function startWorkspaceWatch(workspaceId: string, onEvent: (event: WorkspaceWatchEvent) => void) {
  return invoke<string>("start_workspace_watch", { workspaceId, events: new Channel(onEvent) });
}

export function stopWorkspaceWatch(id: string) {
  return invoke<void>("stop_workspace_watch", { id });
}
