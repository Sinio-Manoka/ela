import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Copy, Minus, Square, X } from "lucide-react";

import { ChatView } from "@/components/chat/ChatView";
import { ResizeGrip, resizeGripPosition } from "@/components/layout/ResizeGrip";
import { SETTINGS_TABS, type SettingsTabId } from "@/components/settings/SettingsNav";
import { useLayoutPreference } from "@/hooks/use-layout-preference";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { ThemeMenu } from "@/components/theme/ThemeMenu";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { WorkspacesPanel } from "@/components/workspaces/WorkspacesPanel";
import { KnowledgePanel, type ProjectKnowledgeView } from "@/components/knowledge/KnowledgePanel";
import { SourceControlProjects, SourceControlView } from "@/components/source-control/SourceControlView";
import type { GitSummary } from "@/lib/backend/git";
import {
  createStandaloneSession,
  createSession,
  deleteSession,
  listStandaloneSessions,
  listSessions,
  moveSessionToScope,
  renameSession,
  type AgentRuntime,
  type Session,
} from "@/lib/backend/agents";
import {
  clearMemoryGraph,
  getKnowledgeSettings,
  type KnowledgeSettingsView,
  type MemoryScope,
} from "@/lib/backend/memory";
import {
  archiveWorkspace,
  listWorkspaces,
  pickWorkspace,
  renameWorkspace,
  selectWorkspace,
  type Workspace,
} from "@/lib/backend/workspaces";
import {
  formatShortcut,
  useDesktopWindow,
  useWebviewZoom,
} from "@/lib/desktop";
import { useIconPack } from "@/lib/icon-packs";
import { saveComposerDraft } from "@/lib/chat-drafts";
import { saveChatQueue } from "@/lib/chat-queue";
import { chatTitleFromPrompt } from "@/lib/chat-title";
import { useAgentCatalog } from "@/lib/agent-catalog";
import { cn } from "@/lib/utils";

const KnowledgeView = lazy(() =>
  import("@/components/knowledge/KnowledgeView").then((module) => ({
    default: module.KnowledgeView,
  })),
);
const CodeGraphView = lazy(() =>
  import("@/components/knowledge/CodeGraphView").then((module) => ({ default: module.CodeGraphView })),
);

const SIDEBAR_OPEN_KEY = "ela:layout-sidebar-open:v1";
const SIDEBAR_WIDTH_KEY = "ela:layout-sidebar-width:v1";
const UNREAD_CHATS_KEY = "ela:unread-chats:v1";
const LAST_CHAT_KEY = "ela:last-chat:v1";

const DEFAULT_SIDEBAR_WIDTH = 220;
const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 340;

type RailSection = "workspaces" | "knowledge" | "git" | "settings";

interface RailItem {
  id: RailSection;
  label: string;
}

const TOP_RAIL_ITEMS: readonly RailItem[] = [
  { id: "workspaces", label: "Workspaces" },
  { id: "knowledge", label: "Knowledge" },
  { id: "git", label: "Source Control" },
];

const BOTTOM_RAIL_ITEMS: readonly RailItem[] = [
  { id: "settings", label: "Settings" },
];

function clampWidth(width: number): number {
  return Math.round(
    Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)),
  );
}

function loadSidebarOpen(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_OPEN_KEY);
    return saved === null ? true : saved === "true";
  } catch {
    return true;
  }
}

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return DEFAULT_SIDEBAR_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampWidth(parsed)
      : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function loadUnreadChats(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(UNREAD_CHATS_KEY) ?? "[]");
    if (Array.isArray(value)) {
      return new Set(value.filter((id): id is string => typeof id === "string"));
    }
  } catch {
    // The indicator still works when local storage is unavailable.
  }
  return new Set();
}

function isWindowViewed() {
  return document.visibilityState === "visible" && document.hasFocus();
}

function RailButton({
  item,
  isActive,
  onSelect,
}: {
  item: RailItem;
  isActive: boolean;
  onSelect: (id: RailSection) => void;
}) {
  const { pack } = useIconPack();
  const Icon = pack.icons[item.id];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onSelect(item.id)}
          aria-label={item.label}
          aria-pressed={isActive}
          className={cn(
            "relative grid size-8 place-items-center rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            isActive
              ? "bg-accent/70 text-foreground"
              : "text-foreground/70 hover:bg-accent/60 hover:text-foreground",
          )}
        >
          <Icon className="size-[18px] stroke-[1.75]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
}

