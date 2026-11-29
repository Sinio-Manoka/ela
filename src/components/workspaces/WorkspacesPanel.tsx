import { useState } from "react";
import { ChevronRight, Plus } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Session } from "@/lib/backend/agents";
import type { Workspace } from "@/lib/backend/workspaces";
import { useIconPack } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";

interface WorkspacesPanelProps {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  sessionsByWorkspace: Record<string, Session[]>;
  activeSessionId: string | null;
  unreadChats: ReadonlySet<string>;
  isImporting: boolean;
  onImportProject: () => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onRenameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  onArchiveWorkspace: (workspaceId: string) => Promise<void>;
  onCreateChat: (workspaceId: string) => Promise<void>;
  onSelectSession: (workspaceId: string, sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onDeleteSession: (workspaceId: string, sessionId: string) => Promise<void>;
}

type RenameTarget =
  | { kind: "workspace"; id: string; current: string }
  | { kind: "session"; id: string; current: string };

type DeleteTarget =
  | { kind: "workspace"; id: string; name: string }
  | { kind: "session"; workspaceId: string; id: string; title: string };

export function WorkspacesPanel({
  workspaces,
  activeWorkspaceId,
  sessionsByWorkspace,
  activeSessionId,
  unreadChats,
  isImporting,
  onImportProject,
  onSelectWorkspace,
  onRenameWorkspace,
  onArchiveWorkspace,
  onCreateChat,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
}: WorkspacesPanelProps) {
  const { pack } = useIconPack();
  const FolderIcon = pack.icons.folder;
  const FolderPlusIcon = pack.icons.folderPlus;
  const ChatIcon = pack.icons.chat;
  const ChatPlusIcon = pack.icons.chatPlus;
  const TrashIcon = pack.icons.trash;
  const PencilIcon = pack.icons.pencil;
  const ArchiveIcon = pack.icons.archive;

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [isSavingRename, setIsSavingRename] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  function isExpanded(id: string): boolean {
    if (id in expanded) return expanded[id];
    return id === activeWorkspaceId;
  }

  function toggleExpanded(id: string, open: boolean) {
    setExpanded((prev) => ({ ...prev, [id]: open }));
  }

  function openRename(target: RenameTarget) {
    setRenameTarget(target);
    setRenameValue(target.current);
  }

  async function submitRename(event: React.FormEvent) {
    event.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;
    setIsSavingRename(true);
    try {
      if (renameTarget.kind === "workspace") {
        await onRenameWorkspace(renameTarget.id, trimmed);
      } else {
        await onRenameSession(renameTarget.id, trimmed);
      }
      setRenameTarget(null);
    } finally {
      setIsSavingRename(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    try {
      if (deleteTarget.kind === "workspace") {
        await onArchiveWorkspace(deleteTarget.id);
      } else {
        await onDeleteSession(deleteTarget.workspaceId, deleteTarget.id);
      }
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col gap-2 overflow-y-auto pt-2 pb-4 select-none">
      {/* Quick actions */}
      <div className="flex flex-col gap-1">
        {activeWorkspaceId && (
          <button
            type="button"
            onClick={() => void onCreateChat(activeWorkspaceId)}
            className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs text-foreground/80 transition-colors hover:bg-accent/55 hover:text-foreground"
          >
            <ChatPlusIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">New chat</span>
          </button>
        )}

        <button
          type="button"
          onClick={onImportProject}
          disabled={isImporting}
          className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs text-foreground/80 transition-colors hover:bg-accent/55 hover:text-foreground disabled:opacity-60"
        >
          <FolderPlusIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {isImporting ? "Importing…" : "Import project"}
          </span>
        </button>
      </div>

      {/* Projects tree */}
      <div className="mt-1 flex flex-1 flex-col space-y-1">
        <div className="px-2 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">
          Projects
        </div>

        {workspaces.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-4 pb-8 text-center">
            <p className="text-xs leading-relaxed text-muted-foreground/80">
              No projects yet.
              <br />
              Import a folder to begin.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {workspaces.map((ws) => {
              const open = isExpanded(ws.id);
              const isActiveWs =
                ws.id === activeWorkspaceId && activeSessionId === null;
              const sessions = sessionsByWorkspace[ws.id] ?? [];

              return (
                <Collapsible
                  key={ws.id}
                  open={open}
                  onOpenChange={(next) => toggleExpanded(ws.id, next)}
                >
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <div
                        className={cn(
                          "group flex h-7 items-center gap-1 rounded-md px-1.5 transition-colors",
                          isActiveWs
                            ? "bg-accent/65 text-foreground"
                            : "text-foreground/80 hover:bg-accent/45 hover:text-foreground",
                        )}
                      >
                        <CollapsibleTrigger asChild>
                          <button
                            type="button"
                            aria-label={
                              open ? `Collapse ${ws.name}` : `Expand ${ws.name}`
                            }
                            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground"
                          >
                            <ChevronRight
                              className={cn(
                                "size-3 transition-transform duration-150",
                                open && "rotate-90",
                              )}
                            />
                          </button>
                        </CollapsibleTrigger>

                        <button
                          type="button"
                          onClick={() => {
                            onSelectWorkspace(ws.id);
                            if (!open) toggleExpanded(ws.id, true);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate text-xs font-medium">
                            {ws.name}
                          </span>
                        </button>

                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleExpanded(ws.id, true);
                                void onCreateChat(ws.id);
                              }}
                              aria-label={`New chat in ${ws.name}`}
                              className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100"
                            >
                              <Plus className="size-3" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="right">New chat</TooltipContent>
                        </Tooltip>
                      </div>
                    </ContextMenuTrigger>

                    <ContextMenuContent className="w-44">
                      <ContextMenuItem
                        onSelect={() => {
                          toggleExpanded(ws.id, true);
                          void onCreateChat(ws.id);
                        }}
                        className="gap-2 text-xs"
                      >
                        <ChatPlusIcon className="size-3.5" />
                        <span>New chat</span>
                      </ContextMenuItem>
                      <ContextMenuItem
                        onSelect={() =>
                          openRename({
                            kind: "workspace",
                            id: ws.id,
                            current: ws.name,
                          })
                        }
                        className="gap-2 text-xs"
                      >
                        <PencilIcon className="size-3.5" />
                        <span>Rename…</span>
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        variant="destructive"
                        onSelect={() =>
                          setDeleteTarget({
                            kind: "workspace",
                            id: ws.id,
                            name: ws.name,
                          })
                        }
                        className="gap-2 text-xs"
                      >
                        <ArchiveIcon className="size-3.5" />
                        <span>Remove project</span>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>

                  <CollapsibleContent>
                    <div className="mt-0.5 ml-3.5 flex flex-col gap-0.5">
                      {/* Pinned New chat row without a left guide line */}
                      <button
                        type="button"
                        onClick={() => void onCreateChat(ws.id)}
                        className="flex h-7 w-full items-center gap-1.5 rounded-md pl-2 pr-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/45 hover:text-foreground"
                      >
                        <ChatPlusIcon className="size-3.5 shrink-0" />
                        <span className="truncate">New chat</span>
                      </button>

                      {sessions.length > 0 && (
                        <div className="flex flex-col gap-0.5 border-l border-border/60 pl-2">
                          {sessions.map((session) => {
                            const isSelected = session.id === activeSessionId;
                            const unread = unreadChats.has(session.id);
                            return (
                              <ContextMenu key={session.id}>
                                <ContextMenuTrigger asChild>
                                  <div
                                    className={cn(
                                      "group/chat flex h-7 items-center gap-1 rounded-md px-1.5 transition-colors",
                                      isSelected
                                        ? "bg-accent/65 text-foreground"
                                        : "text-foreground/75 hover:bg-accent/40 hover:text-foreground",
                                    )}
                                  >
                                    <button
                                      type="button"
                                      aria-current={isSelected ? "true" : undefined}
                                      aria-description={unread ? "Unread reply" : undefined}
                                      onClick={() =>
                                        onSelectSession(ws.id, session.id)
                                      }
                                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                    >
                                      <ChatIcon className="size-3.5 shrink-0 opacity-65" />
                                      <span className="truncate text-xs">
                                        {session.title}
                                      </span>
                                      {unread && (
                                        <span
                                          aria-hidden="true"
                                          title="Unread reply"
                                          className="size-1.5 shrink-0 rounded-full bg-destructive"
                                        />
                                      )}
                                    </button>

                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            setDeleteTarget({
                                              kind: "session",
                                              workspaceId: ws.id,
                                              id: session.id,
                                              title: session.title,
                                            });
                                          }}
                                          aria-label={`Delete ${session.title}`}
                                          className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-all group-hover/chat:opacity-100 hover:bg-destructive/15 hover:text-destructive focus-visible:opacity-100"
                                        >
                                          <TrashIcon className="size-3.5" />
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="right">
                                        Delete chat
                                      </TooltipContent>
                                    </Tooltip>
                                  </div>
                                </ContextMenuTrigger>

                                <ContextMenuContent className="w-44">
                                  <ContextMenuItem
                                    onSelect={() =>
                                      openRename({
                                        kind: "session",
                                        id: session.id,
                                        current: session.title,
                                      })
                                    }
                                    className="gap-2 text-xs"
                                  >
                                    <PencilIcon className="size-3.5" />
                                    <span>Rename…</span>
                                  </ContextMenuItem>
                                  <ContextMenuSeparator />
                                  <ContextMenuItem
                                    variant="destructive"
                                    onSelect={() =>
                                      setDeleteTarget({
                                        kind: "session",
                                        workspaceId: ws.id,
                                        id: session.id,
                                        title: session.title,
                                      })
                                    }
                                    className="gap-2 text-xs"
                                  >
                                    <TrashIcon className="size-3.5" />
                                    <span>Delete chat</span>
                                  </ContextMenuItem>
                                </ContextMenuContent>
                              </ContextMenu>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </div>
        )}
      </div>

      {/* Rename dialog */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              Rename {renameTarget?.kind === "workspace" ? "project" : "chat"}
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => void submitRename(event)}
            className="space-y-4"
          >
            <Input
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              autoFocus
              placeholder="Enter a name…"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSavingRename || !renameValue.trim()}
              >
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirmation dialog for removing a project or deleting a chat */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget?.kind === "workspace"
                ? `Remove "${deleteTarget.name}"?`
                : deleteTarget?.kind === "session"
                  ? `Delete "${deleteTarget.title}"?`
                  : "Are you sure?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === "workspace"
                ? "Your files on disk won't be deleted."
                : "This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDeleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {isDeleting
                ? "Removing…"
                : deleteTarget?.kind === "workspace"
                  ? "Remove"
                  : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
