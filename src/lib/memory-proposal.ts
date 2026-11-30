import type { MemoryNodeKind } from "@/lib/backend/memory";

export interface MemoryProposalNode {
  id?: string;
  key?: string;
  kind: MemoryNodeKind;
  title: string;
  content: string;
}

export interface MemoryProposalEdge {
  source: string;
  target: string;
  relation: string;
}

export interface MemoryProposal {
  scope: "global" | "workspace";
  nodes: MemoryProposalNode[];
  edges: MemoryProposalEdge[];
}

export interface ParsedMemoryProposal {
  content: string;
  proposal: MemoryProposal | null;
  error: string | null;
}

const NODE_KINDS: readonly MemoryNodeKind[] = [
  "note",
  "preference",
  "fact",
  "decision",
  "convention",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMemoryNodeKind(value: unknown): value is MemoryNodeKind {
  return NODE_KINDS.some((kind) => kind === value);
}

function isUuid(value: string) {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

function parseProposal(value: unknown): MemoryProposal {
  if (!isRecord(value) || (value.scope !== "global" && value.scope !== "workspace")) {
    throw new Error("The proposal has an invalid memory scope.");
  }
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    throw new Error("The proposal needs node and relationship lists.");
  }
  if (value.nodes.length > 16 || value.edges.length > 32) {
    throw new Error("The proposal is too large to review at once.");
  }

  const keys = new Set<string>();
  const ids = new Set<string>();
  const nodes = value.nodes.map((item): MemoryProposalNode => {
    if (
      !isRecord(item) ||
      !isMemoryNodeKind(item.kind) ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      item.title.length > 160 ||
      typeof item.content !== "string" ||
      item.content.length > 2048
    ) {
      throw new Error("A proposed node has invalid type, title, or details.");
    }
    const hasId = typeof item.id === "string" && Boolean(item.id.trim());
    const hasKey = typeof item.key === "string" && Boolean(item.key.trim());
    if (hasId === hasKey) {
      throw new Error("Each proposed node needs either an existing ID or a new key.");
    }
    if (hasId && typeof item.id === "string") {
      if (!isUuid(item.id)) {
        throw new Error("An existing node reference is not a valid graph ID.");
      }
      const id = item.id.toLowerCase();
      if (ids.has(id)) throw new Error("The proposal repeats a node ID.");
      ids.add(id);
      return {
        id,
        kind: item.kind,
        title: item.title.trim(),
        content: item.content,
      };
    }
    if (typeof item.key !== "string") {
      throw new Error("A new node needs a key for its relationships.");
    }
    const key = item.key.trim();
    if (keys.has(key)) throw new Error("The proposal repeats a new-node key.");
    keys.add(key);
    return {
      key,
      kind: item.kind,
      title: item.title.trim(),
      content: item.content,
    };
  });

  const edges = value.edges.map((item): MemoryProposalEdge => {
    if (
      !isRecord(item) ||
      typeof item.source !== "string" ||
      !item.source.trim() ||
      typeof item.target !== "string" ||
      !item.target.trim() ||
      (!keys.has(item.source.trim()) && !isUuid(item.source.trim())) ||
      (!keys.has(item.target.trim()) && !isUuid(item.target.trim())) ||
      item.source.trim() === item.target.trim() ||
      typeof item.relation !== "string" ||
      !item.relation.trim() ||
      item.relation.length > 80
    ) {
      throw new Error("A proposed relationship has invalid endpoints or label.");
    }
    return {
      source: isUuid(item.source.trim())
        ? item.source.trim().toLowerCase()
        : item.source.trim(),
      target: isUuid(item.target.trim())
        ? item.target.trim().toLowerCase()
        : item.target.trim(),
      relation: item.relation.trim(),
    };
  });

  if (nodes.length === 0 && edges.length === 0) {
    throw new Error("The proposal contains no changes.");
  }
  return { scope: value.scope, nodes, edges };
}

const PROPOSAL_FENCE = "```ela-memory-proposal";

/**
 * Streaming text with any proposal block taken out, even one still being
 * written, so the JSON is never shown. `generating` is true once a block has
 * started, so the chat can show a placeholder where the finished graph goes.
 */
export function stripStreamingProposal(text: string): {
  content: string;
  generating: boolean;
} {
  const lower = text.toLowerCase();
  const start = lower.indexOf(PROPOSAL_FENCE);
  if (start >= 0) {
    const closed = text.replace(/```ela-memory-proposal[ \t]*\r?\n[\s\S]*?\r?\n```/gi, "");
    const open = closed.toLowerCase().indexOf(PROPOSAL_FENCE);
    return {
      content: (open >= 0 ? closed.slice(0, open) : closed).trim(),
      generating: true,
    };
  }
  // The fence itself may still be arriving: "```", "```ela-me", ...
  const tail = /`{1,3}[a-z-]*$/i.exec(text);
  if (tail) {
    const partial = tail[0].toLowerCase();
    // Shorter prefixes could be an ordinary code fence, so they are left alone.
    if (partial.length >= 6 && PROPOSAL_FENCE.startsWith(partial)) {
      return { content: text.slice(0, tail.index).trim(), generating: true };
    }
  }
  return { content: text, generating: false };
}

export function parseMemoryProposal(text: string): ParsedMemoryProposal {
  const expression = /```ela-memory-proposal[ \t]*\r?\n([\s\S]*?)\r?\n```/gi;
  const matches = [...text.matchAll(expression)];
  if (matches.length === 0) {
    return { content: text, proposal: null, error: null };
  }
  const content = text.replace(expression, "").trim();
  if (matches.length > 1) {
    return {
      content,
      proposal: null,
      error: "This reply contains more than one knowledge proposal.",
    };
  }
  const match = matches[0];

  try {
    return {
      content,
      proposal: parseProposal(JSON.parse(match[1] ?? "")),
      error: null,
    };
  } catch (cause) {
    return {
      content,
      proposal: null,
      error:
        cause instanceof Error
          ? cause.message
          : "The knowledge proposal could not be read.",
    };
  }
}
