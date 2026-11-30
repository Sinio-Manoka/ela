import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeSource } from "../src/lib/knowledge-source.ts";

const node = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const project = "11111111-2222-3333-4444-555555555555";
test("knowledge citations allow global and only the chat's current project", () => {
  assert.deepEqual(knowledgeSource(`ela-knowledge://global/${node}`), { scope: { type: "global" }, nodeId: node });
  assert.deepEqual(knowledgeSource(`ela-knowledge://workspace/${project}/${node}`, project),
    { scope: { type: "workspace", workspaceId: project }, nodeId: node });
  assert.equal(knowledgeSource(`ela-knowledge://workspace/${project}/${node}`), null);
  assert.equal(knowledgeSource(`ela-knowledge://workspace/${project}/${node}`, node), null);
});
test("malformed source URIs cannot become arbitrary graph or file requests", () => {
  for (const uri of [`ela-knowledge://global/${node}?other=1`, "ela-knowledge://global/../../private",
    `https://global/${node}`, `ela-knowledge://user@global/${node}`, `ela-knowledge://global/${node}/extra`]) {
    assert.equal(knowledgeSource(uri, project), null);
  }
});
