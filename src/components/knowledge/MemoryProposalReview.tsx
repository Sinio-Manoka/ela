import { useState } from "react";
import { Check, LoaderCircle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  applyMemoryGraphEdits,
  getMemoryGraph,
  type MemoryEdit,
  type MemoryNode,
  type MemoryScope,
} from "@/lib/backend/memory";
import type { MemoryProposal } from "@/lib/memory-proposal";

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

export function MemoryProposalReview({
  proposal,
  turnId,
  workspaceId,
  allowGlobal,
  allowWorkspace,
}: {
  proposal: MemoryProposal;
  turnId: string;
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
  const nodeNames = new Map<string, string>();
  for (const node of proposal.nodes) {
    const reference = node.key ?? node.id;
    if (reference) nodeNames.set(reference, node.title);
  }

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

  return (
    <section
      aria-label="Review knowledge proposal"
      className="max-w-2xl rounded-lg border border-primary/25 bg-primary/[0.035] p-3"
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium">Knowledge proposal</p>
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            {scopeName} · Review before saving
          </p>
        </div>
        {decision === "saved" ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-primary">
            <Check className="size-3" aria-hidden="true" />
            Saved
          </span>
        ) : decision === "dismissed" ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
            <X className="size-3" aria-hidden="true" />
            Dismissed
          </span>
        ) : null}
      </header>

      <div className="mt-3 space-y-2">
        {proposal.nodes.map((node) => (
          <article
            key={node.id ?? node.key}
            className="rounded-md border border-border/70 bg-background/70 px-2.5 py-2"
          >
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              {node.kind}
            </p>
            <h3 className="mt-0.5 text-xs font-medium">{node.title}</h3>
            {node.content && (
              <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                {node.content}
              </p>
            )}
          </article>
        ))}
        {proposal.edges.map((edge, index) => (
          <p
            key={`${edge.source}-${edge.target}-${index}`}
            className="flex flex-wrap items-center gap-x-1.5 rounded-md border border-border/70 bg-background/70 px-2.5 py-2 text-[11px]"
          >
            <span className="font-medium">
              {nodeNames.get(edge.source) ?? edge.source.slice(0, 8)}
            </span>
            <span className="text-primary">{edge.relation}</span>
            <span className="font-medium">
              {nodeNames.get(edge.target) ?? edge.target.slice(0, 8)}
            </span>
          </p>
        ))}
      </div>

      {error && (
        <p role="alert" className="mt-2 text-[11px] text-destructive">
          {error}
        </p>
      )}
      {!scopeAllowed && !decision && (
        <p className="mt-2 text-[11px] text-destructive">
          Enable {proposal.scope === "global" ? "global" : "project"} memory in
          this chat to approve this proposal.
        </p>
      )}

      {!decision && (
        <footer className="mt-3 flex justify-end gap-2">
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
        </footer>
      )}
    </section>
  );
}
