import dagre from "@dagrejs/dagre";
import type { XYPosition } from "@xyflow/react";

import type { MemoryGraph } from "../../lib/backend/memory.ts";

export const NODE_WIDTH = 174;
export const NODE_HEIGHT = 64;

// Edge labels are drawn at 10px; these let the layout reserve room for them.
const LABEL_CHAR_WIDTH = 6;
const LABEL_PADDING = 24;
const LABEL_HEIGHT = 22;

export function shortLabel(title: string): string {
  return title.trim().split(/\s+/u).slice(0, 2).join(" ");
}

export function layout(graph: MemoryGraph): Map<string, XYPosition> {
  const diagram = new dagre.graphlib.Graph({ multigraph: true });
  diagram.setDefaultEdgeLabel(() => ({}));
  diagram.setGraph({ rankdir: "LR", nodesep: 64, ranksep: 90, edgesep: 24, marginx: 32, marginy: 32 });
  for (const node of graph.nodes) {
    diagram.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const edge of graph.edges) {
    diagram.setEdge(
      edge.source,
      edge.target,
      {
        width: edge.relation.length * LABEL_CHAR_WIDTH + LABEL_PADDING,
        height: LABEL_HEIGHT,
        labelpos: "c",
      },
      edge.id,
    );
  }
  dagre.layout(diagram);
  return new Map(graph.nodes.map((node) => {
    const position = diagram.node(node.id);
    return [node.id, { x: position.x - NODE_WIDTH / 2, y: position.y - NODE_HEIGHT / 2 }];
  }));
}
