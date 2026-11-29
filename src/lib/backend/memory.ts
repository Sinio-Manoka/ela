import { invoke } from "@tauri-apps/api/core";

export type MemoryScope = { type: "global" } | { type: "workspace"; workspaceId: string };

export type MemoryNodeKind = "note" | "preference" | "fact" | "decision" | "convention";

export interface MemoryNode {
  id: string;
  kind: MemoryNodeKind;
  title: string;
  content: string;
}

export interface MemoryEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
}

export interface MemoryGraph {
  revision: number;
  nodes: MemoryNode[];
  edges: MemoryEdge[];
}

export interface MemoryGraphs {
  global: MemoryGraph;
  project: { workspaceId: string; graph: MemoryGraph } | null;
}

export type MemoryEdit =
  | { type: "upsertNode"; node: MemoryNode }
  | { type: "removeNode"; id: string }
  | { type: "upsertEdge"; edge: MemoryEdge }
  | { type: "removeEdge"; id: string };

export function viewMemoryGraphs(workspaceId: string | null = null) {
  return invoke<MemoryGraphs>("view_memory_graphs", { workspaceId });
}

export function getMemoryGraph(scope: MemoryScope) {
  return invoke<MemoryGraph>("get_memory_graph", { scope });
}

export function searchMemoryGraph(scope: MemoryScope, query: string) {
  return invoke<MemoryGraph>("search_memory_graph", { scope, query });
}

export function applyMemoryGraphEdits(scope: MemoryScope, edits: MemoryEdit[], expectedRevision: number) {
  return invoke<MemoryGraph>("apply_memory_graph_edits", { scope, edits, expectedRevision });
}
