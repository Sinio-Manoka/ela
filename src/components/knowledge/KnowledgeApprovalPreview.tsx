import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { MemoryGraph, MemoryNode } from "@/lib/backend/memory";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

type Endpoint = Omit<MemoryNode, "content">;
type Connection = { id: string; source: Endpoint; target: Endpoint; label: string };
type Snapshot = "before" | "after";

export type KnowledgeEditPreview = {
  before?: MemoryNode;
  after?: MemoryNode;
  connections: Record<Snapshot, Connection[]>;
};

function NoteMarkdown({ content }: { content: string }) {
  return (
    <ReactMarkdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ children }) => <span className="underline">{children}</span>,
        img: ({ alt }) => <span className="text-muted-foreground">{alt || "Image"}</span>,
      }}
    >
      {content || "*No note text.*"}
    </ReactMarkdown>
  );
}

function NotePages({ content }: { content: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState({ width: 0, pages: 1 });
  const currentPage = Math.min(page, size.pages - 1);

  useLayoutEffect(() => {
    const viewport = frame.current;
    const content = columns.current;
    if (!viewport || !content) return;

    function measure(viewport: HTMLDivElement, content: HTMLDivElement) {
      const { clientWidth: width, clientHeight: height } = viewport;
      if (!width || !height) return;
      // The browser flows the formatted note into viewport-sized pages.
      content.style.columnWidth = `${width}px`;
      content.style.height = `${height}px`;
      const pages = Math.max(1, Math.ceil(content.scrollWidth / width));
      setSize((previous) => previous.width === width && previous.pages === pages
        ? previous
        : { width, pages });
    }

    const resize = new ResizeObserver(() => measure(viewport, content));
    resize.observe(viewport);
    measure(viewport, content);
    void document.fonts.ready.then(() => {
      if (viewport.isConnected) measure(viewport, content);
    });
    return () => resize.disconnect();
  }, []);

  return (
    <>
      <div ref={frame} data-slot="knowledge-note-pages" className="min-w-0 overflow-clip">
        <div
          ref={columns}
          className="columns-1 gap-0 text-sm leading-6 [column-fill:auto] [overflow-wrap:anywhere] [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-2 [&_code]:font-mono [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-3 [&_pre]:whitespace-pre-wrap [&_table]:w-full [&_table]:table-fixed [&_td]:border [&_td]:border-border [&_td]:px-1 [&_th]:border [&_th]:border-border [&_th]:px-1 [&_ul]:list-disc [&_ul]:pl-5"
          style={{ transform: `translateX(-${currentPage * size.width}px)` }}
        >
          <NoteMarkdown content={content} />
        </div>
      </div>
      <footer className="flex items-center justify-between border-t border-border pt-2">
        <Button type="button" variant="ghost" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
          <ChevronLeft /> Previous
        </Button>
        <span aria-live="polite" className="text-xs tabular-nums text-muted-foreground">
          {currentPage + 1} of {size.pages}
        </span>
        <Button type="button" variant="ghost" size="sm" disabled={currentPage >= size.pages - 1} onClick={() => setPage(currentPage + 1)}>
          Next <ChevronRight />
        </Button>
      </footer>
    </>
  );
}

function NoteReader({ note, state }: { note: MemoryNode; state: Snapshot }) {
  return (
    <DialogContent className="grid h-[min(42rem,calc(100dvh-2rem))] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-clip sm:max-w-3xl">
      <header className="min-w-0 pr-8">
        <DialogTitle className="truncate" title={note.title}>{note.title}</DialogTitle>
        <DialogDescription className="capitalize">{state} · {note.kind}</DialogDescription>
      </header>
      <NotePages content={note.content} />
    </DialogContent>
  );
}

function graphSnapshot(preview: KnowledgeEditPreview, state: Snapshot): MemoryGraph {
  const otherState = state === "after" ? "before" : "after";
  const note = preview[state];
  const editedId = note?.id ?? preview[otherState]?.id;
  const connections = preview.connections[state];
  const nodes = new Map<string, MemoryNode>();
  for (const { source, target } of [...preview.connections[otherState], ...connections]) {
    for (const endpoint of [source, target]) {
      if (endpoint.id !== editedId) nodes.set(endpoint.id, { ...endpoint, content: "" });
    }
  }
  if (note) nodes.set(note.id, note);
  return {
    revision: 0,
    nodes: [...nodes.values()],
    edges: connections.map(({ id, source, target, label }) => ({ id, source: source.id, target: target.id, relation: label })),
  };
}

export function KnowledgeApprovalPreview({ preview }: { preview: KnowledgeEditPreview }) {
  const [state, setState] = useState<Snapshot>(preview.after ? "after" : "before");
  const graph = useMemo(() => graphSnapshot(preview, state), [preview, state]);
  const note = preview[state];
  const highlightedEdges = useMemo(() => {
    const otherEdges = new Set(preview.connections[state === "after" ? "before" : "after"].map(({ id }) => id));
    return new Set(graph.edges.filter(({ id }) => !otherEdges.has(id)).map(({ id }) => id));
  }, [graph, preview, state]);

  return (
    <section aria-label="Knowledge change preview" className="min-w-0 space-y-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-xs text-muted-foreground">
          {highlightedEdges.size > 0
            ? `${highlightedEdges.size} ${state === "after" ? "added" : "removed"} ${highlightedEdges.size === 1 ? "link" : "links"}`
            : "Connections"}
        </span>
        <div role="group" aria-label="Graph version" className="flex shrink-0 gap-0.5 rounded-lg bg-muted/50 p-0.5">
          {(["before", "after"] as const).map((snapshot) => (
            <Button
              key={snapshot}
              type="button"
              size="xs"
              variant={state === snapshot ? "secondary" : "ghost"}
              aria-pressed={state === snapshot}
              onClick={() => setState(snapshot)}
            >
              {snapshot === "before" ? "Before" : "After"}
            </Button>
          ))}
        </div>
      </div>
      {graph.nodes.length > 0 ? (
        <KnowledgeGraphCanvas
          key={state}
          graph={graph}
          layoutKey="approval"
          selectedNodeId={note?.id}
          highlightedEdgeIds={highlightedEdges}
          readOnly
          showFullTitles
          fitOnResize
          className="relative h-[clamp(7rem,34dvh,17rem)] w-full overflow-clip rounded-lg border border-border bg-background [&_[data-slot=knowledge-graph-toolbar]]:top-auto [&_[data-slot=knowledge-graph-toolbar]]:right-2 [&_[data-slot=knowledge-graph-toolbar]]:bottom-2 [&_[data-slot=knowledge-graph-toolbar]]:left-auto"
        />
      ) : (
        <div className="grid h-[clamp(7rem,34dvh,17rem)] place-items-center rounded-lg border border-border bg-background text-sm text-muted-foreground">
          {state === "before" ? "No note yet" : "Note removed"}
        </div>
      )}
      {note ? (
        <div className="min-w-0 border-t border-border pt-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-medium" title={note.title}>{note.title}</span>
            <Dialog>
              <DialogTrigger asChild>
                <Button type="button" variant="ghost" size="xs">
                  <Maximize2 /> Expand note
                </Button>
              </DialogTrigger>
              <NoteReader key={state} note={note} state={state} />
            </Dialog>
          </div>
          <div className="line-clamp-3 max-h-[4.5rem] text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap">
            <NoteMarkdown content={note.content} />
          </div>
        </div>
      ) : graph.nodes.length > 0 && (
        <p className="text-xs text-muted-foreground">{state === "before" ? "No note yet" : "Note removed"}</p>
      )}
    </section>
  );
}
