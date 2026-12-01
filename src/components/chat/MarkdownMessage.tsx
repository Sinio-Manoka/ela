import { useRef, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, ExternalLink, FileText } from "lucide-react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AICitationChip } from "@/components/kokonutui/ai-citations";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { knowledgeSource } from "@/lib/knowledge-source";
import { getMemoryGraph, type MemoryNode } from "@/lib/backend/memory";
import { backendMessage } from "@/lib/agent-catalog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface MarkdownMessageProps {
  content: string;
  workspaceRoot?: string;
  workspaceId?: string;
  className?: string;
}

const HTTP_URL = /^https?:\/\//i;
const WINDOWS_LEADING_SLASH = /^\/([a-zA-Z]:[\\/])/;
const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/;
const FILE_URI = /^file:\/\//i;
const FILE_EXTENSION = /\.[a-zA-Z0-9]{1,8}(#L\d+(-L?\d+)?)?$/;

function isLocalFileHref(href: string): boolean {
  if (HTTP_URL.test(href) || href.startsWith("mailto:") || href.startsWith("#")) {
    return false;
  }
  return (
    FILE_URI.test(href) ||
    WINDOWS_LEADING_SLASH.test(href) ||
    WINDOWS_DRIVE.test(href) ||
    href.startsWith("/") ||
    href.startsWith("./") ||
    href.startsWith("../") ||
    FILE_EXTENSION.test(href)
  );
}

function normalizeLocalPath(href: string, workspaceRoot?: string): string {
  let clean = href;
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep raw href if malformed percent-encoding
  }
  // Strip line-number fragments (#L10-L20 or :10:5) before opening in OS
  clean = clean.replace(/#L?\d+(-L?\d+)?$/i, "");

  if (FILE_URI.test(clean)) {
    clean = clean.replace(FILE_URI, "");
  }
  if (WINDOWS_LEADING_SLASH.test(clean)) {
    clean = clean.replace(WINDOWS_LEADING_SLASH, "$1");
  }
  if (
    workspaceRoot &&
    !WINDOWS_DRIVE.test(clean) &&
    !clean.startsWith("/")
  ) {
    const base = workspaceRoot.replace(/[\\/]+$/, "");
    const rel = clean.replace(/^\.[\\/]/, "");
    return `${base}/${rel}`;
  }
  return clean;
}

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractText(props?.children ?? "");
  }
  return "";
}

