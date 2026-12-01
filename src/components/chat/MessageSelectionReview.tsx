import { useState, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";

import { Button } from "@/components/ui/button";
import { InlineQuestion } from "@/components/chat/InlineQuestion";
import type { AgentCatalog } from "@/lib/agent-catalog";

export function MessageSelectionReview({ children, workspaceId, catalog, onSessionsChanged, className }: {
  children: ReactNode;
  workspaceId?: string;
  catalog: AgentCatalog;
  onSessionsChanged?: (workspaceId?: string) => Promise<void>;
  className?: string;
}) {
  const [selection, setSelection] = useState("");
  const [quote, setQuote] = useState("");
  function read(root: HTMLElement) {
    const range = window.getSelection();
    setSelection(range?.anchorNode && range.focusNode && root.contains(range.anchorNode) && root.contains(range.focusNode)
      ? range.toString().trim() : "");
  }
  return (
    <div className={className}>
      <div onMouseUp={(event) => read(event.currentTarget)} onKeyUp={(event) => read(event.currentTarget)}>
        {children}
      </div>
      {selection && !quote && (
        <Button type="button" size="xs" variant="secondary" className="mt-1"
          onMouseDown={(event) => event.preventDefault()} onClick={() => setQuote(selection)}>
          <MessageSquare /> Ask about selection
        </Button>
      )}
      {quote && <InlineQuestion label="Message selection" workspaceId={workspaceId} catalog={catalog} onSessionsChanged={onSessionsChanged} editableText={quote}
        onClose={() => setQuote("")} getContext={async () => ({
          type: "text", name: "Message excerpt",
          content: `Excerpt selected from the chat:\n\n${quote.slice(0, 24_000)}${quote.length > 24_000 ? "\n[Excerpt truncated]" : ""}`,
        })} />}
    </div>
  );
}
