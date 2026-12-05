import { useEffect, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  ChevronRight,
  Database,
  GitBranch,
  ShieldCheck,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { approvalCommandName } from "@/lib/approval-command";
import type { ApprovalRecord } from "@/lib/backend/agents";
import { codeGraphStatus, type CodeGraphStatus } from "@/lib/backend/code-graph";
import { startWorkspaceWatch, stopWorkspaceWatch } from "@/lib/backend/files";
import {
  gitDiff,
  gitSummary,
  type DiffKind,
  type GitChange,
  type GitDiff,
  type GitSummary,
} from "@/lib/backend/git";
import type { Workspace } from "@/lib/backend/workspaces";
import { PersistentDetails } from "@/components/ui/persistent-details";
import { useLayoutPreference } from "@/hooks/use-layout-preference";
import { findProjectPaths, type ProjectPathResults } from "@/lib/project-references";

interface ChatDetailsProps {
  workspace: Workspace;
  sessionId: string | null;
  codeGraphEnabled: boolean;
  pendingCount: number;
  approvals: ApprovalRecord[];
}

const summaryClass =
  "cursor-pointer list-none rounded-md focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden";
const rowClass =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";

function permissionLabel({ title, target }: ApprovalRecord) {
  if (target.startsWith("mcp:ela:")) return title.replace(/^Ela \/ /, "Workspace tools / ");
  const firstLine = target.split(/\r?\n/, 1)[0]?.trim();
  if (!firstLine) return title;
  if (title === "Edit files" || title === "Read files") {
    return firstLine.split(/[\\/]/).pop() || title;
  }
  if (title !== "Run a command") return title;
  return approvalCommandName(firstLine) ?? title;
}

function CardSummary({
  icon: Icon,
  title,
  subtitle,
  count,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  count?: ReactNode;
}) {
  return (
    <summary className={summaryClass}>
      <span className="block px-1.5 pb-1 text-[11px] leading-3 text-muted-foreground">
        {title}
      </span>
      <span className="flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-accent/35">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{subtitle}</span>
        {count}
        <ChevronRight
          className="size-3 shrink-0 text-muted-foreground group-open:rotate-90"
          aria-hidden="true"
        />
      </span>
    </summary>
  );
}

function LineTotals({
  added,
  removed,
  partial = false,
}: {
  added: number;
  removed: number;
  partial?: boolean;
}) {
  return (
    <span
      className="flex shrink-0 gap-1.5 font-mono tabular-nums"
      title={partial ? "Partial line totals" : "Lines added and removed"}
    >
      {partial && <span className="text-muted-foreground">~</span>}
      <span className="text-green-700 dark:text-green-400">+{added}</span>
      <span className="text-red-700 dark:text-red-400">−{removed}</span>
    </span>
  );
}

function workspaceFilePath(root: string, path: string) {
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${path.replace(/\//g, separator)}`;
}

function ChangeDiff({
  workspaceId,
  change,
}: {
  workspaceId: string;
  change: GitChange;
}) {
  const [diffs, setDiffs] = useState<
    { kind: DiffKind; diff: GitDiff }[] | null
  >(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    const kinds: DiffKind[] = [];
    if (change.index === "?") kinds.push("untracked");
    else {
      if (change.index !== " ") kinds.push("staged");
      if (change.worktree !== " ") kinds.push("worktree");
    }
    void Promise.all(
      kinds.map(async (kind) => ({
        kind,
        diff: await gitDiff(workspaceId, kind, change.path, change.originalPath),
      })),
    )
      .then((next) => {
        if (active) setDiffs(next);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [workspaceId, change]);

  if (error)
    return (
      <p className="px-2 py-2 text-destructive">Could not load this diff.</p>
    );
  if (!diffs)
    return <p className="px-2 py-2 text-muted-foreground">Loading diff…</p>;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 pb-2">
      {diffs.map(({ kind, diff }) => (
        <div key={kind} className="min-w-0">
          {diffs.length > 1 && (
            <p className="px-2 pb-1 text-muted-foreground">
              {kind === "staged" ? "Staged" : "Unstaged"}
            </p>
          )}
          <pre
            tabIndex={0}
            className="max-h-52 overflow-auto rounded-md bg-background/70 px-2 py-1.5 font-mono text-[11px]"
          >
            {diff.text
              .slice(0, 80_000)
              .split(/(?<=\n)/)
              .map((line, index) => (
                <span
                  key={index}
                  className={
                    line.startsWith("+")
                      ? "text-green-700 dark:text-green-400"
                      : line.startsWith("-")
                        ? "text-red-700 dark:text-red-400"
                        : undefined
                  }
                >
                  {line}
                </span>
              ))}
            {!diff.text && "No line changes."}
          </pre>
          {(diff.truncated || diff.text.length > 80_000) && (
            <p className="px-2 pt-1 text-muted-foreground">
              Diff preview truncated.
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export function ChatDetails({
  workspace,
  sessionId,
  codeGraphEnabled,
  pendingCount,
  approvals,
}: ChatDetailsProps) {
  const [changes, setChanges] = useState<GitSummary | null>(null);
  const [gitError, setGitError] = useState("");
  const layoutKey = `chat-details.${workspace.id}.${sessionId ?? "draft"}`;
  const [selectedPath, setSelectedPath] = useLayoutPreference(`${layoutKey}.diff`);
  const [indexState, setIndexState] = useState<{ workspaceId: string; result: ProjectPathResults | null }>();
  const [codeState, setCodeState] = useState<{ workspaceId: string; status: CodeGraphStatus }>();
  const code = codeState?.workspaceId === workspace.id ? codeState.status : undefined;

  useEffect(() => {
    if (!isTauri() || !codeGraphEnabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const status = await codeGraphStatus(workspace.id).catch(() => undefined);
      if (!active) return;
      if (status) setCodeState({ workspaceId: workspace.id, status });
      timer = setTimeout(refresh, status?.building ? 300 : 1500);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [codeGraphEnabled, workspace.id]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const result = await findProjectPaths(workspace.id, "", 0).catch(() => null);
      if (!active) return;
      setIndexState({ workspaceId: workspace.id, result });
      timer = setTimeout(refresh, result?.indexing ? 200 : 800);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [workspace.id]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let watchId: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void gitSummary(workspace.id)
        .then((summary) => {
          if (!active || current !== request) return;
          setChanges(summary);
          setGitError("");
        })
        .catch((error) => {
          if (!active || current !== request) return;
          setChanges(null);
          setGitError(
            error?.code === "invalidInput"
              ? "No Git repository"
              : "Could not load changes",
          );
        });
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 320);
    };
    refresh();
    window.addEventListener("focus", schedule);
    void startWorkspaceWatch(workspace.id, (event) => {
      if (active && event.type === "changed") schedule();
    })
      .then((id) => {
        if (active) watchId = id;
        else void stopWorkspaceWatch(id).catch(() => {});
      })
      .catch(() => {});
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", schedule);
      if (watchId) void stopWorkspaceWatch(watchId).catch(() => {});
    };
  }, [workspace.id]);

  const allowedCount = approvals.filter((approval) => approval.allowed).length;
  const index = indexState?.workspaceId === workspace.id ? indexState.result : undefined;
  const indexSubtitle = index === null ? "Unavailable"
    : !index || index.indexing ? index?.progress == null ? "Discovering files" : "Updating paths"
      : index.partial ? "Some paths unavailable" : index.watching ? "Watching for changes" : "Watch unavailable";
  const selectedChange = changes?.changes.find(
    (change) => change.path === selectedPath,
  );

  return (
    <section
      aria-label="Chat details"
      className="w-full min-w-0 overflow-hidden rounded-2xl border border-border/70 bg-card p-2 text-xs text-card-foreground"
    >
      <PersistentDetails preference={`${layoutKey}.changes`} className="group min-w-0">
        <CardSummary
          icon={GitBranch}
          title="Changes"
          subtitle={
            changes
              ? `${workspace.name} · ${changes.branch}`
              : gitError || (isTauri() ? "Loading…" : workspace.name)
          }
          count={
            changes && (
              <LineTotals
                added={changes.added}
                removed={changes.removed}
                partial={changes.partial}
              />
            )
          }
        />
        <div className="max-h-60 overflow-y-auto">
          {changes?.changes.length ? (
            changes.changes.map((change) => (
              <div key={change.path}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-expanded={selectedPath === change.path}
                      className={rowClass}
                      onClick={() =>
                        setSelectedPath(
                          selectedPath === change.path ? null : change.path,
                        )
                      }
                    >
                      <span
                        className="w-5 shrink-0 font-mono text-muted-foreground"
                        title="Git status"
                      >
                        {`${change.index}${change.worktree}`.trim()}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono">
                        {change.path.split("/").pop()}
                      </span>
                      {change.lines?.binary ? (
                        <span className="shrink-0 text-muted-foreground">
                          Binary
                        </span>
                      ) : change.lines ? (
                        <LineTotals
                          added={change.lines.added}
                          removed={change.lines.removed}
                        />
                      ) : (
                        <span
                          className="text-muted-foreground"
                          aria-label="Line counts unavailable"
                        >
                          —
                        </span>
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="left"
                    sideOffset={6}
                    className="break-all font-mono"
                  >
                    {workspaceFilePath(workspace.path, change.path)}
                  </TooltipContent>
                </Tooltip>
                {selectedChange === change && (
                  <ChangeDiff
                    key={change.path}
                    workspaceId={workspace.id}
                    change={change}
                  />
                )}
              </div>
            ))
          ) : (
            <p className="px-2 py-2 text-muted-foreground">
              {changes
                ? "Working tree is clean."
                : gitError || "No changes available."}
            </p>
          )}
        </div>
      </PersistentDetails>

      <div className="mt-1.5 min-w-0 border-t border-border/70 pt-1.5" aria-label="Workspace indexing">
        <span className="block px-1.5 pb-1 text-[11px] leading-3 text-muted-foreground">Indexing</span>
        <div className="flex h-6 items-center gap-1.5 px-1.5">
          <Database aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{indexSubtitle}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground" role="progressbar"
            aria-label="Workspace indexing progress" aria-valuenow={index?.progress ?? undefined}
            title={index ? `${index.indexedCount.toLocaleString()} indexed paths` : undefined}>
            {index?.progress == null ? "—" : `${index.progress}%`}
          </span>
        </div>
      </div>

      {codeGraphEnabled && code && (
        <div className="mt-1.5 border-t border-border/70 pt-1.5" aria-label="Code graph">
          <span className="block px-1.5 pb-1 text-[11px] leading-3 text-muted-foreground">Code graph</span>
          <div className="flex h-6 items-center gap-1.5 px-1.5 text-muted-foreground">
            <Database aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{code.building ? "Building…" : code.partial ? "Partial graph" : code.watching ? "Live" : "Ready"}</span>
            <span className="shrink-0 tabular-nums" role="progressbar" aria-label="Code graph progress"
              aria-valuenow={code.progress ?? undefined} title={`${code.fileCount.toLocaleString()} files`}>
              {code.progress == null ? "—" : `${code.progress}%`}
            </span>
          </div>
        </div>
      )}
      <PersistentDetails preference={`${layoutKey}.permissions`} className="group mt-1.5 min-w-0 border-t border-border/70 pt-1.5">
        <CardSummary
          icon={ShieldCheck}
          title="Permissions"
          subtitle="This chat"
          count={
            pendingCount > 0 ? (
              <span
                className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
                role="status"
              >
                {pendingCount} pending
              </span>
            ) : (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {allowedCount} allowed
              </span>
            )
          }
        />
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {approvals.length === 0 && (
            <p className="px-2 py-2 text-muted-foreground">
              No permission decisions in this chat.
            </p>
          )}
          {[...approvals].reverse().map((approval) => {
            const Icon =
              approval.title === "Run a command" ? SquareTerminal : ShieldCheck;
            return (
              <Tooltip key={approval.id}>
                <TooltipTrigger asChild>
                  <div className={rowClass} tabIndex={0}>
                    <span className="w-5 shrink-0 text-muted-foreground">
                      <Icon className="size-3.5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {permissionLabel(approval)}
                    </span>
                    <span
                      className={
                        approval.allowed
                          ? "shrink-0 text-green-700 dark:text-green-400"
                          : "shrink-0 text-red-700 dark:text-red-400"
                      }
                    >
                      {approval.allowed ? "Allowed" : "Denied"}
                    </span>
                  </div>
                </TooltipTrigger>
                <TooltipContent
                  side="left"
                  sideOffset={6}
                  className="max-h-[min(24rem,65vh)] max-w-[min(32rem,85vw)] overflow-auto"
                >
                  <div className="min-w-0">
                    <pre className="whitespace-pre-wrap break-all font-mono">
                      {approval.target.startsWith("mcp:ela:")
                        ? `Workspace tools / ${approval.target.slice("mcp:ela:".length)}`
                        : approval.target || approval.title}
                    </pre>
                    <p className="mt-1 opacity-75">
                      {approval.automatic
                        ? "Decided by permission policy"
                        : "Decided in chat"}
                    </p>
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </PersistentDetails>
    </section>
  );
}
