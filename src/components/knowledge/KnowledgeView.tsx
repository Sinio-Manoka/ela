import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Brain, LoaderCircle, Pencil, Search, Trash2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PersistentTextarea } from "@/components/ui/persistent-textarea";
import {
  applyMemoryGraphEdits,
  getMemoryGraph,
  type MemoryEdit,
  type MemoryGraph,
  type MemoryNode,
  type MemoryNodeKind,
  type MemoryScope,
} from "@/lib/backend/memory";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";
import { useLayoutPreference } from "@/hooks/use-layout-preference";

const NODE_KINDS: readonly MemoryNodeKind[] = [
  "fact", "decision", "preference", "convention", "note",
];

function messageOf(cause: unknown) {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "object" && cause && "message" in cause && typeof cause.message === "string") {
    return cause.message;
  }
  return "Knowledge could not be updated.";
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
  const scopeKey = scope.type === "global" ? "global" : scope.workspaceId;
  const [savedFilter, setFilter] = useLayoutPreference(`notes.${scopeKey}.filter`);
  const filter = savedFilter ?? "";
  const [selectedNodeId, setSelectedNodeId] = useLayoutPreference(`notes.${scopeKey}.node`);
  const [openNodeId, setOpenNodeId] = useState<string | null>(null);
  const [draft, setDraft] = useState<MemoryNode | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const loadVersion = useRef(0);
  const title = scope.type === "global" ? "Personal knowledge" : `${workspaceName ?? "Project"} knowledge`;

  const refresh = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    try {
      const next = await getMemoryGraph(scope);
      if (version === loadVersion.current) setGraph(next);
    } catch (cause) {
      if (version === loadVersion.current) {
        setError(messageOf(cause));
        setGraph(null);
      }
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    setOpenNodeId(null);
    setDraft(null);
    setConfirmDelete(false);
    void refresh();
    return () => { loadVersion.current++; };
  }, [refresh, refreshKey]);

  useEffect(() => {
    const changed = () => void refresh();
    window.addEventListener("ela:memory-graph-changed", changed);
    return () => window.removeEventListener("ela:memory-graph-changed", changed);
  }, [refresh]);

  const text = filter.trim().toLocaleLowerCase();
  const visibleGraph = useMemo(() => {
    if (!graph || !text) return graph;
    const nodes = graph.nodes.filter((node) => node.title.toLocaleLowerCase().includes(text));
    const ids = new Set(nodes.map((node) => node.id));
    return { ...graph, nodes, edges: graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) };
  }, [graph, text]);
  const openNode = graph?.nodes.find((node) => node.id === openNodeId) ?? null;

  async function apply(edits: MemoryEdit[]): Promise<boolean> {
    if (!graph || saving) return false;
    const version = loadVersion.current;
    setSaving(true);
    setError(null);
    try {
      const next = await applyMemoryGraphEdits(scope, edits, graph.revision);
      if (version !== loadVersion.current) return false;
      setGraph(next);
      return true;
    } catch (cause) {
      if (version === loadVersion.current) {
        setError(messageOf(cause));
        if (typeof cause === "object" && cause && "code" in cause && cause.code === "conflict") {
          try {
            const latest = await getMemoryGraph(scope);
            if (version === loadVersion.current) {
              setGraph(latest);
              setError("Knowledge changed elsewhere. Review your edit before saving again.");
            }
          } catch (reloadError) {
            if (version === loadVersion.current) setError(`${messageOf(cause)} ${messageOf(reloadError)}`);
          }
        }
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveNode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !graph?.nodes.some((node) => node.id === draft.id)) return;
    if (await apply([{ type: "upsertNode", node: { ...draft, title: draft.title.trim() } }])) {
      setDraft(null);
    }
  }

  async function deleteNode() {
    if (!openNode) return;
    if (await apply([{ type: "removeNode", id: openNode.id }])) {
      setConfirmDelete(false);
      setOpenNodeId(null);
      setSelectedNodeId(null);
      setDraft(null);
    }
  }

  function showNode(id: string) {
    setSelectedNodeId(id);
    setOpenNodeId(id);
    setDraft(null);
    setError(null);
  }

  return (
    <section aria-label={title} className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <div className="absolute top-3 right-3 z-10 flex max-w-[calc(100%-24px)] flex-col items-end gap-2">
        <div className="flex items-center gap-2">
          <label className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Find knowledge"
              aria-label="Find knowledge by name"
              className="h-8 w-40 border-border/70 bg-card pl-8 text-xs shadow-sm sm:w-52"
            />
          </label>
        </div>
      </div>

      {error && !openNode && (
        <p role="alert" className="absolute bottom-4 left-4 z-20 max-w-[60%] rounded-md border border-destructive/30 bg-card px-3 py-2 text-xs text-destructive shadow-sm">
          {error}
        </p>
      )}
      {loading ? (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Loading knowledge…
        </div>
      ) : !graph ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <h2 className="text-sm font-medium">Knowledge could not be loaded</h2>
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>Try again</Button>
        </div>
      ) : !graph.nodes.length ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Brain className="mb-4 size-7 text-primary" aria-hidden="true" />
          <h2 className="text-lg font-medium">Nothing connected yet</h2>
          <p className="mt-2 max-w-sm text-xs text-muted-foreground">Ask Ela to collect useful project knowledge.</p>
          <Button type="button" variant="outline" className="mt-5 gap-2" onClick={() => onTalkToAI(scope)}>
            Talk to Ela <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      ) : visibleGraph && !visibleGraph.nodes.length ? (
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <h2 className="text-sm font-medium">No matching node names</h2>
          <p className="text-xs text-muted-foreground">Try a different node name.</p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setFilter("")}>Clear search</Button>
        </div>
      ) : visibleGraph && (
        <KnowledgeGraphCanvas
          key={scopeKey}
          graph={visibleGraph}
          layoutKey={scopeKey}
          selectedNodeId={selectedNodeId}
          onSelectNode={setSelectedNodeId}
          onOpenNode={showNode}
        />
      )}

      <Dialog
        open={Boolean(openNode)}
        onOpenChange={(open) => {
          if (!open && !saving) { setOpenNodeId(null); setDraft(null); setError(null); }
        }}
      >
        <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{openNode?.title}</DialogTitle>
            <DialogDescription>{openNode?.kind} · {draft ? "Editing Markdown" : "Knowledge note"}</DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="shrink-0 text-xs text-destructive">{error}</p>}
          {draft ? (
            <form onSubmit={(event) => void saveNode(event)} className="flex min-h-0 flex-col gap-4">
              <div className="min-h-0 space-y-3 overflow-y-auto">
                <label className="block space-y-1.5 text-xs">
                  <span>Type</span>
                  <select
                    value={draft.kind}
                    disabled={saving}
                    onChange={(event) => {
                      const kind = NODE_KINDS.find((kind) => kind === event.target.value);
                      if (kind) setDraft({ ...draft, kind });
                    }}
                    className="h-8 w-full rounded-md border border-border bg-background px-2"
                  >
                    {NODE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                  </select>
                </label>
                <label className="block space-y-1.5 text-xs">
                  <span>Title</span>
                  <Input required maxLength={160} value={draft.title} disabled={saving} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
                </label>
                <label className="block space-y-1.5 text-xs">
                  <span>Markdown</span>
                  <PersistentTextarea preference="notes.editor-height" value={draft.content} disabled={saving} onChange={(event) => setDraft({ ...draft, content: event.target.value })} className="min-h-56 resize-y font-mono text-xs" />
                </label>
              </div>
              <DialogFooter className="shrink-0">
                <Button type="button" variant="outline" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
                <Button type="submit" disabled={saving || !draft.title.trim()}>{saving ? "Saving…" : "Save changes"}</Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              <article aria-label="Knowledge Markdown" className="min-h-24 min-w-0 overflow-y-auto break-words text-sm leading-relaxed [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:my-3 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:my-2 [&_h3]:font-semibold [&_p]:my-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-background [&_pre]:p-3 [&_code]:font-mono [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_table]:block [&_table]:overflow-x-auto [&_td]:border [&_td]:border-border [&_td]:p-2 [&_th]:border [&_th]:border-border [&_th]:p-2">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    img: ({ alt }) => <span className="text-muted-foreground">{alt || "Image"}</span>,
                    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline underline-offset-4"
                        onClick={(event) => {
                          if (isTauri()) {
                            event.preventDefault();
                            void openUrl(href).catch((cause) => setError(messageOf(cause)));
                          }
                        }}
                      >{children}</a>
                    ) : <span>{children}</span>,
                  }}
                >
                  {openNode?.content || "*No additional details.*"}
                </ReactMarkdown>
              </article>
              <DialogFooter className="shrink-0">
                <Button type="button" variant="ghost" className="gap-1.5 text-destructive" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="size-3.5" aria-hidden="true" /> Delete
                </Button>
                <Button type="button" variant="outline" className="gap-1.5" onClick={() => { if (openNode) setDraft({ ...openNode }); }}>
                  <Pencil className="size-3.5" aria-hidden="true" /> Edit
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDelete} onOpenChange={(open) => { if (!saving) setConfirmDelete(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {openNode?.title}?</AlertDialogTitle>
            <AlertDialogDescription>This removes the note and its relationships from this graph.</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Keep note</AlertDialogCancel>
            <Button variant="destructive" disabled={saving} onClick={() => void deleteNode()}>{saving ? "Deleting…" : "Delete note"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
