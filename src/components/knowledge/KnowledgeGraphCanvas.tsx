import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  applyNodeChanges,
  useStore,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type ReactFlowInstance,
  type XYPosition,
} from "@xyflow/react";
import { Maximize, Minus, Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { MemoryGraph, MemoryNodeKind } from "@/lib/backend/memory";
import { useTheme } from "@/lib/themes";
import { layout, NODE_HEIGHT, NODE_WIDTH, shortLabel } from "./knowledge-layout";
import { useGraphViewport } from "./use-graph-viewport";

function loadPositions(key: string): Record<string, XYPosition> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter((entry): entry is [string, XYPosition] => {
        const value: unknown = entry[1];
        return typeof value === "object" && value !== null &&
          "x" in value && "y" in value &&
          typeof value.x === "number" && Number.isFinite(value.x) &&
          typeof value.y === "number" && Number.isFinite(value.y);
      }),
    );
  } catch {
    return {};
  }
}

function savePositions(key: string, positions: Record<string, XYPosition>) {
  try {
    localStorage.setItem(key, JSON.stringify(positions));
  } catch {
    toast.error("Could not save graph positions. Your changes will last only in this view.");
  }
}

/** A card with a connection dot only on the sides that actually have a link. */
function KnowledgeNode({ data }: NodeProps) {
  return (
    <>
      {data.incoming === true && <Handle type="target" position={Position.Left} isConnectable={false} />}
      {data.label as ReactNode}
      {data.outgoing === true && <Handle type="source" position={Position.Right} isConnectable={false} />}
    </>
  );
}

const nodeTypes: NodeTypes = { knowledge: KnowledgeNode };

/** Dots keep one size and spacing on screen however far the graph is zoomed. */
function GraphDots({ color }: { color: string }) {
  const zoom = useStore((state) => state.transform[2]);
  return (
    <Background
      variant={BackgroundVariant.Dots}
      gap={28 / zoom}
      size={2 / zoom}
      color={`color-mix(in oklch, ${color} 55%, transparent)`}
    />
  );
}

