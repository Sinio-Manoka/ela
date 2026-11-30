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

export interface MemoryAnswer {
  revision: number;
  model: string;
  license: string;
  matches: { nodeId: string; excerpt: string; similarity: number }[];
}

export function queryMemoryGraph(scope: MemoryScope, query: string) {
  return invoke<MemoryAnswer>("query_memory_graph", { scope, query });
}

export async function applyMemoryGraphEdits(
  scope: MemoryScope,
  edits: MemoryEdit[],
  expectedRevision: number,
) {
  const graph = await invoke<MemoryGraph>("apply_memory_graph_edits", {
    scope,
    edits,
    expectedRevision,
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("ela:memory-graph-changed"));
  }
  return graph;
}

export async function clearMemoryGraph(scope: MemoryScope) {
  const graph = await getMemoryGraph(scope);
  if (graph.nodes.length === 0) return graph;
  return applyMemoryGraphEdits(
    scope,
    graph.nodes.map((node) => ({ type: "removeNode", id: node.id })),
    graph.revision,
  );
}
