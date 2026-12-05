import { useState } from "react";
import { Brain, ChevronRight, LibraryBig, Network, NotebookText, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useProjectExpansion } from "@/hooks/use-layout-preference";
import type { MemoryScope } from "@/lib/backend/memory";
import type { Workspace } from "@/lib/backend/workspaces";
import { cn } from "@/lib/utils";

export type ProjectKnowledgeView = "notes" | "code";

interface KnowledgePanelProps {
  workspaces: Workspace[];
  globalEnabled: boolean;
  projectEnabled: boolean;
  activeScope: MemoryScope;
  projectView: ProjectKnowledgeView;
  onSelectScope: (scope: MemoryScope, view?: ProjectKnowledgeView) => void;
  onClearProject: (workspaceId: string) => Promise<void>;
}

export function KnowledgePanel({
  workspaces,
  globalEnabled,
  projectEnabled,
  activeScope,
  projectView,
  onSelectScope,
  onClearProject,
}: KnowledgePanelProps) {
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const { isExpanded, setExpanded } = useProjectExpansion("knowledge");

  async function clearProjectKnowledge() {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    try {
      await onClearProject(deleteTarget.id);
      setDeleteTarget(null);
      toast.success(`${deleteTarget.name} notes cleared.`);
    } catch (cause) {
      toast.error("Could not clear project notes.", {
        description:
          cause instanceof Error ? cause.message : "The graph was not changed.",
      });
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-2 pb-4">
        {globalEnabled && <section className="space-y-1">
          <p className="px-2 text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">
            Personal memory
          </p>
          <button
            type="button"
            aria-pressed={activeScope.type === "global"}
            onClick={() => onSelectScope({ type: "global" })}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
              activeScope.type === "global"
                ? "bg-accent/70 text-foreground"
                : "text-foreground/75 hover:bg-accent/45 hover:text-foreground",
            )}
          >
            <Brain className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">Global</span>
          </button>
        </section>}

        {projectEnabled && <section className="min-h-0 space-y-1">
          <div className="flex items-center justify-between px-2">
            <p className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">
              Projects
            </p>
            <span className="font-mono text-[10px] text-muted-foreground">
              {workspaces.length.toString().padStart(2, "0")}
            </span>
          </div>

          {workspaces.length === 0 ? (
            <p className="px-2 py-2 text-xs leading-relaxed text-muted-foreground">
              No projects yet. Import a folder to give it its own knowledge graph.
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {workspaces.map((workspace) => {
                const selected =
                  activeScope.type === "workspace" &&
                  activeScope.workspaceId === workspace.id;
                const expanded = isExpanded(workspace.id, selected);
                return (
                  <div key={workspace.id}>
                    <div className="group flex h-8 items-center gap-1 rounded-md pr-1 text-foreground/75 hover:bg-accent/45 hover:text-foreground">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(workspace.id, !expanded)}
                        className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left"
                      >
                        <ChevronRight className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-90")} aria-hidden />
                        <LibraryBig
                          className="size-4 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-medium">
                          {workspace.name}
                        </span>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Clear ${workspace.name} notes`}
                        title={`Clear ${workspace.name} notes`}
                        onClick={() => setDeleteTarget(workspace)}
                        className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                    {expanded && <div role="group" aria-label={`${workspace.name} knowledge`}
                      className="ml-4 flex flex-col gap-0.5 border-l border-border/70 pl-2">
                      {([
                        ["notes", "Notes", NotebookText],
                        ["code", "Code graph", Network],
                      ] as const).map(([view, label, Icon]) => (
                        <button key={view} type="button" aria-current={selected && projectView === view ? "page" : undefined}
                          onClick={() => onSelectScope({ type: "workspace", workspaceId: workspace.id }, view)}
                          className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent/45",
                            selected && projectView === view ? "bg-accent/70 text-foreground" : "text-muted-foreground")}>
                          <Icon className="size-3.5 shrink-0" aria-hidden />
                          {label}
                        </button>
                      ))}
                    </div>}
                  </div>
                );
              })}
            </div>
          )}
        </section>}
      </div>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Clear {deleteTarget?.name} notes?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the project’s saved facts and
              relationships. The workspace and its files will not be changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Keep knowledge</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={isDeleting}
              onClick={() => void clearProjectKnowledge()}
            >
              {isDeleting ? "Clearing…" : "Clear notes"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
