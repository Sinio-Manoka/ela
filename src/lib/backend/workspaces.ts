import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export interface Workspace {
  id: string;
  name: string;
  path: string;
}

export interface WorkspaceCatalog {
  activeWorkspaceId: string | null;
  workspaces: Workspace[];
}

export function listWorkspaces() {
  return invoke<WorkspaceCatalog>("list_workspaces");
}

export async function pickWorkspace() {
  const path = await open({ directory: true, multiple: false, title: "Open a workspace" });
  return path === null ? null : invoke<Workspace>("open_workspace", { path });
}

export function selectWorkspace(id: string | null) {
  return invoke<void>("select_workspace", { id });
}

export function openWorkspaceFolder(id: string) {
  return invoke<void>("open_workspace_folder", { id });
}

export function renameWorkspace(id: string, name: string) {
  return invoke<Workspace>("rename_workspace", { id, name });
}

export function archiveWorkspace(id: string) {
  return invoke<void>("archive_workspace", { id });
}
