import { useEffect, useState, type ReactElement } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ChevronRight, Plus } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";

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
import { ChatActivityIndicator } from "@/components/chat/ChatActivityIndicator";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Session } from "@/lib/backend/agents";
import { searchStandaloneSessions } from "@/lib/backend/agents";
import { openWorkspaceFolder, type Workspace } from "@/lib/backend/workspaces";
import { useIconPack } from "@/lib/icon-packs";
import { cn } from "@/lib/utils";

interface WorkspacesPanelProps {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  sessionsByWorkspace: Record<string, Session[]>;
  standaloneSessions: Session[];
  activeSessionId: string | null;
  isStandaloneDraft: boolean;
  unreadChats: ReadonlySet<string>;
  generatingChats: ReadonlySet<string>;
  isImporting: boolean;
  onImportProject: () => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onRenameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  onArchiveWorkspace: (workspaceId: string) => Promise<void>;
  onCreateChat: (workspaceId: string) => Promise<void>;
  onCreateStandaloneChat: () => void;
  onSelectStandaloneSession: (sessionId: string) => void;
  onSelectSession: (workspaceId: string, sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onDeleteSession: (workspaceId: string | null, sessionId: string) => Promise<void>;
}

type RenameTarget =
  | { kind: "workspace"; id: string; current: string }
  | { kind: "session"; id: string; current: string };

type DeleteTarget =
  | { kind: "workspace"; id: string; name: string }
  | { kind: "session"; workspaceId: string | null; id: string; title: string };

function ChatTitle({ title }: { title: string }) {
  const reduceMotion = useReducedMotion();
  return (
    <span aria-hidden="true" className="min-w-0 overflow-hidden text-xs">
      <AnimatePresence initial={false} mode="wait">
        <motion.span
          key={title}
          className="block truncate"
          initial={{ opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -3 }}
          transition={{ duration: reduceMotion ? 0 : 0.1, ease: "easeOut" }}
        >
          {title}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function ChatTitleTooltip({ title, children }: { title: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="wrap-anywhere">
        {title}
      </TooltipContent>
    </Tooltip>
  );
}

export function WorkspacesPanel({
  workspaces,
  activeWorkspaceId,
  sessionsByWorkspace,
  standaloneSessions,
  activeSessionId,
  isStandaloneDraft,
  unreadChats,
  generatingChats,
  isImporting,
  onImportProject,
  onSelectWorkspace,
  onRenameWorkspace,
  onArchiveWorkspace,
  onCreateChat,
  onCreateStandaloneChat,
  onSelectStandaloneSession,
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
  const [chatQuery, setChatQuery] = useState("");
  const [searchResultIds, setSearchResultIds] = useState<string[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const query = chatQuery.trim();
    if (!query || !isTauri()) {
      setSearchResultIds(null);
      setSearchError(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchStandaloneSessions(query)
        .then((result) => {
          if (!active) return;
          setSearchResultIds(Array.from(new Set(result.hits.map((hit) => hit.sessionId))));
          setSearchError(null);
        })
        .catch((cause) => {
          if (!active) return;
          setSearchError(
            cause instanceof Error ? cause.message : "Could not search chats.",
          );
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [chatQuery]);

  const matchingStandaloneSessions =
    searchResultIds === null
      ? standaloneSessions.filter((session) =>
          session.title.toLowerCase().includes(chatQuery.trim().toLowerCase()),
        )
      : searchResultIds
          .map((id) => standaloneSessions.find((session) => session.id === id))
          .filter((session): session is Session => session !== undefined);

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
    if (!renameTarget || isSavingRename) return;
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
    } catch (error) {
      const message = typeof error === "object" && error !== null && "message" in error
        ? error.message
        : error;
      toast.error(typeof message === "string" ? message : "Could not save the name.");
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

      {/* Project-free chats */}
      <section className="mt-1 flex min-h-0 flex-col gap-1">
        <div className="flex h-7 items-center justify-between px-2">
          <span className="text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase">
            Chats
          </span>
          <button
            type="button"
            onClick={onCreateStandaloneChat}
            aria-label="New no-project chat"
            className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus className="size-3" />
          </button>
        </div>
        <div className="px-1">
          <Input
            aria-label="Search no-project chats"
            value={chatQuery}
            onChange={(event) => setChatQuery(event.target.value)}
            placeholder="Search chats"
            className="h-7 border-border/70 bg-background/50 px-2 text-xs"
          />
        </div>
        <div className="max-h-[148px] min-h-0 overflow-y-auto">
          {matchingStandaloneSessions.length === 0 ? (
            <p className="px-2 py-2 text-[11px] text-muted-foreground/80">
              {chatQuery.trim()
                ? "No chats match this search."
                : "No chats yet. Start one without a project."}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {matchingStandaloneSessions.map((session) => {
                const isSelected = session.id === activeSessionId;
                const isGenerating = generatingChats.has(session.id);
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
                        <ChatTitleTooltip title={session.title}>
                          <button
                            type="button"
                            aria-label={session.title}
                            aria-current={isSelected ? "true" : undefined}
                            aria-description={
                              isGenerating
                                ? "AI is working"
                                : unread
                                  ? "Unread reply"
                                  : undefined
                            }
                            onClick={() => onSelectStandaloneSession(session.id)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <ChatActivityIndicator
                              icon={<ChatIcon className="size-3.5 opacity-65" />}
                              isGenerating={isGenerating}
                              hasUnread={unread}
                            />
                            <ChatTitle title={session.title} />
                          </button>
                        </ChatTitleTooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  kind: "session",
                                  workspaceId: null,
                                  id: session.id,
                                  title: session.title,
                                })
                              }
                              aria-label={`Delete ${session.title}`}
                              className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-all group-hover/chat:opacity-100 hover:bg-destructive/15 hover:text-destructive focus-visible:opacity-100"
                            >
                              <TrashIcon className="size-3.5" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="right">Delete chat</TooltipContent>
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
                            workspaceId: null,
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
        {searchError && (
          <p role="alert" className="px-2 text-[11px] text-destructive">
            {searchError}
          </p>
        )}
        {isStandaloneDraft && (
          <div className="flex h-7 items-center rounded-md bg-accent/65 px-2 text-xs text-foreground">
            <ChatPlusIcon className="mr-1.5 size-3.5 text-muted-foreground" />
            New chat
          </div>
        )}
      </section>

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
                        onSelect={() => void openWorkspaceFolder(ws.id).catch(() => {
                          toast.error("Could not open the project folder.");
                        })}
                        className="gap-2 text-xs"
                      >
                        <FolderIcon className="size-3.5" />
                        <span>Open in File Manager</span>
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
                            const isGenerating = generatingChats.has(session.id);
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
                                    <ChatTitleTooltip title={session.title}>
                                      <button
                                        type="button"
                                        aria-label={session.title}
                                        aria-current={isSelected ? "true" : undefined}
                                        aria-description={
                                          isGenerating
                                            ? "AI is working"
                                            : unread
                                              ? "Unread reply"
                                              : undefined
                                        }
                                        onClick={() =>
                                          onSelectSession(ws.id, session.id)
                                        }
                                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                      >
                                        <ChatActivityIndicator
                                          icon={<ChatIcon className="size-3.5 opacity-65" />}
                                          isGenerating={isGenerating}
                                          hasUnread={unread}
                                        />
                                        <ChatTitle title={session.title} />
                                      </button>
                                    </ChatTitleTooltip>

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
          if (!open && !isSavingRename) setRenameTarget(null);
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
              aria-label={renameTarget?.kind === "workspace" ? "Project name" : "Chat name"}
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
                disabled={isSavingRename}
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
