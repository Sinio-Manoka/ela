import { useMemo, useState } from "react";
import { Check, LoaderCircle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  applyMemoryGraphEdits,
  getMemoryGraph,
  type MemoryEdit,
  type MemoryGraph,
  type MemoryNode,
  type MemoryScope,
} from "@/lib/backend/memory";
import type { MemoryProposal } from "@/lib/memory-proposal";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

type Decision = "saved" | "dismissed";

function readDecision(turnId: string): Decision | null {
  try {
    const saved = localStorage.getItem(`ela:memory-proposal:v1:${turnId}`);
    return saved === "saved" || saved === "dismissed" ? saved : null;
  } catch {
    return null;
  }
}

function toScope(
  proposal: MemoryProposal,
  workspaceId: string | null,
): MemoryScope | null {
  if (proposal.scope === "global") return { type: "global" };
  return workspaceId ? { type: "workspace", workspaceId } : null;
}

function resolveNode(
  reference: string,
  newNodeIds: Map<string, string>,
  graphNodes: MemoryNode[],
) {
  const createdId = newNodeIds.get(reference);
  if (createdId) return createdId;
  return graphNodes.find((node) => node.id === reference)?.id ?? null;
}

/** Stands in, at the graph's size, while Ela is still writing the proposal. */
export function ProposalGenerating() {
  return (
    <div
      role="status"
      aria-label="Generating knowledge proposal"
      className="relative h-80 w-full overflow-hidden rounded-lg border border-border/70 bg-background"
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 opacity-40 [background-image:radial-gradient(var(--muted-foreground)_1px,transparent_1px)] [background-size:24px_24px]"
      />
      <div aria-hidden="true" className="absolute inset-0 blur-2xl">
        <span className="proposal-blob absolute top-[18%] left-[12%] size-24 rounded-full bg-primary/40" />
        <span className="proposal-blob absolute top-[48%] left-[42%] size-28 rounded-full bg-primary/30 [animation-delay:400ms]" />
        <span className="proposal-blob absolute top-[22%] left-[68%] size-20 rounded-full bg-primary/35 [animation-delay:800ms]" />
        <span className="proposal-blob absolute top-[62%] left-[20%] size-16 rounded-full bg-primary/25 [animation-delay:1200ms]" />
      </div>
      <div aria-hidden="true" className="proposal-shimmer absolute inset-0" />
      <p className="absolute inset-0 grid place-items-center text-xs font-medium text-muted-foreground">
        Generating knowledge proposal…
      </p>
    </div>
  );
}

export function MemoryProposalReview({
  proposal,
  turnId,
  superseded = false,
  workspaceId,
  allowGlobal,
  allowWorkspace,
}: {
  proposal: MemoryProposal;
  turnId: string;
  /** A newer proposal in this chat replaced this one, so it can no longer be approved. */
  superseded?: boolean;
  workspaceId: string | null;
  allowGlobal: boolean;
  allowWorkspace: boolean;
}) {
  const [decision, setDecision] = useState<Decision | null>(() =>
    readDecision(turnId),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scopeAllowed =
    proposal.scope === "global"
      ? allowGlobal
      : allowWorkspace && workspaceId !== null;
  const targetScope = toScope(proposal, workspaceId);

  function recordDecision(next: Decision) {
    setDecision(next);
    try {
      localStorage.setItem(`ela:memory-proposal:v1:${turnId}`, next);
    } catch {
      // The decision still applies to this open conversation.
    }
  }

  async function approve() {
    if (saving || decision || !scopeAllowed || !targetScope) return;
    setSaving(true);
    setError(null);
    try {
      const graph = await getMemoryGraph(targetScope);
      const edits: MemoryEdit[] = [];
      const newNodeIds = new Map<string, string>();

      for (const proposed of proposal.nodes) {
        const id = proposed.id ?? crypto.randomUUID();
        if (proposed.id && !graph.nodes.some((node) => node.id === proposed.id)) {
          throw new Error(
            `The referenced node "${proposed.title}" no longer exists in this graph.`,
          );
        }
        if (proposed.key) newNodeIds.set(proposed.key, id);
        edits.push({
          type: "upsertNode",
          node: {
            id,
            kind: proposed.kind,
            title: proposed.title,
            content: proposed.content,
          },
        });
      }

      for (const proposed of proposal.edges) {
        const source = resolveNode(proposed.source, newNodeIds, graph.nodes);
        const target = resolveNode(proposed.target, newNodeIds, graph.nodes);
        if (!source || !target) {
          throw new Error(
            "A relationship refers to a node that is not part of this graph or proposal.",
          );
        }
        if (source === target) {
          throw new Error("A relationship must connect two different nodes.");
        }
        const exists = graph.edges.some(
          (edge) =>
            edge.source === source &&
            edge.target === target &&
            edge.relation === proposed.relation,
        );
        if (!exists) {
          edits.push({
            type: "upsertEdge",
            edge: {
              id: crypto.randomUUID(),
              source,
              target,
              relation: proposed.relation,
            },
          });
        }
      }

      if (edits.length === 0) {
        recordDecision("saved");
        return;
      }
      await applyMemoryGraphEdits(targetScope, edits, graph.revision);
      recordDecision("saved");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The proposal was not saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  const scopeName =
    proposal.scope === "global" ? "Global knowledge" : "Project knowledge";

  const graph = useMemo<MemoryGraph>(() => {
    const items = new Map<string, MemoryProposal["nodes"][number] | null>();
    for (const node of proposal.nodes) {
      const reference = node.key ?? node.id;
      if (reference) items.set(reference, node);
    }
    // Links to items already saved in the graph still get a node to attach to.
    for (const edge of proposal.edges) {
      for (const reference of [edge.source, edge.target]) {
        if (!items.has(reference)) items.set(reference, null);
      }
    }
    return {
      revision: 0,
      nodes: [...items].map(([id, node]) => ({
        id,
        kind: node?.kind ?? "note",
        title: node?.title ?? "Existing item",
        content: node?.content ?? "",
      })),
      edges: proposal.edges.map((edge, index) => ({ id: String(index), ...edge })),
    };
  }, [proposal]);

  if (superseded && !decision) {
    return (
      <p className="text-[11px] text-muted-foreground">
        Replaced by a newer knowledge proposal below.
      </p>
    );
  }

  return (
    <section aria-label="Review knowledge proposal" className="w-full space-y-2">
      <KnowledgeGraphCanvas
        graph={graph}
        layoutKey={`proposal:${turnId}`}
        readOnly
        className="relative h-80 w-full overflow-hidden rounded-lg border border-border/70 bg-background"
      />

      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      {!scopeAllowed && !decision && (
        <p className="text-[11px] text-destructive">
          Enable {proposal.scope === "global" ? "global" : "project"} memory in
          this chat to approve this proposal.
        </p>
      )}

      {decision === "saved" ? (
        <p className="inline-flex items-center gap-1 text-[11px] text-primary">
          <Check className="size-3" aria-hidden="true" />
          Saved to {scopeName.toLowerCase()}
        </p>
      ) : decision === "dismissed" ? (
        <p className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <X className="size-3" aria-hidden="true" />
          Dismissed
        </p>
      ) : (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={saving}
            onClick={() => recordDecision("dismissed")}
            className="text-muted-foreground"
          >
            Dismiss
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={saving || !scopeAllowed}
            onClick={() => void approve()}
            className="gap-1.5"
          >
            {saving ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="size-3" aria-hidden="true" />
            )}
            {saving ? "Saving…" : "Approve & save"}
          </Button>
        </div>
      )}
    </section>
  );
}