export function AppLayout() {
  const agentCatalog = useAgentCatalog();
  const desktop = useDesktopWindow();
  const { zoom, hudVisible, zoomIn, zoomOut, resetZoom } = useWebviewZoom(
    desktop.platform,
  );
  const { pack } = useIconPack();
  const SidebarToggleIcon = pack.icons.sidebarToggle;
  const WorkspaceEmptyIcon = pack.icons.workspaces;
  const FolderPlusIcon = pack.icons.folderPlus;

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSidebarOpen);
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);
  const [isDragging, setIsDragging] = useState(false);
  const [seamHoverY, setSeamHoverY] = useState<number | null>(null);
  const [savedSection, setActiveSection] = useLayoutPreference("section");
  const activeSection: RailSection =
    savedSection === "knowledge" || savedSection === "git" || savedSection === "settings"
      ? savedSection
      : "workspaces";
  const [gitWorkspaceId, setGitWorkspaceId] = useLayoutPreference("git.workspace");
  const [gitTotals, setGitTotals] = useState<Record<string, Pick<GitSummary, "added" | "removed" | "partial">>>({});
  const rememberGitTotals = useCallback((id: string, totals: Pick<GitSummary, "added" | "removed" | "partial">) => {
    setGitTotals((previous) => ({ ...previous, [id]: totals }));
  }, []);
  const [savedSettingsTab, setSettingsTab] = useLayoutPreference("settings.tab");
  const settingsTab: SettingsTabId | null =
    SETTINGS_TABS.find((tab) => tab.id === savedSettingsTab)?.id ?? null;
  const [appearanceTarget, setAppearanceTarget] = useState<"themes" | "icons" | null>(null);
  const [chatDraftVersion, setChatDraftVersion] = useState(0);
  const [knowledgeWorkspaceId, setKnowledgeWorkspaceId] = useLayoutPreference("knowledge.workspace");
  const [savedKnowledgeView, setProjectKnowledgeView] = useLayoutPreference("knowledge.view");
  const projectKnowledgeView: ProjectKnowledgeView = savedKnowledgeView === "code" ? "code" : "notes";
  const [knowledgeRefreshKey, setKnowledgeRefreshKey] = useState(0);
  const [knowledgeSettings, setKnowledgeSettings] = useState<KnowledgeSettingsView | null>(null);
  const globalKnowledge = Boolean(knowledgeSettings?.settings.enabled && knowledgeSettings.settings.global);
  const projectKnowledge = Boolean(knowledgeSettings?.settings.enabled && knowledgeSettings.settings.project);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void getKnowledgeSettings().then((settings) => { if (active) setKnowledgeSettings(settings); }).catch(() => {});
    return () => { active = false; };
  }, []);

  // Workspaces & chat sessions state
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const knowledgeWorkspace = projectKnowledge
    ? workspaces.find((workspace) => workspace.id === knowledgeWorkspaceId) ??
      (globalKnowledge ? undefined : workspaces[0])
    : undefined;
  const knowledgeScope: MemoryScope = knowledgeWorkspace
    ? { type: "workspace", workspaceId: knowledgeWorkspace.id }
    : { type: "global" };
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(
    null,
  );
  const [sessionsByWorkspace, setSessionsByWorkspace] = useState<
    Record<string, Session[]>
  >({});
  const [standaloneSessions, setStandaloneSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_CHAT_KEY) || null;
    } catch {
      return null;
    }
  });
  const [isStandaloneDraft, setIsStandaloneDraft] = useState(false);
  const [unreadChats, setUnreadChats] = useState(loadUnreadChats);
  const [generatingChats, setGeneratingChats] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const viewedSessionRef = useRef<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const isMac = desktop.platform === "macos";

  const activeWorkspace =
    workspaces.find((ws) => ws.id === activeWorkspaceId) ?? null;
  const gitWorkspace =
    workspaces.find((workspace) => workspace.id === gitWorkspaceId) ?? activeWorkspace ?? workspaces[0] ?? null;
  const chatHidden = activeSection === "knowledge" || activeSection === "git";
  const activeSession = activeSessionId
    ? standaloneSessions.find((session) => session.id === activeSessionId) ??
      Object.values(sessionsByWorkspace)
        .flat()
        .find((session) => session.id === activeSessionId) ??
      null
    : null;
  const chatWorkspace = activeSession
    ? workspaces.find((workspace) => workspace.id === activeSession.workspaceId) ?? null
    : activeWorkspace;
  viewedSessionRef.current = chatHidden ? null : activeSession?.id ?? null;

  const markChatRead = useCallback((id: string) => {
    setUnreadChats((previous) => {
      if (!previous.has(id)) return previous;
      const updated = new Set(previous);
      updated.delete(id);
      return updated;
    });
  }, []);

  const handleSessionReply = useCallback((id: string) => {
    if (
      activeSection === "workspaces" &&
      viewedSessionRef.current === id &&
      isWindowViewed()
    ) {
      return;
    }
    setUnreadChats((previous) =>
      previous.has(id) ? previous : new Set(previous).add(id),
    );
  }, [activeSection]);

  const handleSessionActivityChange = useCallback(
    (id: string, isActive: boolean) => {
      setGeneratingChats((previous) => {
        if (previous.has(id) === isActive) return previous;
        const updated = new Set(previous);
        if (isActive) updated.add(id);
        else updated.delete(id);
        return updated;
      });
    },
    [],
  );

  useEffect(() => {
    const readViewedChat = () => {
      if (
        activeSection === "workspaces" &&
        viewedSessionRef.current &&
        isWindowViewed()
      ) {
        markChatRead(viewedSessionRef.current);
      }
    };
    readViewedChat();
    window.addEventListener("focus", readViewedChat);
    document.addEventListener("visibilitychange", readViewedChat);
    return () => {
      window.removeEventListener("focus", readViewedChat);
      document.removeEventListener("visibilitychange", readViewedChat);
    };
  }, [activeSection, activeSession?.id, markChatRead]);

  useEffect(() => {
    try {
      localStorage.setItem(UNREAD_CHATS_KEY, JSON.stringify([...unreadChats]));
    } catch {
      // Keep unread decisions available for this window.
    }
  }, [unreadChats]);

  useEffect(() => {
    try {
      if (activeSessionId) localStorage.setItem(LAST_CHAT_KEY, activeSessionId);
      else localStorage.removeItem(LAST_CHAT_KEY);
    } catch {
      // Chat selection still works in this window.
    }
  }, [activeSessionId]);

  const refreshSessionsFor = useCallback(async (workspaceId: string) => {
    if (!isTauri()) return;
    try {
      const list = await listSessions(workspaceId);
      setSessionsByWorkspace((prev) => ({ ...prev, [workspaceId]: list }));
    } catch {
      // Ignore transient session load errors.
    }
  }, []);

  const refreshStandaloneSessions = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setStandaloneSessions(await listStandaloneSessions());
    } catch {
      // Ignore transient session load errors.
    }
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const catalog = await listWorkspaces();
      setWorkspaces(catalog.workspaces);
      setActiveWorkspaceId(catalog.activeWorkspaceId);
      await Promise.all([
        listStandaloneSessions().then(setStandaloneSessions).catch(() => {}),
        ...catalog.workspaces.map(async (ws) => {
          try {
            const list = await listSessions(ws.id);
            setSessionsByWorkspace((prev) => ({ ...prev, [ws.id]: list }));
          } catch {
            // Skip failed workspace session fetch.
          }
        }),
      ]);
    } catch (cause) {
      setWorkspaceError(
        cause instanceof Error ? cause.message : "Could not load workspaces.",
      );
    }
  }, []);

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);

  const handleImportProject = useCallback(async (): Promise<Workspace | null> => {
    if (!isTauri() || isImporting) return null;
    setWorkspaceError(null);
    setIsImporting(true);
    try {
      const opened = await pickWorkspace();
      if (opened) {
        await refreshWorkspaces();
        setActiveWorkspaceId(opened.id);
        setActiveSessionId(null);
        setIsStandaloneDraft(false);
      }
      return opened;
    } catch (cause) {
      setWorkspaceError(
        cause instanceof Error
          ? cause.message
          : "Could not open the folder picker.",
      );
      return null;
    } finally {
      setIsImporting(false);
    }
  }, [isImporting, refreshWorkspaces]);

  const handleSelectWorkspace = useCallback(
    async (workspaceId: string) => {
      setActiveWorkspaceId(workspaceId);
      setActiveSessionId(null);
      setIsStandaloneDraft(false);
      if (!isTauri()) return;
      try {
        await selectWorkspace(workspaceId);
        await refreshSessionsFor(workspaceId);
      } catch (cause) {
        setWorkspaceError(
          cause instanceof Error
            ? cause.message
            : "Could not switch workspace.",
        );
      }
    },
    [refreshSessionsFor],
  );

  const handleRenameWorkspace = useCallback(
    async (workspaceId: string, name: string) => {
      if (!isTauri()) return;
      await renameWorkspace(workspaceId, name);
      await refreshWorkspaces();
    },
    [refreshWorkspaces],
  );

  const handleArchiveWorkspace = useCallback(
    async (workspaceId: string) => {
      if (!isTauri()) return;
      await archiveWorkspace(workspaceId);
      if (activeWorkspaceId === workspaceId) {
        setActiveSessionId(null);
        setIsStandaloneDraft(false);
      }
      await refreshWorkspaces();
    },
    [activeWorkspaceId, refreshWorkspaces],
  );

  const handleCreateChat = useCallback(
    async (
      workspaceId: string,
      runtime: AgentRuntime,
      customTitle: string,
      providerId?: string,
      modelId?: string,
    ): Promise<Session | null> => {
      if (!isTauri()) return null;
      setWorkspaceError(null);
      try {
        if (workspaceId !== activeWorkspaceId) {
          await selectWorkspace(workspaceId);
          setActiveWorkspaceId(workspaceId);
        }
        setIsStandaloneDraft(false);
        const existing = sessionsByWorkspace[workspaceId] ?? [];
        const usedTitles = new Set(
          existing.map((s) => s.title.trim().toLowerCase()),
        );
        let title = chatTitleFromPrompt(customTitle);
        if (!title) {
          let nextNumber = 1;
          while (usedTitles.has(`new chat ${nextNumber}`)) {
            nextNumber += 1;
          }
          title = `New chat ${nextNumber}`;
        }
        const created = await createSession(
          workspaceId,
          runtime,
          title,
          providerId,
          modelId,
        );
        await refreshSessionsFor(workspaceId);
        setActiveSessionId(created.id);
        setIsStandaloneDraft(false);
        return created;
      } catch (cause) {
        setWorkspaceError(
          cause instanceof Error ? cause.message : "Could not create chat.",
        );
        throw cause;
      }
    },
    [
      activeWorkspaceId,
      refreshSessionsFor,
      sessionsByWorkspace,
    ],
  );

  const handleSelectSession = useCallback(
    (workspaceId: string, sessionId: string) => {
      if (workspaceId !== activeWorkspaceId) {
        setActiveWorkspaceId(workspaceId);
        if (isTauri()) {
          void selectWorkspace(workspaceId);
        }
      }
      setActiveSessionId(sessionId);
      setIsStandaloneDraft(false);
    },
    [activeWorkspaceId],
  );

  const updateSessionTitle = useCallback((workspaceId: string | null, sessionId: string, title: string) => {
    const update = (items: Session[]) => items.map((item) =>
      item.id === sessionId ? { ...item, title } : item,
    );
    if (workspaceId) {
      setSessionsByWorkspace((previous) => {
        const items = previous[workspaceId];
        return items ? { ...previous, [workspaceId]: update(items) } : previous;
      });
    } else {
      setStandaloneSessions(update);
    }
  }, []);

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      if (!isTauri()) return;
      const updated = await renameSession(sessionId, title);
      updateSessionTitle(updated.workspaceId, updated.id, updated.title);
    },
    [updateSessionTitle],
  );

  const handleDeleteSession = useCallback(
    async (workspaceId: string | null, sessionId: string) => {
      if (!isTauri()) return;
      await deleteSession(sessionId);
      saveComposerDraft(sessionId, "");
      saveChatQueue(sessionId, { items: [], paused: false });
      markChatRead(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setIsStandaloneDraft(false);
      }
      if (workspaceId) await refreshSessionsFor(workspaceId);
      else await refreshStandaloneSessions();
    },
    [activeSessionId, markChatRead, refreshSessionsFor, refreshStandaloneSessions],
  );

  const handleCreateStandaloneChat = useCallback(async () => {
    setActiveWorkspaceId(null);
    setActiveSessionId(null);
    setIsStandaloneDraft(true);
    setWorkspaceError(null);
    saveComposerDraft("standalone", "");
    setChatDraftVersion((version) => version + 1);
    if (isTauri()) {
      try {
        await selectWorkspace(null);
      } catch (cause) {
        setWorkspaceError(
          cause instanceof Error ? cause.message : "Could not open a new chat.",
        );
      }
    }
  }, []);

  const handleSelectStandaloneSession = useCallback(
    (sessionId: string) => {
      setActiveWorkspaceId(null);
      setActiveSessionId(sessionId);
      setIsStandaloneDraft(false);
      if (isTauri()) {
        void selectWorkspace(null).catch((cause: unknown) => {
          setWorkspaceError(
            cause instanceof Error ? cause.message : "Could not open this chat.",
          );
        });
      }
    },
    [],
  );

  const handleCreateStandaloneSession = useCallback(
    async (
      runtime: AgentRuntime,
      title: string,
      providerId?: string,
      modelId?: string,
    ): Promise<Session | null> => {
      if (!isTauri()) return null;
      try {
        const existingTitles = new Set(
          standaloneSessions.map((session) => session.title.trim().toLowerCase()),
        );
        let nextTitle = chatTitleFromPrompt(title);
        if (!nextTitle) {
          let number = 1;
          while (existingTitles.has(`new chat ${number}`)) number += 1;
          nextTitle = `New chat ${number}`;
        }
        const created = await createStandaloneSession(
          runtime,
          nextTitle,
          providerId ?? null,
          modelId ?? null,
        );
        await refreshStandaloneSessions();
        setActiveWorkspaceId(null);
        setActiveSessionId(created.id);
        setIsStandaloneDraft(false);
        return created;
      } catch (cause) {
        setWorkspaceError(
          cause instanceof Error ? cause.message : "Could not create chat.",
        );
        throw cause;
      }
    },
    [refreshStandaloneSessions, standaloneSessions],
  );

  const handleChatScopeChange = useCallback(
    async (workspaceId: string | null) => {
      setWorkspaceError(null);
      try {
        if (activeSession) {
          const moved = await moveSessionToScope(activeSession.id, workspaceId);
          setSessionsByWorkspace((previous) => {
            const next = Object.fromEntries(
              Object.entries(previous).map(([id, sessions]) => [
                id,
                sessions.filter((session) => session.id !== moved.id),
              ]),
            );
            if (moved.workspaceId) {
              next[moved.workspaceId] = [
                ...(next[moved.workspaceId] ?? []).filter(
                  (session) => session.id !== moved.id,
                ),
                moved,
              ].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
            }
            return next;
          });
          if (moved.workspaceId) await refreshSessionsFor(moved.workspaceId);
          else await refreshStandaloneSessions();
          setStandaloneSessions((previous) =>
            moved.workspaceId
              ? previous.filter((session) => session.id !== moved.id)
              : [moved, ...previous.filter((session) => session.id !== moved.id)],
          );
          if (isTauri()) await selectWorkspace(workspaceId);
          setActiveWorkspaceId(workspaceId);
          setIsStandaloneDraft(false);
        } else {
          if (isTauri()) await selectWorkspace(workspaceId);
          setActiveWorkspaceId(workspaceId);
          setIsStandaloneDraft(workspaceId === null);
        }
      } catch (cause) {
        setWorkspaceError(
          cause instanceof Error ? cause.message : "Could not change chat context.",
        );
        throw cause;
      }
    },
    [activeSession, refreshSessionsFor, refreshStandaloneSessions],
  );

  const handleClearProjectKnowledge = useCallback(
    async (workspaceId: string) => {
      await clearMemoryGraph({ type: "workspace", workspaceId });
      setKnowledgeRefreshKey((key) => key + 1);
    },
    [],
  );

  const handleTalkToAI = useCallback(
    async (scope: MemoryScope) => {
      if (scope.type === "global") {
        setWorkspaceError(null);
        setActiveSection("workspaces");
        setSidebarOpen(true);
        setActiveWorkspaceId(null);
        setActiveSessionId(null);
        setIsStandaloneDraft(true);
        saveComposerDraft("standalone", "");
        setChatDraftVersion((version) => version + 1);
        if (isTauri()) {
          try {
            await selectWorkspace(null);
          } catch (cause) {
            setWorkspaceError(
              cause instanceof Error ? cause.message : "Could not open a new chat.",
            );
          }
        }
        return;
      }
      let target =
        workspaces.find((workspace) => workspace.id === scope.workspaceId) ?? null;

      if (!target) {
        setWorkspaceError("This project is no longer available.");
        setActiveSection("workspaces");
        setSidebarOpen(true);
        return;
      }

      setWorkspaceError(null);
      setActiveSection("workspaces");
      setSidebarOpen(true);
      if (!target) {
        target = await handleImportProject();
        if (!target) return;
      } else if (target.id !== activeWorkspaceId) {
        await handleSelectWorkspace(target.id);
      } else {
        setActiveSessionId(null);
      }

      const prompt = `Review what you know about ${target.name} and suggest useful project facts or relationships I could add. Show your suggestions for approval; do not save anything yet.`;
      saveComposerDraft(target.id, prompt);
      setChatDraftVersion((version) => version + 1);
    },
    [activeWorkspaceId, handleSelectWorkspace, workspaces],
  );

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(sidebarOpen));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarWidth]);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => !open);
  }, []);

  const handleSelectSection = useCallback(
    (section: RailSection) => {
      if (section === activeSection && sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      setActiveSection(section);
      setSidebarOpen(true);
    },
    [activeSection, sidebarOpen],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!sidebarOpen) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragStartRef.current = { x: event.clientX, width: sidebarWidth };
      setIsDragging(true);
    },
    [sidebarOpen, sidebarWidth],
  );

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      setSeamHoverY(resizeGripPosition(event));

      const start = dragStartRef.current;
      if (!start) return;
      setSidebarWidth(clampWidth(start.width + (event.clientX - start.x)));
    },
    [],
  );

  const handleResizePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current) return;
      dragStartRef.current = null;
      setIsDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [],
  );

  const handleResizePointerLeave = useCallback(() => {
    if (!isDragging) {
      setSeamHoverY(null);
    }
  }, [isDragging]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = desktop.platform === "macos" ? event.metaKey : event.ctrlKey;
      if (
        mod &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktop.platform, toggleSidebar]);

  const activeItem =
    [...TOP_RAIL_ITEMS, ...BOTTOM_RAIL_ITEMS].find(
      (item) => item.id === activeSection,
    ) ?? TOP_RAIL_ITEMS[0];

  return (
    <TooltipProvider delayDuration={300}>
      {/* Outer continuous frame (top bar + left section share one surface) */}
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-sidebar text-foreground">
        {/* Top bar */}
        <header
          data-tauri-drag-region
          className={cn(
            "flex h-10 shrink-0 items-center justify-between bg-sidebar select-none",
            isMac ? "pl-[76px] pr-2" : "pl-1 pr-0",
          )}
        >
          <div className="flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleSidebar}
                  aria-label={
                    sidebarOpen ? "Hide left panel" : "Show left panel"
                  }
                  aria-pressed={sidebarOpen}
                  className="grid size-8 place-items-center rounded-md text-foreground/75 transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <SidebarToggleIcon
                    className={cn(
                      "size-[18px] stroke-[1.75] transition-transform duration-200 ease-out motion-reduce:transition-none",
                      !sidebarOpen && "scale-x-[-1]",
                    )}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Toggle sidebar ({formatShortcut("B", desktop.platform)})
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Drag spacer */}
          <div data-tauri-drag-region className="h-full flex-1" />

          {/* Windows / Linux window controls */}
          {!isMac && (
            <div className="flex h-10 items-stretch">
              <button
                type="button"
                onClick={desktop.minimize}
                aria-label="Minimize window"
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Minus className="size-4 stroke-[1.75]" />
              </button>
              <button
                type="button"
                onClick={desktop.toggleMaximize}
                aria-label={
                  desktop.isMaximized ? "Restore window" : "Maximize window"
                }
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {desktop.isMaximized ? (
                  <Copy className="size-3.5 stroke-[1.75]" />
                ) : (
                  <Square className="size-3.5 stroke-[1.75]" />
                )}
              </button>
              <button
                type="button"
                onClick={desktop.close}
                aria-label="Close window"
                className="grid w-11 place-items-center text-foreground/80 transition-colors hover:bg-[#e81123] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <X className="size-4 stroke-[1.75]" />
              </button>
            </div>
          )}
        </header>

        {/* Main body: far-left icon rail + animated resizable left section + inset curved right chat section */}
        <div className="flex min-h-0 flex-1 overflow-hidden bg-sidebar">
          {/* Far-left icon rail */}
          <nav
            aria-label="Primary navigation"
            className="flex w-10 shrink-0 flex-col items-center justify-between border-r border-border/40 bg-sidebar py-1.5 select-none"
          >
            <div className="flex flex-col items-center gap-1">
              {TOP_RAIL_ITEMS.map((item) => (
                <RailButton
                  key={item.id}
                  item={item}
                  isActive={sidebarOpen && activeSection === item.id}
                  onSelect={handleSelectSection}
                />
              ))}
            </div>

            <div className="flex flex-col items-center gap-1">
              <ThemeMenu onOpenSettings={(section) => {
                setAppearanceTarget(section);
                setSettingsTab("appearance");
                setActiveSection("settings");
                setSidebarOpen(true);
              }} />
              {BOTTOM_RAIL_ITEMS.map((item) => (
                <RailButton
                  key={item.id}
                  item={item}
                  isActive={sidebarOpen && activeSection === item.id}
                  onSelect={handleSelectSection}
                />
              ))}
            </div>
          </nav>

          {/* Animated left section drawer */}
          <div
            style={{ width: sidebarOpen ? `${sidebarWidth}px` : "0px" }}
            className={cn(
              "relative shrink-0 overflow-hidden bg-sidebar will-change-[width]",
              isDragging
                ? "transition-none"
                : "transition-[width,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            <aside
              aria-label={activeItem.label}
              aria-hidden={!sidebarOpen}
              style={{ width: `${sidebarWidth}px` }}
              className="flex h-full flex-col overflow-hidden px-3 py-2.5"
            >
              {activeSection !== "settings" && (
                <div className="flex h-6 shrink-0 items-center select-none">
                  <span className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">
                    {activeItem.label}
                  </span>
                </div>
              )}

              {activeSection === "workspaces" && (
                <WorkspacesPanel
                  workspaces={workspaces}
                  activeWorkspaceId={activeWorkspaceId}
                  sessionsByWorkspace={sessionsByWorkspace}
                  standaloneSessions={standaloneSessions}
                  activeSessionId={activeSessionId}
                  isStandaloneDraft={isStandaloneDraft}
                  unreadChats={unreadChats}
                  generatingChats={generatingChats}
                  isImporting={isImporting}
                  onImportProject={() => void handleImportProject()}
                  onSelectWorkspace={(id) => void handleSelectWorkspace(id)}
                  onRenameWorkspace={handleRenameWorkspace}
                  onArchiveWorkspace={handleArchiveWorkspace}
                  onCreateChat={async (id) => {
                    try {
                      if (id !== activeWorkspaceId) {
                        await selectWorkspace(id);
                        setActiveWorkspaceId(id);
                      }
                      setActiveSessionId(null);
                      setIsStandaloneDraft(false);
                      setChatDraftVersion((version) => version + 1);
                      setWorkspaceError(null);
                    } catch (cause) {
                      setWorkspaceError(
                        cause instanceof Error ? cause.message : "Could not open a new chat.",
                      );
                    }
                  }}
                  onCreateStandaloneChat={() => void handleCreateStandaloneChat()}
                  onSelectStandaloneSession={handleSelectStandaloneSession}
                  onSelectSession={handleSelectSession}
                  onRenameSession={handleRenameSession}
                  onDeleteSession={handleDeleteSession}
                />
              )}
              {activeSection === "knowledge" && (globalKnowledge || projectKnowledge) && (
                <KnowledgePanel
                  workspaces={workspaces}
                  globalEnabled={globalKnowledge}
                  projectEnabled={projectKnowledge}
                  activeScope={knowledgeScope}
                  projectView={projectKnowledgeView}
                  onSelectScope={(scope, view = "notes") => {
                    setKnowledgeWorkspaceId(scope.type === "workspace" ? scope.workspaceId : null);
                    setProjectKnowledgeView(view);
                  }}
                  onClearProject={handleClearProjectKnowledge}
                />
              )}
              {activeSection === "git" && (
                <SourceControlProjects workspaces={workspaces} selected={gitWorkspace?.id ?? null}
                  activeTotals={gitWorkspace ? gitTotals[gitWorkspace.id] : undefined} onSelect={setGitWorkspaceId} />
              )}

              {activeSection === "settings" && (
                <SettingsPanel
                  agentCatalog={agentCatalog}
                  knowledgeSettings={knowledgeSettings}
                  onKnowledgeSettingsChange={setKnowledgeSettings}
                  activeTab={settingsTab}
                  onSelectTab={setSettingsTab}
                  appearanceTarget={appearanceTarget}
                  onAppearanceTargetHandled={() => setAppearanceTarget(null)}
                  zoom={zoom}
                  onZoomIn={zoomIn}
                  onZoomOut={zoomOut}
                  onResetZoom={resetZoom}
                />
              )}
            </aside>
          </div>

          {/* Right chatting section with invisible resize seam and small cursor grip */}
          <div className="relative min-w-0 flex-1">
            {sidebarOpen && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize left panel"
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                onPointerLeave={handleResizePointerLeave}
                data-separator={isDragging ? "active" : undefined}
                className="group/resize absolute top-3 bottom-0 left-[-4px] z-20 w-2 cursor-col-resize"
              >
                <ResizeGrip position={seamHoverY} />
              </div>
            )}

            <main
              aria-label={activeSection === "git" ? "Source Control" : activeSection === "knowledge" ? "Knowledge graph" : "Chat"}
              className="relative flex h-full w-full flex-col overflow-hidden rounded-tl-[14px] border-t border-l border-border bg-background"
            >
              <div
                aria-hidden={chatHidden}
                className={cn(
                  "absolute inset-0 flex flex-col",
                  chatHidden && "pointer-events-none invisible",
                )}
                inert={chatHidden}
              >
                {!activeWorkspace && !activeSession && !isStandaloneDraft ? (
                  <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                    <div className="flex max-w-sm flex-col items-center gap-4">
                      <WorkspaceEmptyIcon className="size-9 text-foreground/75" />
                      <div className="space-y-1.5">
                        <h1 className="text-lg font-medium tracking-tight text-foreground">
                          Import a project
                        </h1>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          Open a local folder to start chatting and working with
                          your codebase. Everything stays on this machine.
                        </p>
                      </div>
                      <Button
                        onClick={() => void handleImportProject()}
                        disabled={isImporting}
                        className="gap-2"
                      >
                        <FolderPlusIcon className="size-4" />
                        <span>
                          {isImporting ? "Choosing folder…" : "Import a project"}
                        </span>
                      </Button>
                      {workspaceError && (
                        <p role="alert" className="text-xs text-destructive">
                          {workspaceError}
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <ChatView
                    workspace={chatWorkspace}
                    workspaces={workspaces}
                    session={activeSession}
                    draftVersion={chatDraftVersion}
                    agentCatalog={agentCatalog}
                    onInlineSessionsChanged={(id) => id ? refreshSessionsFor(id) : refreshStandaloneSessions()}
                    globalKnowledgeEnabled={globalKnowledge}
                    projectKnowledgeEnabled={projectKnowledge}
                    onSessionReply={handleSessionReply}
                    onSessionActivityChange={handleSessionActivityChange}
                    isSessionGenerating={
                      activeSession
                        ? generatingChats.has(activeSession.id)
                        : false
                    }
                    onEnsureSession={(workspaceId, firstPrompt, runtime, providerId, modelId) =>
                      workspaceId
                        ? handleCreateChat(workspaceId, runtime, firstPrompt, providerId, modelId)
                        : handleCreateStandaloneSession(runtime, firstPrompt, providerId, modelId)
                    }
                    onScopeChange={handleChatScopeChange}
                    onSwitchWorkspace={handleSelectWorkspace}
                    onSessionModelChanged={(updated) => {
                      if (updated.workspaceId) {
                        const workspaceId = updated.workspaceId;
                        setSessionsByWorkspace((previous) => ({
                          ...previous,
                          [workspaceId]: (previous[workspaceId] ?? []).map(
                            (item) => item.id === updated.id ? updated : item,
                          ),
                        }));
                      } else {
                        setStandaloneSessions((previous) =>
                          previous.map((item) => item.id === updated.id ? updated : item),
                        );
                      }
                    }}
                    onSessionTitleUpdated={updateSessionTitle}
                  />
                )}
              </div>

              {activeSection === "git" && (gitWorkspace ? (
                <SourceControlView key={gitWorkspace.id} workspace={gitWorkspace} catalog={agentCatalog}
                  onSummary={rememberGitTotals} onSessionsChanged={refreshSessionsFor} />
              ) : (
                <div className="m-auto space-y-3 text-center">
                  <p className="text-sm text-muted-foreground">Import a Git project to review its changes.</p>
                  <Button size="sm" variant="outline" onClick={() => void handleImportProject()}>Import a project</Button>
                </div>
              ))}

              {activeSection === "knowledge" && (knowledgeScope.type === "global" ? globalKnowledge : projectKnowledge) && (
                <Suspense fallback={<div className="p-5 text-xs text-muted-foreground">Loading knowledge…</div>}>
                  {knowledgeScope.type === "workspace" && projectKnowledgeView === "code"
                    ? <CodeGraphView key={knowledgeScope.workspaceId} workspaceId={knowledgeScope.workspaceId} />
                    : <KnowledgeView
                        key={knowledgeScope.type === "global" ? "global" : knowledgeScope.workspaceId}
                        scope={knowledgeScope}
                        workspaceName={
                          knowledgeScope.type === "workspace"
                            ? workspaces.find(
                                (workspace) =>
                                  workspace.id === knowledgeScope.workspaceId,
                              )?.name ?? null
                            : null
                        }
                        onTalkToAI={(scope) => void handleTalkToAI(scope)}
                        refreshKey={knowledgeRefreshKey}
                      />}
                </Suspense>
              )}
              {activeSection === "knowledge" && !(knowledgeScope.type === "global" ? globalKnowledge : projectKnowledge) && (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-5 text-sm text-muted-foreground">
                  <p>{!knowledgeSettings ? "Knowledge settings are unavailable." : projectKnowledge && !globalKnowledge ? "Select a project to open its knowledge." : "Knowledge is turned off."}</p>
                  <Button size="sm" variant="outline" onClick={() => {
                    setSidebarOpen(true);
                    setSettingsTab("memory");
                    setActiveSection("settings");
                  }}>Knowledge settings</Button>
                </div>
              )}
            </main>
          </div>
        </div>

        {/* Transient zoom level indicator */}
        {hudVisible && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed right-4 bottom-4 z-50 rounded-md border border-border bg-popover/95 px-2.5 py-1 font-mono text-xs text-popover-foreground select-none"
          >
            {Math.round(zoom * 100)}%
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
