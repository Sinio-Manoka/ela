import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readLayoutPreference, useLayoutNumber, useLayoutPreference } from "@/hooks/use-layout-preference";
import { ArrowUp, Check, GitBranch, MessageSquare, Minus, Plus, RefreshCw, Sparkles, Square } from "lucide-react";
import { Popover } from "radix-ui";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { PersistentTextarea } from "@/components/ui/persistent-textarea";
import { InlineQuestion } from "@/components/chat/InlineQuestion";
import { backendMessage, type AgentCatalog } from "@/lib/agent-catalog";
import {
  answerAgentApproval, cancelAgentTurn, createSession, getSessionHistory, sendAgentPrompt,
} from "@/lib/backend/agents";
import { startWorkspaceWatch, stopWorkspaceWatch } from "@/lib/backend/files";
import {
  commitGitChanges, gitCommitContext, gitDiff, gitPushTarget, gitSummary, pushGitBranch, setGitStaged, stageAllGitChanges,
  type DiffKind, type GitDiff, type GitPushTarget, type GitSummary,
} from "@/lib/backend/git";
import type { Workspace } from "@/lib/backend/workspaces";
import { loadChatProviderModel } from "@/lib/chat-drafts";
import { useIconPack } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";
import commitInstructions from "../../../prompts/commit-message.md?raw";

const DIFF_LIMIT = 2500;
const AI_CONTEXT_LIMIT = 24_000;

type SummaryChange = GitSummary["changes"][number];
type Entry = { change: SummaryChange; kind: DiffKind };
type DiffRow = { text: string; oldLine?: number; newLine?: number };
type DiffComment = { id: string; text: string; firstLine: string; lastLine: string; location: string };

function diffLineKey(row: DiffRow) {
  return JSON.stringify([row.oldLine, row.newLine, row.text]);
}

function readComments(stored: string | null): DiffComment[] {
  try {
    const items: unknown = JSON.parse(stored ?? "[]");
    if (Array.isArray(items)) {
      return items.filter((item): item is DiffComment => item && typeof item.id === "string" &&
        typeof item.text === "string" && typeof item.firstLine === "string" &&
        typeof item.lastLine === "string" && typeof item.location === "string");
    }
  } catch {
    // An unreadable thread should not prevent opening the diff.
  }
  return [];
}

