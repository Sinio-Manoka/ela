import { invoke } from "@tauri-apps/api/core";
import type { AgentPromptAttachment } from "./backend/agents";

export interface ProjectPath {
  path: string;
  directory: boolean;
}

export interface ProjectReference extends ProjectPath {
  startLine?: number;
  endLine?: number;
}

export function projectPathName(path: string) {
  return path.replace(/\/$/, "").split(/[\\/]/).pop() || path;
}

export interface ProjectPathResults {
  items: ProjectPath[];
  hasMore: boolean;
  indexing: boolean;
  partial: boolean;
}

export function findProjectPaths(workspaceId: string, query: string, limit = 24) {
  return invoke<ProjectPathResults>("project_reference_paths", { workspaceId, query, limit });
}

export async function projectReferenceAttachment(workspaceId: string, path: string, startLine?: number, endLine?: number) {
  const content = await invoke<string | null>("project_reference_context", { workspaceId, path, startLine, endLine });
  if (content === null) return null;
  const projectReference = { path, directory: content.startsWith("Project folder: "), startLine, endLine };
  return { type: "text", name: projectPathName(path), content, projectReference } satisfies AgentPromptAttachment;
}

export function referenceAtCursor(text: string, caret: number) {
  const prefix = text.slice(0, caret);
  const match = /(?:^|\s)#(?:"([^"\r\n]*)|([^\r\n#:`"']*))$/u.exec(prefix);
  if (!match) return null;
  const query = match[1] ?? match[2] ?? "";
  const start = caret - query.length - (match[1] === undefined ? 1 : 2);
  const suffix = text.slice(caret).match(/^[^\s#:`"']*/u)?.[0] ?? "";
  return { query, start, end: caret + suffix.length };
}

export function referenceToken({ path, directory }: ProjectPath) {
  return `#"${path}${directory ? "/" : ""}"`;
}

export function projectReferenceSpans(text: string) {
  const proseWithOffsets = text.replace(/```[\s\S]*?(?:```|$)|`[^`\r\n]*`/g, (match) => " ".repeat(match.length));
  return Array.from(proseWithOffsets.matchAll(/(?<!\S)#(?:"([^"\r\n]+)"|([-\p{L}\p{M}\p{N}_.\\/]+))(?::[Ll]?(\d+)(?:[-–][Ll]?(\d+))?)?(?=$|\s|[,.;!?])/gu), (match) => {
    const raw = (match[1] ?? match[2]).replace(/\\/g, "/");
    const path = raw.replace(/\/$/, "");
    const startLine = match[3] === undefined ? undefined : Number(match[3]);
    const endLine = match[4] === undefined ? undefined : Number(match[4]);
    return {
      path, directory: raw.endsWith("/"), startLine, endLine,
      from: match.index, to: match.index + match[0].length, quoted: match[1] !== undefined,
    };
  }).filter(({ path }) => path.length > 0);
}

export async function resolveProjectReferences(workspaceId: string, text: string, limit: number) {
  const attachments: AgentPromptAttachment[] = [];
  const dedup = new Set<string>();
  for (const { path, startLine: start, endLine: end, quoted } of projectReferenceSpans(text)) {
    if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1)) ||
        (end !== undefined && (!Number.isSafeInteger(end) || end < (start ?? 1)))) {
      throw new Error(`Invalid line range for ${path}.`);
    }
    const key = `${path}:${start ?? ""}:${end ?? ""}`;
    if (dedup.has(key)) continue;
    dedup.add(key);
    if (dedup.size > 24) throw new Error("Use at most 24 project references in one message.");
    const attachment = await projectReferenceAttachment(workspaceId, path, start, end);
    if (!attachment) {
      if (quoted || start !== undefined || path.includes("/")) throw new Error(`Project reference not found: ${path}`);
      continue;
    }
    if (attachments.length >= limit) throw new Error("Use at most 12 project references and attachments per message.");
    attachments.push(attachment);
  }
  return attachments;
}
