import type { MemoryScope } from "./backend/memory";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const globalSource = new RegExp(`^ela-knowledge://global/(${uuid})$`, "i");
const projectSource = new RegExp(`^ela-knowledge://workspace/(${uuid})/(${uuid})$`, "i");

export function knowledgeSource(href: string, workspaceId?: string): { scope: MemoryScope; nodeId: string } | null {
  const global = globalSource.exec(href);
  if (global) return { scope: { type: "global" }, nodeId: global[1].toLowerCase() };
  const project = projectSource.exec(href);
  if (project && workspaceId?.toLowerCase() === project[1].toLowerCase()) {
    return { scope: { type: "workspace", workspaceId: project[1].toLowerCase() }, nodeId: project[2].toLowerCase() };
  }
  return null;
}
