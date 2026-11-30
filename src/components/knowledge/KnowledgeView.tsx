import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Brain,
  CircleHelp,
  Link2,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  applyMemoryGraphEdits,
  getMemoryGraph,
  searchMemoryGraph,
  type MemoryEdit,
  type MemoryGraph,
  type MemoryNode,
  type MemoryNodeKind,
  type MemoryScope,
} from "@/lib/backend/memory";
import { cn } from "@/lib/utils";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

const NODE_KINDS: readonly MemoryNodeKind[] = [
  "fact",
  "decision",
  "preference",
  "convention",
  "note",
];

const NODE_COLOR_CLASSES: Record<MemoryNodeKind, string> = {
  fact: "bg-primary",
  decision: "bg-chart-3",
  preference: "bg-chart-2",
  convention: "bg-chart-5",
  note: "bg-muted-foreground",
};

interface NodeDraft {
  id: string | null;
  kind: MemoryNodeKind;
  title: string;
  content: string;
}

interface EdgeDraft {
  source: string;
  target: string;
  relation: string;
}

function scopeLabel(scope: MemoryScope, workspaceName: string | null) {
  return scope.type === "global" ? "Global knowledge" : `${workspaceName ?? "Project"} knowledge`;
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : "The graph was not changed.";
}

function isMemoryNodeKind(value: string): value is MemoryNodeKind {
  return NODE_KINDS.some((kind) => kind === value);
}