function CodeBlock({
  language,
  code,
}: {
  language: string | null;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-border bg-sidebar">
      <div className="flex h-8 items-center justify-between border-b border-border/70 px-3">
        <span className="font-mono text-[11px] text-muted-foreground">
          {language ?? "code"}
        </span>
        <button
          aria-label="Copy code"
          className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={handleCopy}
          type="button"
        >
          {copied ? (
            <>
              <Check className="size-3 text-primary" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownMessage({
  content,
  workspaceRoot,
  workspaceId,
  className,
}: MarkdownMessageProps) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceNode, setSourceNode] = useState<MemoryNode | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const sourceRequest = useRef(0);

  async function showSource(href: string) {
    const request = ++sourceRequest.current;
    setSourceNode(null);
    setSourceError(null);
    setSourceOpen(true);
    const source = knowledgeSource(href, workspaceId);
    if (!source) {
      setSourceError("This knowledge link is invalid or belongs to a different project.");
      return;
    }
    try {
      const graph = await getMemoryGraph(source.scope);
      if (request !== sourceRequest.current) return;
      const node = graph.nodes.find((item) => item.id === source.nodeId);
      if (!node) throw new Error("This source note was deleted or is no longer available.");
      setSourceNode(node);
    } catch (cause) {
      if (request === sourceRequest.current) setSourceError(backendMessage(cause, "Could not open this knowledge source."));
    }
  }

  const components: Components = {
    p: ({ children }) => (
      <p className="my-2.5 leading-relaxed first:mt-0 last:mb-0">{children}</p>
    ),
    h1: ({ children }) => (
      <h1 className="mt-5 mb-2 text-lg font-semibold tracking-tight text-foreground first:mt-0">
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mt-4 mb-2 text-base font-semibold tracking-tight text-foreground first:mt-0">
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="mt-3.5 mb-1.5 text-sm font-semibold text-foreground first:mt-0">
        {children}
      </h3>
    ),
    ul: ({ children }) => (
      <ul className="my-2.5 list-disc space-y-1 pl-5 first:mt-0 last:mb-0">
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className="my-2.5 list-decimal space-y-1 pl-5 first:mt-0 last:mb-0">
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="leading-relaxed">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="my-2.5 border-l-2 border-border pl-3.5 text-muted-foreground">
        {children}
      </blockquote>
    ),
    hr: () => <hr className="my-4 border-border/70" />,
    strong: ({ children }) => (
      <strong className="font-semibold text-foreground">{children}</strong>
    ),
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-left text-[13px]">
          {children}
        </table>
      </div>
    ),
    thead: ({ children }) => (
      <thead className="border-b border-border bg-sidebar text-xs text-muted-foreground">
        {children}
      </thead>
    ),
    th: ({ children }) => (
      <th className="px-3 py-2 font-medium">{children}</th>
    ),
    td: ({ children }) => (
      <td className="border-t border-border/60 px-3 py-2">{children}</td>
    ),
    pre: ({ children }) => {
      const child = Array.isArray(children) ? children[0] : children;
      let language: string | null = null;
      if (child && typeof child === "object" && "props" in child) {
        const cls = (child as { props?: { className?: string } }).props
          ?.className;
        const match = cls?.match(/language-([^\s]+)/);
        if (match) language = match[1];
      }
      const code = extractText(children).replace(/\n$/, "");
      return <CodeBlock code={code} language={language} />;
    },
    code: ({ className: codeClass, children }) => {
      // Block code is handled by `pre`; this handles inline code.
      if (codeClass?.includes("language-")) {
        return <code className={codeClass}>{children}</code>;
      }
      return (
        <code className="rounded bg-secondary/80 px-1.5 py-0.5 font-mono text-[12.5px] text-foreground">
          {children}
        </code>
      );
    },
    a: ({ href, children }) => {
      if (!href) {
        return <span>{children}</span>;
      }
      if (/^ela-knowledge:/i.test(href)) {
        return <AICitationChip source={{ id: href, url: href, title: extractText(children).trim(), site: "Knowledge" }}
          onOpen={() => void showSource(href)} />;
      }
      if (HTTP_URL.test(href)) return <AICitationChip
        source={{ id: href, url: href, title: extractText(children).trim() }}
        onOpen={() => {
          if (isTauri()) void openUrl(href).catch(() => undefined);
          else window.open(href, "_blank", "noopener,noreferrer");
        }} />;
      if (isLocalFileHref(href)) {
        const resolved = normalizeLocalPath(href, workspaceRoot);
        const labelText = extractText(children).trim();
        const fallbackName =
          resolved.split(/[\\/]/).filter(Boolean).pop() ?? resolved;
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-border bg-secondary/70 px-1.5 py-0.5 align-baseline font-mono text-[12px] font-medium text-foreground transition-colors hover:bg-accent"
                onClick={() => {
                  if (isTauri()) {
                    void openPath(resolved).catch(() => {
                      void navigator.clipboard.writeText(resolved);
                    });
                  } else {
                    void navigator.clipboard.writeText(resolved);
                  }
                }}
                type="button"
              >
                <FileText
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span>{labelText || fallbackName}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{resolved}</TooltipContent>
          </Tooltip>
        );
      }

      return (
        <a
          className="inline-flex items-center gap-0.5 text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
          href={href}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span>{children}</span>
          <ExternalLink aria-hidden="true" className="size-3 shrink-0 opacity-70" />
        </a>
      );
    },
  };

  return (
    <div
      className={cn(
        "w-full text-[14px] leading-relaxed text-foreground/95 break-words",
        className,
      )}
    >
      <ReactMarkdown components={components} remarkPlugins={[remarkGfm]}
        urlTransform={(url, key) => key === "href" && /^ela-knowledge:/i.test(url) ? url : defaultUrlTransform(url)}>
        {content}
      </ReactMarkdown>
      <Dialog open={sourceOpen} onOpenChange={(open) => {
        setSourceOpen(open);
        if (!open) sourceRequest.current++;
      }}>
        <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{sourceNode?.title ?? "Knowledge source"}</DialogTitle>
            <DialogDescription>Current saved note. It may have changed since this answer was generated.</DialogDescription>
          </DialogHeader>
          {sourceError ? <p role="alert" className="text-sm text-destructive">{sourceError}</p>
            : sourceNode ? <div className="min-h-0 overflow-y-auto"><MarkdownMessage
                content={sourceNode.content || "*No additional details.*"} workspaceId={workspaceId} workspaceRoot={workspaceRoot} /></div>
              : <p role="status" className="text-sm text-muted-foreground">Loading source...</p>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
