import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Background, Handle, MarkerType, Position, ReactFlow,
  type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import { ChevronLeft, ChevronRight, FileCode2 } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import { ResizeGrip, resizeGripPosition } from "@/components/layout/ResizeGrip";
import { Input } from "@/components/ui/input";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLayoutNumber, useLayoutPreference } from "@/hooks/use-layout-preference";
import { useGraphViewport } from "./use-graph-viewport";
import { backendMessage } from "@/lib/agent-catalog";
import {
  codeGraphOverview, codeGraphStatus, queryCodeGraph,
  type CodeGraphOverview, type CodeGraphResult, type CodeGraphStatus, type CodeRelationship,
} from "@/lib/backend/code-graph";
import { cn } from "@/lib/utils";

type FileNode = Node<{ path: string; focused: boolean }, "file">;
const pathName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const MAX_NEIGHBORS = 12;
const SYMBOL_PAGE_SIZE = 80;

function FilePathTooltip({ path, children }: { path: string; children: ReactElement }) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="wrap-anywhere">{path}</TooltipContent>
    </Tooltip>
  );
}

function CodeGraphResizeHandle({ label, horizontal = false }: { label: string; horizontal?: boolean }) {
  const [position, setPosition] = useState<number | null>(null);

  return (
    <ResizableHandle aria-label={label}
      className="group/resize z-20 after:w-2 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:w-full"
      onPointerMove={(event) => setPosition(resizeGripPosition(event, horizontal))}
      onPointerLeave={() => setPosition(null)}>
      <ResizeGrip position={position} horizontal={horizontal} />
    </ResizableHandle>
  );
}

function FileCard({ data }: NodeProps<FileNode>) {
  return (
    <FilePathTooltip path={data.path}>
      <div className={cn(
        "flex h-9 w-44 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-sm shadow-sm",
        data.focused && "border-primary/70 text-primary",
      )}>
        <Handle type="target" position={Position.Left} isConnectable={false} className="opacity-0" />
        <FileCode2 className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{pathName(data.path)}</span>
        <Handle type="source" position={Position.Right} isConnectable={false} className="opacity-0" />
      </div>
    </FilePathTooltip>
  );
}

const nodeTypes = { file: FileCard };

function getNeighborhood(path: string, imports: CodeRelationship[], references: CodeRelationship[]) {
  const connected = [...imports, ...references.filter((edge) => edge.kind === "reference")]
    .filter((edge) => edge.source === path || edge.target === path);
  const incoming: string[] = [];
  const outgoing: string[] = [];
  const seen = new Set([path]);
  for (const edge of connected) {
    const neighbor = edge.source === path ? edge.target : edge.source;
    if (seen.has(neighbor)) continue;
    if (seen.size > MAX_NEIGHBORS) break;
    seen.add(neighbor);
    (edge.source === path ? outgoing : incoming).push(neighbor);
  }
  const columns = [incoming, [path], outgoing];
  const nodes = columns.flatMap((paths, column) => paths.map((file, row): FileNode => ({
    id: file, type: "file", data: { path: file, focused: file === path },
    position: { x: column * 242, y: (row - (paths.length - 1) / 2) * 55 },
    width: 176, height: 36, ariaLabel: file,
  })));
  const edges = new Map<string, Edge>();
  for (const edge of connected) {
    if (!seen.has(edge.source) || !seen.has(edge.target)) continue;
    const id = JSON.stringify([edge.source, edge.target]);
    if (edges.has(id)) continue;
    const color = edge.kind === "import" ? "var(--primary)" : "var(--muted-foreground)";
    edges.set(id, {
      id, source: edge.source, target: edge.target, type: "smoothstep",
      markerEnd: { type: MarkerType.ArrowClosed, color },
      style: { stroke: color, strokeDasharray: edge.kind === "reference" ? "4 3" : undefined },
    });
  }
  return { nodes, edges: [...edges.values()] };
}

