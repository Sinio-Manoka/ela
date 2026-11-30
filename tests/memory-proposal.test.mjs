import assert from "node:assert/strict";
import test from "node:test";

import { parseMemoryProposal } from "../src/lib/memory-proposal.ts";

test("a workspace proposal is extracted for review with its relationships", () => {
  const proposal = {
    scope: "workspace",
    nodes: [
      { key: "app", kind: "fact", title: "Application", content: "Desktop app" },
      { key: "backend", kind: "fact", title: "Backend", content: "Rust" },
    ],
    edges: [{ source: "app", target: "backend", relation: "uses" }],
  };
  const result = parseMemoryProposal(
    `Ready for review.\n\n\`\`\`ela-memory-proposal\n${JSON.stringify(proposal)}\n\`\`\``,
  );
  assert.equal(result.content, "Ready for review.");
  assert.deepEqual(result.proposal, proposal);
  assert.equal(result.error, null);
});

test("a malformed proposal cannot be approved", () => {
  const result = parseMemoryProposal(
    '```ela-memory-proposal\n{"scope":"workspace","nodes":[],"edges":[]}\n```',
  );
  assert.equal(result.proposal, null);
  assert.match(result.error, /no changes/i);
});