function readGit<T>(request: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Git is taking too long to respond. Try Refresh.")), 12_000);
    void request.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function entryKey({ change, kind }: Entry) {
  return `${kind}:${change.path}`;
}

function entries(summary: GitSummary | null) {
  const staged: Entry[] = [];
  const unstaged: Entry[] = [];
  for (const change of summary?.changes ?? []) {
    if (change.index === "?") unstaged.push({ change, kind: "untracked" });
    else {
      if (change.index !== " ") staged.push({ change, kind: "staged" });
      if (change.worktree !== " ") unstaged.push({ change, kind: "worktree" });
    }
  }
  return { staged, unstaged };
}

type GitTotals = Pick<GitSummary, "added" | "removed" | "partial">;

export function SourceControlProjects({ workspaces, selected, activeTotals, onSelect }: {
  workspaces: Workspace[];
  selected: string | null;
  activeTotals?: GitTotals;
  onSelect: (id: string) => void;
}) {
  const { pack } = useIconPack();
  const ProjectIcon = pack.icons.git;
  const [totals, setTotals] = useState<Record<string, GitTotals>>({});
  useEffect(() => {
    let active = true;
    const refresh = () => {
      for (const workspace of workspaces) {
        if (workspace.id === selected) continue;
        void readGit(gitSummary(workspace.id)).then(({ added, removed, partial }) => {
          if (active) setTotals((previous) => ({ ...previous, [workspace.id]: { added, removed, partial } }));
        }).catch(() => undefined);
      }
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [workspaces, selected]);
  return (
    <nav aria-label="Source control projects" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pt-2">
      {workspaces.map((workspace) => {
        const counts = (workspace.id === selected ? activeTotals : undefined) ?? totals[workspace.id];
        return (
        <button key={workspace.id} type="button" aria-pressed={workspace.id === selected}
          onClick={() => onSelect(workspace.id)} title={workspace.path}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent/70 aria-pressed:text-foreground">
          <ProjectIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
          {counts && <span className="flex shrink-0 gap-1.5 font-mono text-[10px] tabular-nums"
            title={counts.partial ? "Partial line totals" : undefined}
            aria-label={`${counts.added} additions, ${counts.removed} deletions${counts.partial ? " (partial)" : ""}`}>
            <span className="text-green-700 dark:text-green-400">+{counts.added.toLocaleString()}</span>
            <span className="text-red-700 dark:text-red-400">−{counts.removed.toLocaleString()}</span>
          </span>}
        </button>
        );
      })}
      {!workspaces.length && <p className="px-2 py-2 text-xs text-muted-foreground">No projects yet.</p>}
    </nav>
  );
}

export function SourceControlView({ workspace, catalog, onSummary, onSessionsChanged }: {
  workspace: Workspace;
  catalog: AgentCatalog;
  onSummary: (id: string, summary: GitTotals) => void;
  onSessionsChanged: (workspaceId: string) => Promise<void>;
}) {
  const [summary, setSummary] = useState<GitSummary | null>(null);
  const [target, setTarget] = useState<GitPushTarget | null>(null);
  const [targetError, setTargetError] = useState("");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(true);
  const [diffVersion, refreshDiff] = useState(0);
  const request = useRef(0);
  const [selectedKey, setSelectedKey] = useLayoutPreference(`git.${workspace.id}.diff`);
  const [commitDraft, setMessage] = useLayoutPreference(`git.${workspace.id}.commit-draft`);
  const message = commitDraft ?? "";
  const [busy, setBusy] = useState<"commit" | "push" | "stage" | "generate" | null>(null);
  const operation = useRef(false);
  const generation = useRef<{ abort: AbortController; sessionId?: string } | null>(null);

  const refreshingRequest = useRef(false);
  const refresh = useCallback(async (foreground = false) => {
    if (refreshingRequest.current && !foreground) return;
    const version = ++request.current;
    refreshingRequest.current = true;
    if (foreground) setRefreshing(true);
    const status = readGit(gitSummary(workspace.id)).then((value) => {
      if (version !== request.current) return;
      setSummary(value);
      onSummary(workspace.id, { added: value.added, removed: value.removed, partial: value.partial });
      setError("");
      refreshDiff((value) => value + 1);
    }).catch((cause) => {
      if (version === request.current) setError(backendMessage(cause, "Could not read the repository."));
    });
    const pushTarget = readGit(gitPushTarget(workspace.id)).then((value) => {
      if (version === request.current) {
        setTarget(value);
        setTargetError("");
      }
    }).catch((cause) => {
      if (version === request.current) {
        setTarget(null);
        setTargetError(backendMessage(cause, "Could not read the push destination."));
      }
    });
    await Promise.all([status, pushTarget]);
    if (version !== request.current) return;
    refreshingRequest.current = false;
    setRefreshing(false);
  }, [workspace.id, onSummary]);

  useEffect(() => {
    void refresh();
    const focus = () => { if (!operation.current) void refresh(); };
    let active = true;
    let watchId: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    void startWorkspaceWatch(workspace.id, (event) => {
      if (!active || event.type !== "changed") return;
      clearTimeout(timer);
      timer = setTimeout(focus, 180);
    }).then((id) => {
      if (active) watchId = id;
      else void stopWorkspaceWatch(id).catch(() => undefined);
    }).catch(() => undefined);
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      request.current++;
      refreshingRequest.current = false;
      clearTimeout(timer);
      window.removeEventListener("focus", focus);
      if (watchId) void stopWorkspaceWatch(watchId).catch(() => undefined);
      const current = generation.current;
      current?.abort.abort();
      if (current?.sessionId) void cancelAgentTurn(current.sessionId).catch(() => undefined);
    };
  }, [refresh, workspace.id]);

  const { staged, unstaged } = entries(summary);
  const selected = [...unstaged, ...staged].find((item) => entryKey(item) === selectedKey) ?? unstaged[0] ?? staged[0];

  async function mutate(kind: "commit" | "push" | "stage", action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(kind);
    try {
      await action();
    } catch (cause) {
      toast.error(backendMessage(cause, "Git could not complete the action."));
    } finally {
      await refresh(true);
      operation.current = false;
      setBusy(null);
    }
  }

  async function generateMessage() {
    const source = catalog.defaultSource;
    if (!source || operation.current || (!staged.length && !unstaged.length)) return;
    operation.current = true;
    setBusy("generate");
    const active: NonNullable<typeof generation.current> = { abort: new AbortController() };
    generation.current = active;
    try {
      const context = await readGit(gitCommitContext(workspace.id));
      if (active.abort.signal.aborted) return;
      const model = catalog.defaultModelId ?? (source.profile?.kind === "openCodeCatalog"
        ? loadChatProviderModel(source.profile.id, source.profile.model) : undefined);
      const chat = await createSession(workspace.id, source.runtime, "Draft commit message", source.profile?.id, model);
      active.sessionId = chat.id;
      if (active.abort.signal.aborted) return;
      let turnId: string | undefined;
      let streamed = "";
      const result = await sendAgentPrompt(chat.id, {
        text: `${commitInstructions.trim()}\n\nGit changes (JSON):\n${JSON.stringify(context)}`,
        readOnlyWorkspace: true,
        includeGlobalMemory: false,
        includeWorkspaceMemory: false,
      }, (event) => {
        if (event.type === "approval") void answerAgentApproval(chat.id, event.approvalId, "deny").catch(() => undefined);
        if (event.type === "started") {
          turnId = event.turnId;
          if (active.abort.signal.aborted) void cancelAgentTurn(chat.id).catch(() => undefined);
        }
        if (event.type === "text") streamed += event.delta;
      });
      if (active.abort.signal.aborted) return;
      if (result !== "completed") throw new Error("The agent could not draft a commit message.");
      const [history, latest] = await Promise.all([getSessionHistory(chat.id).catch(() => []), readGit(gitCommitContext(workspace.id))]);
      if (active.abort.signal.aborted) return;
      if (JSON.stringify(context) !== JSON.stringify(latest)) {
        throw new Error("Git changes changed during generation. Generate a new commit message.");
      }
      const draft = (history.find((item) => item.role === "assistant" && item.turnId === turnId)?.text.trim() || streamed.trim())
        .replace(/^```[^\n]*\n([\s\S]+)\n```$/, "$1").trim();
      if (!draft) throw new Error("The agent returned an empty commit message.");
      setMessage(draft.slice(0, 8192));
    } catch (cause) {
      if (!active.abort.signal.aborted) toast.error(backendMessage(cause, "Could not generate a commit message."));
    } finally {
      if (active.sessionId) void onSessionsChanged(workspace.id).catch(() => undefined);
      generation.current = null;
      operation.current = false;
      setBusy(null);
    }
  }

  function stopGenerating() {
    const active = generation.current;
    if (!active) return;
    active.abort.abort();
    if (active.sessionId) void cancelAgentTurn(active.sessionId).catch(() => undefined);
  }

  function stage(entry: Entry, staged: boolean) {
    void mutate("stage", async () => {
      const { path, originalPath } = entry.change;
      const changes = await setGitStaged(workspace.id, originalPath && originalPath !== path ? [path, originalPath] : [path], staged);
      const kind = staged ? "staged" : changes.find((change) => change.path === path)?.index === "?" ? "untracked" : "worktree";
      setSelectedKey(`${kind}:${path}`);
    });
  }

  const destination = target ? `${target.remote}/${target.remoteBranch}` : "";
  const upToDate = target?.ahead === 0;
  const pushTitle = targetError || (!target ? (refreshing ? "Checking push destination…" : "Configure an upstream or Git remote to push")
    : target.hasCommits === false ? "Create a commit before pushing"
    : upToDate ? (target.behind ? `${target.behind} behind ${destination}` : `No local commits ahead of ${destination}`)
    : `Push to ${destination}`);
  return (
    <section aria-label={`${workspace.name} source control`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <h1 className="truncate font-medium">{workspace.name}</h1>
          {summary?.branch && <span className="truncate text-xs text-muted-foreground">· {summary.branch}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Refresh changes" title="Refresh changes"
            disabled={Boolean(busy) || refreshing} onClick={() => void refresh(true)}>
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
          </Button>
          <span title={pushTitle}>
          <Button type="button" size="sm" variant="outline" disabled={!target || target.hasCommits === false || upToDate || Boolean(busy)}
            aria-description={pushTitle}
            onClick={() => target && void mutate("push", async () => {
              await pushGitBranch(workspace.id, target);
              toast.success(`Pushed to ${target.remote}/${target.remoteBranch}.`);
            })}>
            <ArrowUp className="size-3.5" />
            {busy === "push" ? "Pushing…" : upToDate ? (target?.behind ? `${target.behind} behind` : "Up to date")
              : targetError ? "Push unavailable"
              : target?.hasCommits === false ? "Create a commit"
              : target ? `Push to ${destination}${target.ahead ? ` · ${target.ahead}` : ""}` : "Push"}
          </Button>
          </span>
        </div>
      </header>
      {error && <p role="alert" className={cn("px-4 py-2 text-xs text-muted-foreground", !summary && "m-auto")}>{error}</p>}
      {(!error || summary) && (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(11rem,16rem)_minmax(0,1fr)]">
          <aside aria-label="Changed files" className="flex min-h-0 min-w-0 flex-col border-r border-border">
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              <ChangeGroup label="Staged changes" items={staged} selected={selected} disabled={Boolean(busy)} onSelect={setSelectedKey} onStage={stage} />
              <ChangeGroup label="Changes" items={unstaged} selected={selected} disabled={Boolean(busy)} onSelect={setSelectedKey} onStage={stage}
                onStageAll={() => void mutate("stage", async () => {
                  await stageAllGitChanges(workspace.id);
                  if (selected) setSelectedKey(`staged:${selected.change.path}`);
                })} />
            </div>
            <form className="space-y-2 border-t border-border p-2" onSubmit={(event) => {
              event.preventDefault();
              if (!message.trim() || !staged.length) return;
              void mutate("commit", async () => {
                const commit = await commitGitChanges(workspace.id, message);
                setMessage("");
                toast.success(`Created commit ${commit.id.slice(0, 7)}.`);
              });
            }}>
              <PersistentTextarea preference={`git.${workspace.id}.commit-height`} aria-label="Commit message" placeholder="Commit message" value={message} maxLength={8192}
                disabled={Boolean(busy)} onChange={(event) => setMessage(event.target.value)} className="min-h-18 resize-y text-xs" />
              <div className="flex flex-wrap justify-between gap-1">
                {busy === "generate" ? (
                  <Button type="button" size="xs" variant="ghost" onClick={stopGenerating}>
                    <Square /> Stop generation
                  </Button>
                ) : (
                <Button type="button" size="xs" variant="ghost" disabled={(!staged.length && !unstaged.length) || !catalog.defaultSource || Boolean(busy)}
                  title={catalog.defaultSource ? `Generate with ${catalog.defaultSource.name}` : "Configure an agent to generate a commit message"}
                  onClick={() => void generateMessage()}>
                  <Sparkles /> Generate with AI
                </Button>
                )}
                <Button type="submit" size="xs" disabled={!staged.length || !message.trim() || Boolean(busy)}>
                  <Check /> {busy === "commit" ? "Committing…" : "Commit"}
                </Button>
              </div>
            </form>
          </aside>
          {selected ? <ReviewDiff key={entryKey(selected)} entry={selected} workspaceId={workspace.id} version={diffVersion} catalog={catalog} onSessionsChanged={onSessionsChanged} /> : (
            <div role="status" className="m-auto p-4 text-sm text-muted-foreground">{refreshing ? "Reading changes…" : "No changes to review."}</div>
          )}
        </div>
      )}
    </section>
  );
}

function ChangeGroup({ label, items, selected, disabled, onSelect, onStage, onStageAll }: {
  label: string;
  items: Entry[];
  selected?: Entry;
  disabled: boolean;
  onSelect: (key: string) => void;
  onStage: (entry: Entry, staged: boolean) => void;
  onStageAll?: () => void;
}) {
  return (
    <section className="mb-3 space-y-1">
      <h2 className="flex items-center justify-between px-1.5 py-1 text-xs font-medium text-muted-foreground">
        {label}
        <span className="flex items-center gap-1.5">
          <span className="tabular-nums">{items.length}</span>
          {onStageAll && items.length > 0 && (
            <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={onStageAll}>
              <Plus /> Stage all
            </Button>
          )}
        </span>
      </h2>
      {items.map((entry) => {
        const { change, kind } = entry;
        const key = entryKey(entry);
        const Action = kind === "staged" ? Minus : Plus;
        const action = kind === "staged" ? "Unstage" : "Stage";
        const name = change.path.slice(change.path.lastIndexOf("/") + 1);
        return (
          <div key={key} className={cn("flex min-w-0 items-center gap-0.5 rounded-md pr-0.5 hover:bg-accent/50", selected && entryKey(selected) === key && "bg-accent/70")}>
            <button type="button" title={change.path} aria-pressed={Boolean(selected && entryKey(selected) === key)}
              className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-xs"
              onClick={() => onSelect(key)}>
              <span className="w-3 shrink-0 font-mono text-[10px] text-muted-foreground" aria-hidden="true">{kind === "staged" ? change.index : change.worktree}</span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {change.lines && !change.lines.binary && (
                <span className="shrink-0 font-mono text-[10px] tabular-nums">
                  {change.lines.added > 0 && <span className="text-green-700 dark:text-green-400">+{change.lines.added} </span>}
                  {change.lines.removed > 0 && <span className="text-red-700 dark:text-red-400">−{change.lines.removed}</span>}
                </span>
              )}
            </button>
            <Button type="button" variant="ghost" size="icon-xs" title={`${action} ${change.path}`}
              aria-label={`${action} ${change.path}`} disabled={disabled} onClick={() => onStage(entry, kind !== "staged")}>
              <Action className="size-3" />
            </Button>
          </div>
        );
      })}
    </section>
  );
}

function ReviewDiff({ entry, workspaceId, version, catalog, onSessionsChanged }: {
  entry: Entry;
  workspaceId: string;
  version: number;
  catalog: AgentCatalog;
  onSessionsChanged: (workspaceId: string) => Promise<void>;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const [diff, setDiff] = useState<GitDiff | null>(null);
  const [error, setError] = useState("");
  const [review, setReview] = useState<{
    excerpt: string; location: string; start: number; end: number;
    firstLine: string; lastLine: string; openComments?: boolean;
  } | null>(null);
  const [reviewVersion, setReviewVersion] = useState(0);
  const [lineLimit, setLineLimit] = useLayoutNumber(`git.${workspaceId}.lines.${entryKey(entry)}`, DIFF_LIMIT);
  const { path, originalPath } = entry.change;
  const commentKey = `git.${workspaceId}.comments.${path}`;
  const [storedComments, saveComments] = useLayoutPreference(commentKey);
  const comments = useMemo(() => readComments(storedComments), [storedComments]);
  useEffect(() => {
    let active = true;
    setError("");
    void readGit(gitDiff(workspaceId, entry.kind, path, originalPath)).then((value) => {
      if (active) setDiff(value);
    }).catch((cause) => {
      if (active) setError(backendMessage(cause, "Could not load the diff."));
    });
    return () => { active = false; };
  }, [workspaceId, entry.kind, path, originalPath, version]);

  const lines = diff?.text.split("\n") ?? [];
  const shown = lines.slice(0, lineLimit);
  let oldLine = 0;
  let newLine = 0;
  const rows: DiffRow[] = shown.map((text) => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      return { text };
    }
    if (!oldLine && !newLine) return { text };
    if (text.startsWith("+")) return { text, newLine: newLine++ };
    if (text.startsWith("-")) return { text, oldLine: oldLine++ };
    if (text.startsWith(" ")) return { text, oldLine: oldLine++, newLine: newLine++ };
    return { text };
  });
  const lineKeys = rows.map(diffLineKey);
  const visibleLineKeys = new Set(lineKeys);
  const commentsByLine = new Map<string, DiffComment[]>();
  const earlierComments: DiffComment[] = [];
  for (const comment of comments) {
    if (!visibleLineKeys.has(comment.lastLine)) {
      earlierComments.push(comment);
      continue;
    }
    const thread = commentsByLine.get(comment.lastLine) ?? [];
    thread.push(comment);
    commentsByLine.set(comment.lastLine, thread);
  }

  function readSelection() {
    const selection = window.getSelection();
    const element = pre.current;
    if (!element || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
    const selected = Array.from(element.querySelectorAll<HTMLElement>("[data-diff-code]"))
      .filter((code) => range.intersectsNode(code))
      .flatMap((code) => {
        const line = code.firstChild;
        if (!line || !range.intersectsNode(line)) return [];
        const start = range.startContainer === line ? range.startOffset : 0;
        const end = range.endContainer === line ? range.endOffset : line.textContent?.length;
        const text = line.textContent?.slice(start, end) ?? "";
        return text ? [{ text, index: Number(code.dataset.diffCode) }] : [];
      });
    const excerpt = selected.map(({ text }) => text).join("\n");
    if (!excerpt.trim()) return;
    const start = selected[0].index;
    const end = selected[selected.length - 1].index;
    const selectedRows = selected.map(({ index }) => rows[index]);
    const describe = (side: "oldLine" | "newLine", label: string) => {
      const numbers = selectedRows.flatMap((row) => row[side] ? [row[side]] : []);
      return numbers.length ? `${label} ${numbers[0]}${numbers.length > 1 ? `–${numbers[numbers.length - 1]}` : ""}` : "";
    };
    const location = [describe("oldLine", "Old lines"), describe("newLine", "New lines")].filter(Boolean).join(" · ");
    setReview({ excerpt, location, start, end, firstLine: lineKeys[start], lastLine: lineKeys[end] });
    setReviewVersion((value) => value + 1);
  }

  function openComments(index: number, comment: DiffComment) {
    const first = lineKeys.indexOf(comment.firstLine);
    const start = first >= 0 && first <= index ? first : index;
    setReview({
      excerpt: rows.slice(start, index + 1).map((row) => row.text).join("\n"),
      start, end: index, firstLine: lineKeys[start], lastLine: lineKeys[index],
      location: comment.location, openComments: true,
    });
    setReviewVersion((value) => value + 1);
  }

  return (
    <section aria-label="Diff" className="flex min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 title={path} className="min-w-0 truncate font-mono text-xs">{path}</h2>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {entry.kind === "staged" ? "Staged" : entry.kind === "untracked" ? "Untracked" : "Working tree"}
          </span>
        </div>
      </header>
      <Popover.Root open={review !== null} onOpenChange={(open) => { if (!open) setReview(null); }}>
      {error ? <p role="alert" className="p-3 text-xs text-destructive">{error}</p>
        : !diff?.text ? <p role="status" className="p-3 text-xs text-muted-foreground">{diff ? "No text diff." : "Loading diff…"}</p>
        : <pre ref={pre} tabIndex={0} aria-label="Selectable Git diff" onMouseUp={readSelection}
          aria-keyshortcuts="Control+i Meta+i" onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "i") {
              event.preventDefault();
              readSelection();
            }
          }}
          className="min-h-0 flex-1 select-text overflow-auto py-2 font-mono text-xs leading-5">
          {rows.map(({ text: line, oldLine, newLine }, index) => {
            const thread = commentsByLine.get(lineKeys[index]);
            const tone = line.startsWith("@@") ? "bg-muted text-muted-foreground"
              : line.startsWith("+") && !line.startsWith("+++") ? "bg-green-500/10 text-green-700 dark:text-green-300"
              : line.startsWith("-") && !line.startsWith("---") ? "bg-red-500/10 text-red-700 dark:text-red-300" : "";
            return <span key={index} data-diff-line={index} className={cn("relative flex min-w-max items-baseline pr-3", tone,
              review && index >= review.start && index <= review.end && "shadow-[inset_2px_0_var(--primary)]",
              review && index >= review.start && index <= review.end && !tone && "bg-accent/65")}>
              <span aria-hidden="true" className="inline-flex w-17 shrink-0 select-none justify-end gap-2 pr-2 text-right text-[10px] text-muted-foreground">
                <span className="w-6">{oldLine || ""}</span><span className="w-6">{newLine || ""}</span>
              </span>
              <span data-diff-code={index}>{line || " "}</span>
              {thread && <Button type="button" variant="ghost" size="icon-xs"
                aria-label={`View ${thread.length} ${thread.length === 1 ? "comment" : "comments"} on ${thread[0].location || "selected lines"}`}
                className="ml-1 size-4 shrink-0 self-center text-primary" onClick={() => openComments(index, thread[0])}>
                <MessageSquare />
              </Button>}
              {review?.end === index && <Popover.Anchor asChild><span aria-hidden="true" className="pointer-events-none absolute top-0 left-17 h-full w-px" /></Popover.Anchor>}
            </span>;
          })}
        </pre>}
      {review && <Popover.Portal>
        <Popover.Content aria-label="Ask about selected diff lines" align="start" side="bottom" sideOffset={5}
          collisionPadding={12} onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement === document.body) pre.current?.focus({ preventScroll: true });
          }}
          className="z-40 w-[min(26rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0">
          <InlineQuestion key={reviewVersion} floating label={`${path} · ${review.location || "Selected diff"}`}
            workspaceId={workspaceId} catalog={catalog} editableText={review.excerpt.slice(0, AI_CONTEXT_LIMIT)}
            onClose={() => setReview(null)} onSessionsChanged={(id) => id ? onSessionsChanged(id) : Promise.resolve()}
            commentThread={{
              items: commentsByLine.get(review.lastLine) ?? [],
              openByDefault: review.openComments ?? false,
              onPost: (text) => saveComments(JSON.stringify([
                ...readComments(readLayoutPreference(commentKey)),
                { id: crypto.randomUUID(), text, firstLine: review.firstLine, lastLine: review.lastLine, location: review.location },
              ])),
            }}
            getContext={async () => ({
              type: "text", name: "Git diff",
              content: `Project file: ${path}\nDiff: ${entry.kind}${review.location ? `\n${review.location}` : ""}\n\n${review.excerpt.slice(0, AI_CONTEXT_LIMIT)}${review.excerpt.length > AI_CONTEXT_LIMIT ? "\n[Diff excerpt truncated]" : ""}`,
            })} />
        </Popover.Content>
      </Popover.Portal>}
      </Popover.Root>
      {earlierComments.length > 0 && <details className="shrink-0 border-t border-border px-3 py-1.5 text-xs">
        <summary className="cursor-pointer">Comments outside this diff ({earlierComments.length})</summary>
        <ul className="mt-1 max-h-32 space-y-2 overflow-auto">
          {earlierComments.map((comment) => <li key={comment.id} className="whitespace-pre-wrap wrap-anywhere">
            {comment.location && <span className="block text-muted-foreground">{comment.location}</span>}
            {comment.text}
          </li>)}
        </ul>
      </details>}
      {diff && (lines.length > lineLimit || diff.truncated) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          <span>{lines.length > lineLimit ? `Showing ${lineLimit} of ${lines.length} lines` : "Git output exceeded the preview limit."}</span>
          {lines.length > lineLimit && <Button type="button" size="xs" variant="outline" onClick={() => setLineLimit(lineLimit + DIFF_LIMIT)}>Show more</Button>}
        </div>
      )}
    </section>
  );
}
