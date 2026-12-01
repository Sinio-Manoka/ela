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
  progress: number | null;
  watching: boolean;
  indexedCount: number;
}

export function findProjectPaths(workspaceId: string, query: string, limit = 24) {
  return invoke<ProjectPathResults>("project_reference_paths", { workspaceId, query, limit });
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

type PdfAttachment = Extract<AgentPromptAttachment, { type: "pdf" }>;

export async function resolveProjectReferences(
  workspaceId: string, text: string, supplied: AgentPromptAttachment[],
  preparePdf: (file: File, maxText: number, maxImages: number) => Promise<Omit<PdfAttachment, "type" | "name">>,
  signal?: AbortSignal,
) {
  const attachments: AgentPromptAttachment[] = [];
  const dedup = new Set<string>();
  const encoder = new TextEncoder();
  let textBudget = 512 * 1024;
  let imageBudget = 8 * 1024 * 1024;
  let pdfBudget = 10 * 1024 * 1024;
  const dataBytes = (data: string) => data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  for (const attachment of supplied) {
    if (attachment.type === "image") imageBudget -= dataBytes(attachment.data);
    else textBudget -= encoder.encode(attachment.content).byteLength;
    if (attachment.type === "pdf") {
      pdfBudget -= dataBytes(attachment.data);
      imageBudget -= attachment.pageImages.reduce((sum, page) => sum + dataBytes(page.data), 0);
    }
  }
  for (const { path, startLine: start, endLine: end, quoted } of projectReferenceSpans(text)) {
    if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1)) ||
        (end !== undefined && (!Number.isSafeInteger(end) || end < (start ?? 1)))) {
      throw new Error(`Invalid line range for ${path}.`);
    }
    const key = `${path}:${start ?? ""}:${end ?? ""}`;
    if (dedup.has(key)) continue;
    dedup.add(key);
    if (dedup.size > 24) throw new Error("Use at most 24 project references in one message.");
    signal?.throwIfAborted();
    const payload = await invoke<string | { mimeType: string; data: string } | null>(
      "project_reference_context", { workspaceId, path, startLine: start, endLine: end },
    );
    if (payload === null) {
      if (quoted || start !== undefined || path.includes("/")) throw new Error(`Project reference not found: ${path}`);
      continue;
    }
    if (attachments.length + supplied.length >= 12) throw new Error("Use at most 12 project references and attachments per message.");
    const projectReference = { path, directory: typeof payload === "string" && payload.startsWith("Project folder: "), startLine: start, endLine: end };
    const name = projectPathName(path);
    const fallback = (reason: string): AgentPromptAttachment => ({
      type: "text", name, projectReference,
      content: textBudget > 1024 ? `Project file: ${path}\n${reason} File contents were not included.` : "",
    });
    let attachment: AgentPromptAttachment;
    if (typeof payload === "string") {
      attachment = encoder.encode(payload).byteLength <= textBudget
        ? { type: "text", name, content: payload, projectReference }
        : fallback("The inline text budget was reached.");
    } else if (payload.mimeType === "application/pdf") {
      const size = dataBytes(payload.data);
      if (size > pdfBudget) {
        attachment = fallback("The inline PDF budget was reached.");
      } else {
        try {
          const bytes = Uint8Array.from(atob(payload.data), (character) => character.charCodeAt(0));
          const prepared = await preparePdf(new File([bytes], name, { type: payload.mimeType }), textBudget, imageBudget);
          attachment = { ...prepared, type: "pdf", name, projectReference };
          pdfBudget -= size;
          imageBudget -= prepared.pageImages.reduce((sum, page) => sum + dataBytes(page.data), 0);
        } catch {
          signal?.throwIfAborted();
          attachment = fallback("The PDF could not be decoded or exceeds the preview limits.");
        }
      }
    } else if (dataBytes(payload.data) <= imageBudget) {
      imageBudget -= dataBytes(payload.data);
      attachment = { type: "image", name, ...payload, projectReference };
    } else {
      attachment = fallback("The inline image budget was reached.");
    }
    if (attachment.type !== "image") textBudget -= encoder.encode(attachment.content).byteLength;
    attachments.push(attachment);
  }
  return attachments;
}