export function KnowledgeGraphCanvas({
  graph,
  layoutKey,
  selectedNodeId = null,
  onSelectNode,
  onOpenNode,
  readOnly = false,
  highlightedEdgeIds,
  showFullTitles = false,
  fitOnResize = false,
  className,
}: {
  graph: MemoryGraph;
  layoutKey: string;
  selectedNodeId?: string | null;
  onSelectNode?: (id: string | null) => void;
  onOpenNode?: (id: string) => void;
  /** A look-only preview: pan to inspect, but no selecting, dragging, zooming or toolbar. */
  readOnly?: boolean;
  highlightedEdgeIds?: ReadonlySet<string>;
  showFullTitles?: boolean;
  fitOnResize?: boolean;
  className?: string;
}) {
  const { theme, effectiveAccent } = useTheme();
  const flowId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance | null>(null);
  const storageKey = `ela:knowledge-layout:v1:${layoutKey}`;
  const positions = useRef(loadPositions(storageKey));
  const { viewport, saveViewport } = useGraphViewport(readOnly ? null : `notes.${layoutKey}.viewport`);
  const hasSavedViewport = viewport !== undefined;
  const [nodes, setNodes] = useState<Node[]>([]);
  const colors = theme.colors;
  const palette: Record<MemoryNodeKind, string> = useMemo(() => ({
    fact: effectiveAccent,
    decision: colors.chart3 ?? colors.primary,
    preference: colors.chart2 ?? colors.primary,
    convention: colors.chart5 ?? colors.primary,
    note: colors.mutedForeground,
  }), [colors, effectiveAccent]);

  const makeNodes = useCallback((reset = false): Node[] => {
    const computed = layout(graph);
    const sources = new Set(graph.edges.map((edge) => edge.source));
    const targets = new Set(graph.edges.map((edge) => edge.target));
    return graph.nodes.map((node) => ({
      id: node.id,
      type: "knowledge",
      position: (!reset && positions.current[node.id]) || computed.get(node.id) || { x: 0, y: 0 },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      data: {
        incoming: targets.has(node.id),
        outgoing: sources.has(node.id),
        label: (
          <div className="flex h-full flex-col justify-center gap-1 text-left">
            <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: palette[node.kind] }}>
              {node.kind}
            </span>
            <span title={node.title} className="line-clamp-2 break-words text-xs font-semibold leading-tight">
              {showFullTitles ? node.title : shortLabel(node.title)}
            </span>
          </div>
        ),
      },
      ariaLabel: `${node.title}, ${node.kind}`,
      style: {
        width: NODE_WIDTH,
        minHeight: NODE_HEIGHT,
        padding: "10px 14px",
        border: `1px solid ${colors.border}`,
        borderRadius: 8,
        background: colors.card,
        color: colors.foreground,
        boxShadow: "0 3px 14px rgba(0,0,0,0.12)",
      },
    }));
  }, [colors, graph, palette, showFullTitles]);

  useEffect(() => {
    setNodes(makeNodes());
    if (!hasSavedViewport) {
      const frame = requestAnimationFrame(() => void flow.current?.fitView({ padding: 0.2 }));
      return () => cancelAnimationFrame(frame);
    }
  }, [makeNodes, hasSavedViewport]);

  useEffect(() => {
    const container = containerRef.current;
    if (!fitOnResize || hasSavedViewport || !container) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void flow.current?.fitView({ padding: 0.2 }));
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [fitOnResize, hasSavedViewport]);

  const displayNodes = useMemo<Node[]>(
    () => nodes.map((node) => ({
      ...node,
      selected: node.id === selectedNodeId,
      style: {
        ...node.style,
        borderColor: node.id === selectedNodeId ? effectiveAccent : colors.border,
      },
    })),
    [nodes, selectedNodeId, effectiveAccent, colors.border],
  );
  const edges = useMemo<Edge[]>(() => graph.edges.map((edge) => {
    const highlighted = selectedNodeId === edge.source || selectedNodeId === edge.target;
    const accentEdge = highlightedEdgeIds ? highlightedEdgeIds.has(edge.id) : highlighted;
    const color = accentEdge ? effectiveAccent : colors.mutedForeground;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: "default",
      label: highlighted || readOnly ? edge.relation : undefined,
      labelStyle: { fill: colors.foreground, fontSize: 10 },
      labelBgStyle: { fill: colors.card },
      labelBgPadding: [6, 3],
      labelBgBorderRadius: 4,
      markerEnd: { type: MarkerType.ArrowClosed, color },
      style: { stroke: color, strokeWidth: accentEdge ? 2 : 1.4, opacity: selectedNodeId && !highlighted ? 0.3 : 0.7 },
    };
  }), [graph.edges, selectedNodeId, colors, effectiveAccent, highlightedEdgeIds, readOnly]);

  const onNodesChange = useCallback((changes: NodeChange<Node>[]) => {
    setNodes((current) => applyNodeChanges(changes, current));
    const moved = changes.filter((change) => change.type === "position" && change.position && !change.dragging);
    if (!readOnly && moved.length) {
      for (const change of moved) {
        if (change.type === "position" && change.position) positions.current[change.id] = change.position;
      }
      savePositions(storageKey, positions.current);
    }
  }, [readOnly, storageKey]);

  function cleanUp() {
    for (const node of graph.nodes) delete positions.current[node.id];
    savePositions(storageKey, positions.current);
    setNodes(makeNodes(true));
    requestAnimationFrame(() => void moveViewport((instance) => instance.fitView({ padding: 0.2 })));
  }

  async function moveViewport(action: (instance: ReactFlowInstance) => Promise<boolean>) {
    const instance = flow.current;
    if (instance && await action(instance)) saveViewport(instance.getViewport());
  }

  return (
    <div
      ref={containerRef}
      className={className ?? "relative min-h-[360px] min-w-0 flex-1 overflow-hidden bg-background"}
      aria-label={readOnly ? "Knowledge graph preview" : "Interactive knowledge graph"}
      onKeyDownCapture={(event) => {
        if (readOnly || event.key !== "Enter" || !(event.target instanceof HTMLElement)) return;
        const nodeId = event.target.closest(".react-flow__node")?.getAttribute("data-id");
        if (nodeId) { event.preventDefault(); event.stopPropagation(); onOpenNode?.(nodeId); }
      }}
    >
      {nodes.length > 0 && <ReactFlow
        id={flowId}
        nodes={displayNodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onNodeClick={readOnly ? undefined : (_, node) => onSelectNode?.(node.id)}
        onNodeDoubleClick={readOnly ? undefined : (_, node) => onOpenNode?.(node.id)}
        onPaneClick={readOnly ? undefined : () => onSelectNode?.(null)}
        onInit={(instance) => { flow.current = instance; }}
        nodesConnectable={false}
        nodesDraggable={!readOnly}
        nodesFocusable={!readOnly}
        elementsSelectable={!readOnly}
        edgesFocusable={false}
        panOnDrag
        zoomOnScroll={!readOnly}
        zoomOnPinch
        preventScrolling={!readOnly}
        deleteKeyCode={null}
        nodeTypes={nodeTypes}
        proOptions={{ hideAttribution: true }}
        defaultViewport={viewport}
        fitView={!viewport}
        onMoveEnd={(event, next) => { if (event) saveViewport(next); }}
        fitViewOptions={{ padding: 0.2 }}
        minZoom={0.1}
        maxZoom={2}
        zoomOnDoubleClick={false}
      >
        <GraphDots color={colors.mutedForeground} />
      </ReactFlow>}
      <div data-slot="knowledge-graph-toolbar" className="absolute top-3 left-3 flex items-center gap-1 rounded-lg border border-border/70 bg-card/95 p-1 shadow-sm">
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Zoom in" title="Zoom in" onClick={() => void moveViewport((instance) => instance.zoomIn())}>
          <Plus className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Zoom out" title="Zoom out" onClick={() => void moveViewport((instance) => instance.zoomOut())}>
          <Minus className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Fit graph" title="Fit graph" onClick={() => void moveViewport((instance) => instance.fitView({ padding: 0.2 }))}>
          <Maximize className="size-3.5" />
        </Button>
        {!readOnly && <>
          <span className="mx-1 h-4 w-px bg-border" />
          <Button type="button" variant="ghost" size="xs" className="gap-1.5" onClick={cleanUp}>
            <RotateCcw className="size-3" />
            Clean up
          </Button>
        </>}
      </div>
    </div>
  );
}
