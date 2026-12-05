import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square, X } from "lucide-react";

import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import AIInlineEdit, { AIInlinePrompt } from "@/components/kokonutui/ai-inline-edit";
import { Button } from "@/components/ui/button";
import { PersistentTextarea } from "@/components/ui/persistent-textarea";
import { backendMessage, type AgentCatalog } from "@/lib/agent-catalog";
import {
  answerAgentApproval, cancelAgentTurn, createSession, createStandaloneSession, getSessionHistory, sendAgentPrompt,
  type AgentPromptAttachment,
} from "@/lib/backend/agents";

type Exchange = { question: string; reply: string };
type CommentThread = {
  items: { id: string; text: string }[];
  openByDefault: boolean;
  onPost: (text: string) => void;
};

export function InlineQuestion({ label, workspaceId, catalog, getContext, editableText, onClose, onSessionsChanged, floating = false, commentThread }: {
  label: string;
  workspaceId?: string;
  catalog: AgentCatalog;
  getContext: () => Promise<AgentPromptAttachment>;
  editableText?: string;
  onClose: () => void;
  onSessionsChanged?: (workspaceId?: string) => Promise<void>;
  floating?: boolean;
  commentThread?: CommentThread;
}) {
  const [question, setQuestion] = useState("");
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rewriting, setRewriting] = useState(false);
  const [acceptedText, setAcceptedText] = useState("");
  const [commentMode, setCommentMode] = useState(commentThread?.openByDefault ?? false);
  const [comment, setComment] = useState("");
  const sessionId = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const popupInput = useRef<HTMLInputElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  function stop() {
    pending.current?.abort();
    if (pending.current && sessionId.current) void cancelAgentTurn(sessionId.current).catch(() => undefined);
  }

  useEffect(() => {
    return () => {
      pending.current?.abort();
      if (pending.current && sessionId.current) void cancelAgentTurn(sessionId.current).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!rewriting) (commentMode ? commentInput : floating ? popupInput : input).current?.focus();
  }, [commentMode, floating, rewriting]);

  useEffect(() => {
    const list = end.current?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
  }, [exchanges]);

  async function runPrompt(text: string, attachments: AgentPromptAttachment[], signal: AbortSignal, onDelta?: (delta: string) => void) {
    const source = catalog.defaultSource;
    if (!source) throw new Error("Set up an agent for inline review.");
    signal.throwIfAborted();
    if (!sessionId.current) {
      const model = catalog.defaultModelId ?? undefined;
      const chat = workspaceId
        ? await createSession(workspaceId, source.runtime, "Inline review", source.profile?.id, model)
        : await createStandaloneSession(source.runtime, "Inline review", source.profile?.id ?? null, model ?? null);
      sessionId.current = chat.id;
    }
    signal.throwIfAborted();
    const id = sessionId.current;
    const cancel = () => { void cancelAgentTurn(id).catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    let turnId: string | undefined;
    let streamed = "";
    try {
      const status = await sendAgentPrompt(id, { text, attachments, readOnlyWorkspace: true }, (event) => {
        if (event.type === "approval") void answerAgentApproval(id, event.approvalId, "deny").catch(() => undefined);
        if (event.type === "started") {
          turnId = event.turnId;
          if (signal.aborted) cancel();
        }
        if (event.type === "text" && !signal.aborted) {
          streamed += event.delta;
          onDelta?.(event.delta);
        }
      });
      signal.throwIfAborted();
      const history = await getSessionHistory(id).catch(() => []);
      signal.throwIfAborted();
      const reply = (history.find((item) => item.role === "assistant" && item.turnId === turnId)?.text ?? streamed).trim();
      if (status !== "completed" || !reply) throw new Error("The agent could not complete this request.");
      return reply;
    } finally {
      signal.removeEventListener("abort", cancel);
      void onSessionsChanged?.(workspaceId).catch(() => undefined);
    }
  }

  async function ask() {
    const text = question.trim();
    const source = catalog.defaultSource;
    if (!text || !source || pending.current) return;
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setError("");
    let started = false;
    let received = false;
    try {
      const needsContext = exchanges.length === 0;
      const attachments = needsContext ? [await getContext()] : [];
      if (abort.signal.aborted) return;
      const index = exchanges.length;
      started = true;
      setExchanges((previous) => [...previous, { question: text, reply: "" }]);
      setQuestion("");
      const update = (reply: string, append = false) => setExchanges((previous) => previous.map((item, position) =>
        position === index ? { ...item, reply: append ? item.reply + reply : reply } : item));
      const reply = await runPrompt(text, attachments, abort.signal, (delta) => {
        received ||= Boolean(delta.trim());
        update(delta, true);
      });
      received = true;
      update(reply);
    } catch (cause) {
      if (!abort.signal.aborted) setError(backendMessage(cause, "Could not ask about this selection."));
    } finally {
      if (started && !received) {
        setExchanges((previous) => previous.slice(0, -1));
        setQuestion(text);
      }
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Inline AI review" className={floating ? "space-y-1 px-2 py-1.5" : "shrink-0 space-y-2 border-y border-border bg-muted/25 px-3 py-2.5"}>
      <header className="flex items-center justify-between gap-2">
        <h3 title={label} className="min-w-0 truncate text-xs font-medium">{label}</h3>
        <div className="ml-auto flex shrink-0 items-center gap-1">
        {commentThread && <Button type="button" size="xs" variant={commentMode ? "secondary" : "ghost"}
          aria-pressed={commentMode} disabled={busy || rewriting} onClick={() => setCommentMode((value) => !value)}>
          {commentMode ? "Ask AI" : "Comment"}
        </Button>}
        {!commentMode && editableText && catalog.defaultSource && <Button type="button" size="xs" variant="ghost"
          disabled={busy} onClick={() => setRewriting((value) => !value)}>{rewriting ? "Ask" : "Rewrite"}</Button>}
        <Button type="button" size="icon-xs" variant="ghost" aria-label="Close inline review" onClick={onClose}><X /></Button>
        </div>
      </header>
      {commentMode && commentThread ? (
        <div className="space-y-2 px-1 pb-1">
          {commentThread.items.length > 0 && <ul aria-label="Posted comments" className="max-h-44 divide-y divide-border overflow-auto rounded-md border border-border">
            {commentThread.items.map((item) => <li key={item.id} className="px-2 py-1.5 text-xs whitespace-pre-wrap wrap-anywhere">{item.text}</li>)}
          </ul>}
          <form className="space-y-1.5" onSubmit={(event) => {
            event.preventDefault();
            if (!comment.trim()) return;
            commentThread.onPost(comment.trim());
            setComment("");
            commentInput.current?.focus();
          }}>
            <PersistentTextarea inputRef={commentInput} preference="git.comment-height"
              aria-label="Inline comment" placeholder="Leave a comment…" maxLength={4000}
              value={comment} onChange={(event) => setComment(event.target.value)} className="min-h-16 resize-y text-xs" />
            <div className="flex justify-end"><Button type="submit" size="xs" disabled={!comment.trim()}>Post</Button></div>
          </form>
        </div>
      ) : rewriting && editableText ? (
        <div className="max-h-[42vh] space-y-2 overflow-auto">
          <AIInlineEdit title="Rewrite selection" paragraphs={[acceptedText || editableText]} selectFirstParagraph
            rewrite={(text, instruction, attempt, signal) => runPrompt(
              `Rewrite the attached selection. Return only the revised text, preserving its format. ${attempt > 1 ? "Try a different rewrite. " : ""}Instruction: ${instruction}`,
              [{ type: "text", name: "Selected text", content: text }], signal,
            )}
            onChange={(paragraphs) => setAcceptedText(paragraphs.join("\n\n"))} />
          {acceptedText && <Button type="button" size="xs" variant="outline"
            onClick={() => void navigator.clipboard.writeText(acceptedText)}>Copy rewrite</Button>}
        </div>
      ) : <>
      {exchanges.length > 0 && (
        <div aria-live="polite" className="max-h-[28vh] space-y-2 overflow-auto text-sm">
          {exchanges.map(({ question, reply }, index) => (
            <div key={index} className="space-y-1.5">
              <p className="whitespace-pre-wrap break-words font-medium">{question}</p>
              {reply && <MarkdownMessage content={reply} workspaceId={workspaceId} className="text-sm" />}
            </div>
          ))}
          {busy && <p className="text-xs text-muted-foreground" role="status">Replying…</p>}
          <div ref={end} />
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {floating ? (busy
        ? <div className="flex justify-end"><Button type="button" size="icon-sm" aria-label="Stop inline reply" onClick={stop}><Square className="size-3" /></Button></div>
        : <AIInlinePrompt label="Inline question" placeholder={catalog.defaultSource ? "Ask about these lines…" : "Set up an agent to ask a question"}
            actionLabel="Send inline question" inputRef={popupInput} value={question} onChange={setQuestion}
            onSubmit={() => void ask()} disabled={!catalog.defaultSource} />
      ) : <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
        <PersistentTextarea inputRef={input} preference="inline-question.height" aria-label="Inline question" value={question} onChange={(event) => setQuestion(event.target.value)}
          placeholder={catalog.defaultSource ? "Ask a question…" : "Set up an agent to ask a question"}
          maxLength={2000} disabled={busy || !catalog.defaultSource} className="min-h-8 resize-y text-xs"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void ask();
            }
          }} />
        {busy
          ? <Button type="button" size="icon-sm" aria-label="Stop inline reply" onClick={stop}><Square className="size-3" /></Button>
          : <Button type="submit" size="icon-sm" aria-label="Send inline question" disabled={!question.trim() || !catalog.defaultSource}><ArrowUp /></Button>}
      </form>}
      </>}
    </section>
  );
}
