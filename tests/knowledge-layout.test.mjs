import assert from "node:assert/strict";
import test from "node:test";

import { layout, NODE_HEIGHT, NODE_WIDTH, shortLabel } from "../src/components/knowledge/knowledge-layout.ts";

test("short labels keep at most two complete words without changing saved titles", () => {
  assert.equal(shortLabel("  Workspace registration and path confinement "), "Workspace registration");
  assert.equal(shortLabel("Architecture"), "Architecture");
});

test("layout separates nodes in cyclic, disconnected and multi-edge graphs", () => {
  const nodes = ["a", "b", "c", "d"].map((id) => ({ id, kind: "fact", title: id, content: "" }));
  const edges = [
    { id: "1", source: "a", target: "b", relation: "uses" },
    { id: "2", source: "a", target: "b", relation: "contains" },
    { id: "3", source: "b", target: "a", relation: "returns" },
    { id: "4", source: "b", target: "c", relation: "uses" },
  ];
  const positions = layout({ revision: 1, nodes, edges });
  assert.equal(positions.size, nodes.length);
  for (const [index, node] of nodes.entries()) {
    const a = positions.get(node.id);
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    for (const other of nodes.slice(index + 1)) {
      const b = positions.get(other.id);
      assert.ok(Math.abs(a.x - b.x) >= NODE_WIDTH || Math.abs(a.y - b.y) >= NODE_HEIGHT);
    }
  }
});
