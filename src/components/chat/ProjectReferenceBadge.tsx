import { Fragment } from "react";
import { FileText } from "lucide-react";

import type { MessageAttachment } from "@/lib/backend/agents";
import { projectPathName, projectReferenceSpans, type ProjectReference } from "@/lib/project-references";
import { useIconPack } from "@/lib/icon-packs";

const projectBadgeClass = "inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 align-middle text-xs font-medium leading-4 text-foreground ring-1 ring-border";

export function ProjectReferenceBadge({ reference, suffix }: { reference: ProjectReference; suffix?: string }) {
  const { pack } = useIconPack();
  const Icon = reference.directory ? pack.icons.folder : FileText;
  const lines = suffix?.replace("-", "–") ?? (reference.startLine == null ? "" : `:${reference.startLine}${reference.endLine == null ? "" : `–${reference.endLine}`}`);
  return <span className={projectBadgeClass} title={reference.path + lines}>
    <Icon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
    <span className="truncate">{projectPathName(reference.path)}{lines}</span>
  </span>;
}

export function ProjectReferenceText({ text, attachments = [] }: { text: string; attachments?: MessageAttachment[] }) {
  let offset = 0;
  const parts = projectReferenceSpans(text).flatMap((span) => {
    const stored = attachments.find(({ projectReference: item }) => item?.path === span.path
      && item.startLine === span.startLine && item.endLine === span.endLine)?.projectReference;
    const legacy = !stored && attachments.some((item) => !item.projectReference && item.mimeType === "text/plain"
      && item.name === projectPathName(span.path));
    if (!stored && !legacy) return [];
    const before = text.slice(offset, span.from);
    offset = span.to;
    return [<Fragment key={span.from}>{before}<ProjectReferenceBadge reference={stored ?? span} /></Fragment>];
  });
  return <>{parts}{text.slice(offset)}</>;
}