export function KnowledgeView({
  scope,
  workspaceName,
  onTalkToAI,
  refreshKey,
}: {
  scope: MemoryScope;
  workspaceName: string | null;
  onTalkToAI: (scope: MemoryScope) => void;
  refreshKey: number;
}) {
  const [graph, setGraph] = useState<MemoryGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MemoryGraph | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeDialogOpen, setNodeDialogOpen] = useState(false);
  const [nodeDraft, setNodeDraft] = useState<NodeDraft | null>(null);
  const [edgeDialogOpen, setEdgeDialogOpen] = useState(false);
  const [edgeDraft, setEdgeDraft] = useState<EdgeDraft>({
    source: "",
    target: "",
    relation: "relates to",
  });
  const [deleteNodeId, setDeleteNodeId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getMemoryGraph(scope);
      setGraph(next);
      setSearchResults(null);
      setSelectedNodeId((current) =>
        next.nodes.some((node) => node.id === current)
          ? current
          : next.nodes[0]?.id ?? null,
      );
    } catch (cause) {
      setError(messageOf(cause));
      setGraph(null);
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  useEffect(() => {
    const text = query.trim();
    if (!text || !graph) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      void searchMemoryGraph(scope, text)
        .then((result) => {
          if (active) setSearchResults(result);
        })
        .catch((cause) => {
          if (active) setError(messageOf(cause));
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [graph, query, scope]);

  const visibleGraph = searchResults ?? graph;
  useEffect(() => {
    if (!visibleGraph) return;
    if (visibleGraph.nodes.some((node) => node.id === selectedNodeId)) return;
    setSelectedNodeId(visibleGraph.nodes[0]?.id ?? null);
  }, [selectedNodeId, visibleGraph]);

  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const connectedEdges = useMemo(
    () =>
      selectedNode
        ? (graph?.edges.filter(
            (edge) =>
              edge.source === selectedNode.id || edge.target === selectedNode.id,
          ) ?? [])
        : [],
    [graph, selectedNode],
  );

  async function apply(
    edits: MemoryEdit[],
    nextSelectedId?: string | null,
  ): Promise<boolean> {
    if (!graph || saving) return false;
    setSaving(true);
    setError(null);
    try {
      const next = await applyMemoryGraphEdits(scope, edits, graph.revision);
      setGraph(next);
      setSearchResults(null);
      setQuery("");
      setSelectedNodeId(
        nextSelectedId === undefined
          ? selectedNodeId
          : nextSelectedId,
      );
      return true;
    } catch (cause) {
      const errorMessage = messageOf(cause);
      setError(errorMessage);
      if (errorMessage.includes("changed since it was loaded")) {
        await refresh();
        setError(errorMessage);
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  function openNewNode() {
    setNodeDraft({ id: null, kind: "fact", title: "", content: "" });
    setNodeDialogOpen(true);
  }

  function openEditNode(node: MemoryNode) {
    setNodeDraft({
      id: node.id,
      kind: node.kind,
      title: node.title,
      content: node.content,
    });
    setNodeDialogOpen(true);
  }

  async function saveNode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!nodeDraft) return;
    const node: MemoryNode = {
      id: nodeDraft.id ?? crypto.randomUUID(),
      kind: nodeDraft.kind,
      title: nodeDraft.title.trim(),
      content: nodeDraft.content.trim(),
    };
    if (await apply([{ type: "upsertNode", node }], node.id)) {
      setNodeDialogOpen(false);
    }
  }

  function openNewEdge() {
    if (!graph || graph.nodes.length < 2) return;
    const source = selectedNodeId ?? graph.nodes[0].id;
    const target = graph.nodes.find((node) => node.id !== source)?.id ?? "";
    setEdgeDraft({ source, target, relation: "relates to" });
    setEdgeDialogOpen(true);
  }

  async function saveEdge(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const edge = {
      id: crypto.randomUUID(),
      source: edgeDraft.source,
      target: edgeDraft.target,
      relation: edgeDraft.relation.trim(),
    };
    if (await apply([{ type: "upsertEdge", edge }], selectedNodeId)) {
      setEdgeDialogOpen(false);
    }
  }

  async function removeNode() {
    if (!deleteNodeId) return;
    if (await apply([{ type: "removeNode", id: deleteNodeId }], null)) {
      setDeleteNodeId(null);
    }
  }

  async function removeEdge(id: string) {
    await apply([{ type: "removeEdge", id }], selectedNodeId);
  }

  const title = scopeLabel(scope, workspaceName);

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
            <Brain className="size-[18px]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight">
              {title}
            </h1>
            <p className="text-[11px] text-muted-foreground">
              {graph
                ? `${graph.nodes.length} nodes · ${graph.edges.length} relationships`
                : "A connected map of what Ela knows"}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <label className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find knowledge"
              aria-label="Search knowledge graph"
              className="h-8 w-40 border-border/70 bg-background/70 pl-8 text-xs sm:w-52"
            />
            {searching && (
              <LoaderCircle
                className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground"
                aria-label="Searching"
              />
            )}
          </label>
          <Button
            type="button"
            size="sm"
            disabled={loading || saving}
            onClick={openNewNode}
            className="h-8 gap-1.5"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add knowledge
          </Button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Loading knowledge…
        </div>
      ) : !graph ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <h2 className="text-sm font-medium">Knowledge could not be loaded</h2>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">
            Check the error above, then try loading this graph again.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void refresh()}
          >
            Try again
          </Button>
        </div>
      ) : graph && graph.nodes.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="relative mb-5 grid size-20 place-items-center rounded-full border border-border/80 bg-card">
            <span className="absolute size-12 rounded-full border border-primary/20" />
            <Brain className="size-7 text-primary" aria-hidden="true" />
          </div>
          <p className="mb-1 text-[10px] font-medium tracking-[0.16em] text-primary uppercase">
            A map, built from what matters
          </p>
          <h2 className="text-lg font-medium tracking-tight">
            Nothing connected yet
          </h2>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">
            Ask Ela to collect useful knowledge. She’ll suggest facts and
            relationships for you to review before they’re saved.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-5 gap-2"
            onClick={() => onTalkToAI(scope)}
          >
            Talk to Ela
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      ) : visibleGraph && visibleGraph.nodes.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <Search className="mb-3 size-6 text-muted-foreground" aria-hidden="true" />
          <h2 className="text-sm font-medium">No matching knowledge</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Try a different phrase or clear your search.
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-2 gap-1"
            onClick={() => setQuery("")}
          >
            <X className="size-3.5" aria-hidden="true" />
            Clear search
          </Button>
        </div>
      ) : graph && visibleGraph ? (
        <div className="flex min-h-0 flex-1 gap-3 p-4">
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <KnowledgeGraphCanvas
              graph={visibleGraph}
              selectedNodeId={selectedNodeId}
              onSelectNode={setSelectedNodeId}
            />
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[10px] text-muted-foreground">
              {NODE_KINDS.map((kind) => (
                <span key={kind} className="inline-flex items-center gap-1.5 capitalize">
                  <span className={cn("size-1.5 rounded-full", NODE_COLOR_CLASSES[kind])} />
                  {kind}
                </span>
              ))}
              <span className="ml-auto inline-flex items-center gap-1.5">
                <Link2 className="size-3" aria-hidden="true" />
                <span>Relationships follow the arrow</span>
              </span>
            </div>
          </div>

          <aside
            aria-label="Selected knowledge"
            className="hidden w-64 shrink-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-card/60 lg:flex xl:w-72"
          >
            {selectedNode ? (
              <>
                <div className="border-b border-border/70 p-3">
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      <span className={cn("size-1.5 rounded-full", NODE_COLOR_CLASSES[selectedNode.kind])} />
                      {selectedNode.kind}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Edit knowledge"
                        title="Edit knowledge"
                        onClick={() => openEditNode(selectedNode)}
                      >
                        <span className="text-xs">Edit</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Delete knowledge"
                        title="Delete knowledge"
                        onClick={() => setDeleteNodeId(selectedNode.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  <h2 className="text-sm font-semibold leading-snug">
                    {selectedNode.title}
                  </h2>
                  {selectedNode.content ? (
                    <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                      {selectedNode.content}
                    </p>
                  ) : (
                    <p className="mt-2 text-xs italic text-muted-foreground">
                      No additional detail.
                    </p>
                  )}
                </div>

                <div className="flex min-h-0 flex-1 flex-col p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      Connected knowledge
                    </h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Add relationship"
                      title="Add relationship"
                      disabled={graph.nodes.length < 2 || saving}
                      onClick={openNewEdge}
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  {connectedEdges.length ? (
                    <div className="flex min-h-0 flex-col gap-1 overflow-y-auto">
                      {connectedEdges.map((edge) => {
                        const otherId =
                          edge.source === selectedNode.id
                            ? edge.target
                            : edge.source;
                        const other = graph.nodes.find((node) => node.id === otherId);
                        return (
                          <div
                            key={edge.id}
                            className="group/edge flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium">
                                {other?.title ?? "Missing node"}
                              </span>
                              <span className="block truncate text-[10px] text-muted-foreground">
                                {edge.source === selectedNode.id
                                  ? `→ ${edge.relation}`
                                  : `← ${edge.relation}`}
                              </span>
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`Remove ${edge.relation} relationship`}
                              title="Remove relationship"
                              onClick={() => void removeEdge(edge.id)}
                              className="shrink-0 text-muted-foreground opacity-0 group-hover/edge:opacity-100 focus-visible:opacity-100 hover:text-destructive"
                            >
                              <X className="size-3" aria-hidden="true" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                      <CircleHelp className="size-5 text-muted-foreground/70" aria-hidden="true" />
                      <p className="max-w-40 text-[11px] leading-relaxed text-muted-foreground">
                        No connections yet. Link this idea to another node.
                      </p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={graph.nodes.length < 2 || saving}
                        onClick={openNewEdge}
                      >
                        Connect node
                      </Button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center p-5 text-center text-xs text-muted-foreground">
                Select a node to inspect it.
              </div>
            )}
          </aside>
        </div>
      ) : null}

      <Dialog
        open={nodeDialogOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setNodeDialogOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {nodeDraft?.id ? "Edit knowledge" : "Add knowledge"}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={(event) => void saveNode(event)} className="space-y-3">
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Type</span>
              <select
                value={nodeDraft?.kind ?? "fact"}
                onChange={(event) =>
                  setNodeDraft((draft) =>
                    draft && isMemoryNodeKind(event.target.value)
                      ? { ...draft, kind: event.target.value }
                      : draft,
                  )
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {NODE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind[0].toUpperCase() + kind.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Title</span>
              <Input
                autoFocus
                required
                maxLength={160}
                value={nodeDraft?.title ?? ""}
                onChange={(event) =>
                  setNodeDraft((draft) =>
                    draft ? { ...draft, title: event.target.value } : draft,
                  )
                }
                placeholder="A clear name for this knowledge"
                className="h-8 text-xs"
              />
            </label>
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Details</span>
              <Textarea
                value={nodeDraft?.content ?? ""}
                onChange={(event) =>
                  setNodeDraft((draft) =>
                    draft ? { ...draft, content: event.target.value } : draft,
                  )
                }
                placeholder="What should Ela remember?"
                className="min-h-28 resize-y text-xs"
              />
            </label>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setNodeDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !nodeDraft?.title.trim()}>
                {saving ? "Saving…" : "Save knowledge"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={edgeDialogOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setEdgeDialogOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect knowledge</DialogTitle>
          </DialogHeader>
          <form onSubmit={(event) => void saveEdge(event)} className="space-y-3">
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">From</span>
              <select
                value={edgeDraft.source}
                onChange={(event) => {
                  const source = event.target.value;
                  setEdgeDraft((draft) => ({
                    ...draft,
                    source,
                    target:
                      draft.target === source
                        ? graph?.nodes.find((node) => node.id !== source)?.id ?? ""
                        : draft.target,
                  }));
                }}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {graph?.nodes.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Relationship</span>
              <Input
                required
                maxLength={80}
                value={edgeDraft.relation}
                onChange={(event) =>
                  setEdgeDraft((draft) => ({
                    ...draft,
                    relation: event.target.value,
                  }))
                }
                placeholder="relates to, depends on, explains…"
                className="h-8 text-xs"
              />
            </label>
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">To</span>
              <select
                value={edgeDraft.target}
                onChange={(event) =>
                  setEdgeDraft((draft) => ({ ...draft, target: event.target.value }))
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {graph?.nodes
                  .filter((node) => node.id !== edgeDraft.source)
                  .map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.title}
                    </option>
                  ))}
              </select>
            </label>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setEdgeDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  saving ||
                  !edgeDraft.source ||
                  !edgeDraft.target ||
                  !edgeDraft.relation.trim()
                }
              >
                {saving ? "Saving…" : "Create relationship"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteNodeId !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setDeleteNodeId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this knowledge?</AlertDialogTitle>
            <AlertDialogDescription>
              Its relationships will also be removed from this graph.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Keep it</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={saving}
              onClick={() => void removeNode()}
            >
              {saving ? "Deleting…" : "Delete knowledge"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
