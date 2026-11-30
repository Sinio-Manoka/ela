import { useMemo } from "react";

import type { MemoryGraph, MemoryNode } from "@/lib/backend/memory";

const WIDTH = 900;
const HEIGHT = 620;
const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 };

const NODE_COLORS: Record<MemoryNode["kind"], string> = {
  fact: "var(--primary)",
  decision: "var(--chart-3)",
  preference: "var(--chart-2)",
  convention: "var(--chart-5)",
  note: "var(--muted-foreground)",
};

interface Point {
  x: number;
  y: number;
}

function graphPositions(
  graph: MemoryGraph,
  selectedNodeId: string | null,
): Map<string, Point> {
  const degree = new Map(graph.nodes.map((node) => [node.id, 0]));
  const neighbors = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
    neighbors.set(edge.source, (neighbors.get(edge.source) ?? new Set()).add(edge.target));
    neighbors.set(edge.target, (neighbors.get(edge.target) ?? new Set()).add(edge.source));
  }

  const focus =
    graph.nodes.find((node) => node.id === selectedNodeId) ??
    [...graph.nodes].sort(
      (left, right) =>
        (degree.get(right.id) ?? 0) - (degree.get(left.id) ?? 0),
    )[0];
  if (!focus) return new Map();

  const adjacent = new Set(neighbors.get(focus.id) ?? []);
  const firstRing = graph.nodes.filter(
    (node) => node.id !== focus.id && adjacent.has(node.id),
  );
  const outerRing = graph.nodes.filter(
    (node) => node.id !== focus.id && !adjacent.has(node.id),
  );
  const points = new Map<string, Point>([[focus.id, CENTER]]);

  const placeRing = (nodes: MemoryNode[], radius: number, phase: number) => {
    nodes.forEach((node, index) => {
      const angle = phase + (2 * Math.PI * index) / Math.max(nodes.length, 1);
      points.set(node.id, {
        x: CENTER.x + Math.cos(angle) * radius,
        y: CENTER.y + Math.sin(angle) * radius,
      });
    });
  };

  placeRing(firstRing, firstRing.length > 10 ? 180 : 145, -Math.PI / 2);
  placeRing(outerRing, 260, Math.PI / Math.max(outerRing.length, 1));
  return points;
}

function edgePath(start: Point, end: Point, offset: number) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.max(Math.hypot(dx, dy), 1);
  const curve = {
    x: (start.x + end.x) / 2 - (dy / length) * offset,
    y: (start.y + end.y) / 2 + (dx / length) * offset,
  };
  const label = {
    x: start.x * 0.25 + curve.x * 0.5 + end.x * 0.25,
    y: start.y * 0.25 + curve.y * 0.5 + end.y * 0.25,
  };
  return {
    d: `M ${start.x} ${start.y} Q ${curve.x} ${curve.y} ${end.x} ${end.y}`,
    label,
  };
}

function shortLabel(text: string, limit = 22) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function KnowledgeGraphCanvas({
  graph,
  selectedNodeId,
  onSelectNode,
}: {
  graph: MemoryGraph;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
}) {
  const points = useMemo(
    () => graphPositions(graph, selectedNodeId),
    [graph, selectedNodeId],
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/70 bg-background/45">
      <svg
        role="group"
        aria-label={`Knowledge graph with ${graph.nodes.length} nodes and ${graph.edges.length} relationships`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="block h-full min-h-[440px] w-full min-w-[620px]"
      >
        <defs>
          <pattern
            id="knowledge-grid"
            width="28"
            height="28"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1" cy="1" r="0.8" fill="var(--border)" />
          </pattern>
          <marker
            id="knowledge-arrow"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="3"
            orient="auto"
            markerUnits="strokeWidth"
          >
            <path d="M0,0 L0,6 L7,3 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>
        <rect width={WIDTH} height={HEIGHT} fill="url(#knowledge-grid)" />

        <g aria-label="Relationships">
          {graph.edges.map((edge, index) => {
            const start = points.get(edge.source);
            const end = points.get(edge.target);
            if (!start || !end) return null;
            const curve = edgePath(start, end, (index % 3 - 1) * 12);
            const labelWidth = Math.min(150, edge.relation.length * 5.7 + 14);
            return (
              <g key={edge.id}>
                <path
                  d={curve.d}
                  fill="none"
                  stroke="var(--muted-foreground)"
                  strokeOpacity="0.38"
                  strokeWidth="1.25"
                  markerEnd="url(#knowledge-arrow)"
                />
                <rect
                  x={curve.label.x - labelWidth / 2}
                  y={curve.label.y - 8}
                  width={labelWidth}
                  height="16"
                  rx="4"
                  fill="var(--background)"
                  fillOpacity="0.94"
                />
                <text
                  x={curve.label.x}
                  y={curve.label.y + 3}
                  textAnchor="middle"
                  fontSize="9"
                  fill="var(--muted-foreground)"
                >
                  {shortLabel(edge.relation, 24)}
                </text>
              </g>
            );
          })}
        </g>

        <g aria-label="Knowledge nodes">
          {graph.nodes.map((node) => {
            const point = points.get(node.id);
            if (!point) return null;
            const selected = node.id === selectedNodeId;
            return (
              <g
                key={node.id}
                role="button"
                aria-label={`${node.kind}: ${node.title}`}
                aria-pressed={selected}
                tabIndex={0}
                onClick={() => onSelectNode(node.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
                className="group cursor-pointer outline-none focus-visible:outline-none"
              >
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={selected ? 31 : 26}
                  fill="var(--card)"
                  stroke={NODE_COLORS[node.kind]}
                  strokeOpacity={selected ? 1 : 0.68}
                  strokeWidth={selected ? 2.5 : 1.5}
                  className="transition-[r,stroke-opacity] duration-150 group-focus-visible:stroke-foreground"
                />
                <circle
                  cx={point.x}
                  cy={point.y}
                  r="3"
                  fill={NODE_COLORS[node.kind]}
                />
                <text
                  x={point.x}
                  y={point.y + 43}
                  textAnchor="middle"
                  fontSize="11"
                  fill="var(--foreground)"
                >
                  {shortLabel(node.title)}
                </text>
                <title>{`${node.kind}: ${node.title}`}</title>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
