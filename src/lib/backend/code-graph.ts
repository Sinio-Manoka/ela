import { invoke } from "@tauri-apps/api/core";

export interface CodeGraphStatus {
  building: boolean;
  watching: boolean;
  progress: number | null;
  fileCount: number;
  revision: number;
  partial: boolean;
}

export interface CodeRelationship {
  source: string;
  target: string;
  symbol: string;
  kind: "import" | "reference";
}

export interface CodeGraphOverview {
  paths: string[];
  total: number;
  nextOffset: number | null;
}

export interface CodeGraphResult {
  status: CodeGraphStatus;
  files: {
    path: string;
    symbols: { name: string; kind: string; line: number; definition: boolean }[];
  }[];
  edges: CodeRelationship[];
  relationships: { edges: CodeRelationship[]; total: number; nextOffset: number | null } | null;
}

export function queryCodeGraph(workspaceId: string, path: string, relationshipOffset = 0) {
  return invoke<CodeGraphResult>("query_code_graph", { workspaceId, query: "", path, relationshipOffset });
}

export function codeGraphStatus(workspaceId: string) {
  return invoke<CodeGraphStatus>("code_graph_status", { workspaceId });
}

export function codeGraphOverview(workspaceId: string, query: string, offset: number) {
  return invoke<CodeGraphOverview>("code_graph_overview", { workspaceId, query, offset });
}