function PageControls({ offset, shown, total, next, pageSize, onOffset, label }: {
  offset: number; shown: number; total: number; next: number | null;
  pageSize: number;
  onOffset: (offset: number) => void; label: string;
}) {
  if (total <= shown && offset === 0) return null;
  return (
    <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs tabular-nums text-muted-foreground" aria-label={label}>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Previous ${label}`}
        disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - pageSize))}>
        <ChevronLeft className="size-3.5" />
      </Button>
      <span>{shown ? `${offset + 1}–${offset + shown} of ${total.toLocaleString()}` : `0 of ${total.toLocaleString()}`}</span>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Next ${label}`}
        disabled={next == null} onClick={() => { if (next != null) onOffset(next); }}>
        <ChevronRight className="size-3.5" />
      </Button>
    </div>
  );
}

export function CodeGraphView({ workspaceId }: { workspaceId: string }) {
  const key = `code-graph.${workspaceId}`;
  const [savedQuery, setQuery] = useLayoutPreference(`${key}.query`);
  const query = savedQuery ?? "";
  const [offset, setOffset] = useLayoutNumber(`${key}.offset`, 0);
  const [selected, setSelected] = useLayoutPreference(`${key}.file`);
  const fileKey = selected ? `${key}.file.${selected}` : null;
  const [relationshipOffset, setRelationshipOffset] = useLayoutNumber(fileKey && `${fileKey}.relationships`, 0);
  const [detailTab, setDetailTab] = useLayoutPreference(`${key}.detail-tab`);
  const [visibleSymbols, setVisibleSymbols] = useLayoutNumber(fileKey && `${fileKey}.symbols`, SYMBOL_PAGE_SIZE);
  const { viewport, saveViewport } = useGraphViewport(fileKey && `${fileKey}.viewport`);
  const [overview, setOverview] = useState<{ key: string; graph: CodeGraphOverview } | null>(null);
  const [details, setDetails] = useState<{ key: string; graph: CodeGraphResult } | null>(null);
  const [status, setStatus] = useState<CodeGraphStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const fileListLayout = useDefaultLayout({
    id: "ela-code-graph-file-list",
    onlySaveAfterUserInteractions: true,
  });
  const detailsLayoutId = wide ? "ela-code-graph-details-wide" : "ela-code-graph-details-stacked";
  const detailsLayout = useDefaultLayout({
    id: detailsLayoutId,
    onlySaveAfterUserInteractions: true,
  });
  const pageKey = JSON.stringify([query, offset]);
  const detailKey = JSON.stringify([selected, relationshipOffset]);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const update = () => setWide(section.clientWidth >= 760);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let revision: number | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await codeGraphStatus(workspaceId);
        if (!active) return;
        setStatus(next);
        if (revision !== next.revision) {
          const graph = await codeGraphOverview(workspaceId, query, offset);
          if (!active) return;
          if (offset > 0 && graph.paths.length === 0 && !next.building) {
            setOffset(0);
            return;
          }
          revision = next.revision;
          setOverview({ key: pageKey, graph });
        }
        setError(null);
      } catch (cause) {
        if (active) setError(backendMessage(cause, "Could not load the code graph."));
      } finally {
        if (active) timer = setTimeout(refresh, 1200);
      }
    }
    timer = setTimeout(refresh, 160);
    return () => { active = false; clearTimeout(timer); };
  }, [workspaceId, query, offset, pageKey, setOffset]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setDetailError(null);
    queryCodeGraph(workspaceId, selected, relationshipOffset).then((graph) => {
      if (!active) return;
      if (relationshipOffset && !graph.relationships?.edges.length) {
        setRelationshipOffset(0);
        return;
      }
      setDetails({ key: detailKey, graph });
    }).catch((cause) => {
      if (active) setDetailError(backendMessage(cause, "Could not load file details."));
    });
    return () => { active = false; };
  }, [workspaceId, selected, relationshipOffset, detailKey, status?.revision, setRelationshipOffset]);

  const page = overview?.key === pageKey ? overview.graph : null;
  const detail = details?.key === detailKey ? details.graph : null;
  const file = detail?.files.find((item) => item.path === selected);
  const relationships = detail?.relationships;
  const hasSymbols = Boolean(file?.symbols.length);
  const hasImports = Boolean(relationships?.total);
  const showImports = hasImports && (detailTab === "imports" || !hasSymbols);
  const neighborhood = useMemo(() => selected && detail
    ? getNeighborhood(selected, detail.relationships?.edges ?? [], detail.edges) : null, [selected, detail]);

  function selectFile(path: string) {
    setSelected(path);
  }

  return (
    <section ref={sectionRef} aria-label="Code graph" className="flex h-full min-h-0 flex-1">
      <ResizablePanelGroup orientation="horizontal" className="min-h-0"
        defaultLayout={fileListLayout.defaultLayout} onLayoutChanged={fileListLayout.onLayoutChanged}>
        <ResizablePanel id="code-graph-files" defaultSize="25%" minSize={136} maxSize="48%" groupResizeBehavior="preserve-pixel-size">
          <aside aria-label="Files" className="flex h-full min-h-0 flex-col">
            <div className="space-y-1.5 border-b border-border/70 p-2">
              <Input type="search" aria-label="Query code graph" placeholder="Query a path or symbol…"
                maxLength={200} value={query} onChange={(event) => {
                  setQuery(event.target.value);
                  setOffset(0);
                }} />
              {(!status || status.building || status.partial) && (
                <p className="px-1 text-xs tabular-nums text-muted-foreground" role="status">
                  {!status || status.building
                    ? `Building${status?.progress == null ? "…" : ` · ${status.progress}%`}`
                    : "Index incomplete"}
                </p>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {error ? <p role="alert" className="p-2 text-sm text-destructive">{error}</p>
                : page?.paths.map((path) => (
                  <FilePathTooltip key={path} path={path}>
                    <button type="button" aria-pressed={selected === path}
                      onClick={() => selectFile(path)}
                      className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60",
                        selected === path && "bg-accent text-accent-foreground")}>
                      <FileCode2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="truncate">{pathName(path)}</span>
                    </button>
                  </FilePathTooltip>
                ))}
              {!error && page && !page.paths.length && !status?.building &&
                <p className="p-2 text-sm text-muted-foreground">No matching files.</p>}
            </div>
            {page && <PageControls offset={offset} shown={page.paths.length} total={page.total} next={page.nextOffset}
              pageSize={40} onOffset={setOffset} label="files" />}
          </aside>
        </ResizablePanel>
        <CodeGraphResizeHandle label="Resize file list" />
        <ResizablePanel id="code-graph-content">
          {selected ? <ResizablePanelGroup key={detailsLayoutId} orientation={wide ? "horizontal" : "vertical"}
            defaultLayout={detailsLayout.defaultLayout} onLayoutChanged={detailsLayout.onLayoutChanged}>
            <ResizablePanel id="code-graph-canvas" defaultSize={wide ? "58%" : "40%"} minSize="28%">
              <div className="relative h-full min-h-0 min-w-0" aria-label="Related files">
                {neighborhood && <ReactFlow<FileNode, Edge>
                  key={detailKey} nodes={neighborhood.nodes} edges={neighborhood.edges}
                  nodeTypes={nodeTypes} nodesConnectable={false} nodesDraggable={false} edgesFocusable={false}
                  deleteKeyCode={null} defaultViewport={viewport} fitView={!viewport} fitViewOptions={{ padding: 0.18, maxZoom: 1.15 }}
                  onMoveEnd={(event, next) => { if (event) saveViewport(next); }}
                  onNodeClick={(_, node) => selectFile(node.id)} proOptions={{ hideAttribution: true }}>
                  <Background />
                </ReactFlow>}
              </div>
            </ResizablePanel>
            <CodeGraphResizeHandle label="Resize file details" horizontal={!wide} />
            <ResizablePanel id="code-graph-details" defaultSize={wide ? "42%" : "60%"} minSize={wide ? 200 : "24%"} groupResizeBehavior="preserve-pixel-size">
              <aside aria-label="File details" className="h-full min-h-0 min-w-0 overflow-y-auto bg-card/30">
                <header className="sticky top-0 z-10 border-b border-border/70 bg-background px-4 py-3">
                  <h2 className="wrap-anywhere text-base font-semibold">{pathName(selected)}</h2>
                  {selected.includes("/") && <p className="mt-1 wrap-anywhere text-xs text-muted-foreground">{selected}</p>}
                  {(hasSymbols || hasImports) && <div className="mt-2 flex gap-1" role="group" aria-label="File details view">
                    <Button type="button" size="xs" variant={showImports ? "ghost" : "secondary"}
                      aria-pressed={!showImports} disabled={!hasSymbols}
                      onClick={() => setDetailTab("symbols")}>Symbols</Button>
                    <Button type="button" size="xs" variant={showImports ? "secondary" : "ghost"}
                      aria-pressed={showImports} disabled={!hasImports}
                      onClick={() => setDetailTab("imports")}>Imports</Button>
                  </div>}
                </header>
                <div className="space-y-4 p-4 text-sm">
                  {detailError && <p role="alert" className="text-destructive">{detailError}</p>}
                  {detail && !file && <p className="text-muted-foreground">This file is no longer indexed.</p>}
                  {showImports && relationships && <section aria-label="Imports and dependents">
                    {relationships.edges.map((edge) => {
                      const outgoing = edge.source === selected;
                      const path = outgoing ? edge.target : edge.source;
                      return <FilePathTooltip key={JSON.stringify(edge)} path={path}>
                        <button type="button"
                          className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-accent"
                          onClick={() => selectFile(path)}>
                          <span className="w-20 shrink-0 text-xs text-muted-foreground">{outgoing ? "Imports" : "Imported by"}</span>
                          <span className="wrap-anywhere">{pathName(path)}</span>
                        </button>
                      </FilePathTooltip>;
                    })}
                    <PageControls offset={relationshipOffset} shown={relationships.edges.length}
                      total={relationships.total} next={relationships.nextOffset} onOffset={setRelationshipOffset}
                      pageSize={24} label="relationships" />
                  </section>}
                  {!showImports && file && hasSymbols && <section aria-label="Symbols">
                    <ul className="divide-y divide-border/60">
                      {file.symbols.slice(0, visibleSymbols).map((symbol, index) => <li key={index} className="flex items-baseline gap-2 py-1.5">
                        <span className="min-w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{symbol.line}</span>
                        <span className="min-w-0 flex-1 wrap-anywhere">{symbol.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{symbol.definition ? symbol.kind : "reference"}</span>
                      </li>)}
                    </ul>
                    {file.symbols.length > visibleSymbols && <Button type="button" size="xs" variant="ghost"
                      className="mt-2" onClick={() => setVisibleSymbols(visibleSymbols + SYMBOL_PAGE_SIZE)}>
                      Show more symbols
                    </Button>}
                  </section>}
                  {file && !relationships?.total && !file.symbols.length &&
                    <p className="text-muted-foreground">No symbols or imports indexed for this file.</p>}
                </div>
              </aside>
            </ResizablePanel>
          </ResizablePanelGroup> : <div className="grid h-full place-items-center px-4 text-sm text-muted-foreground">
            Select a file to see its symbols and connections.
          </div>}
        </ResizablePanel>
      </ResizablePanelGroup>
    </section>
  );
}
