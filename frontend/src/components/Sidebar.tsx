import React, { useEffect, useMemo, useRef } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CopyMinus,
  EyeOff,
  Files,
  FolderPlus,
  GitBranch,
  Info,
  Layers,
  Pin,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  FileEntry,
  GitChangedFile,
  GitChangesResult,
  ManualRoot,
  RexSession,
  WorkspaceProfile,
  WorkspaceScope,
} from "../../bindings/loupe-for-rex/models";
import type { ExplorerViewMode } from "../types";
import { FileIcon } from "../lib/fileIcons";
import {
  modKeyLabel,
  PINNED_TREE_SCOPE,
  scopedPathKey,
  sessionTreeScope,
  treeNodeKey,
} from "../lib/platform";
import {
  findFolderWorkspace,
  findHostWorkspace,
  findSessionWorkspace,
  getWorkspaceColorMeta,
  pathWithinWorkspace,
  scopeSummaryLabel,
  sessionMatchesScope,
  type WorkspaceStatusBanner,
} from "../lib/workspaces";

interface SidebarProps {
  width: number;
  position: "left" | "right";
  pinnedCollapsed: boolean;
  groupBySession: boolean;
  osName: string;
  rexConnecting: boolean;
  rexConnected: boolean;
  rexFound: boolean;
  sessions: RexSession[];
  manualRoots: ManualRoot[];
  activeTabId: string | null;
  dirCache: Record<string, FileEntry[]>;
  expandedDirs: Record<string, boolean>;
  collapsedSessions: Record<string, boolean>;
  treeStateLoaded: boolean;
  hasSavedTreeState: boolean;
  onToggleDir: (scope: string, host: string, dirPath: string, sessionId?: string, blockId?: string) => void;
  onAutoExpandRoot: (scope: string, host: string, dirPath: string, sessionId?: string, blockId?: string) => void;
  onToggleSession: (sessionKey: string) => void;
  onSelectFile: (host: string, filePath: string, rootPath: string, persistent?: boolean) => void;
  onContextMenu: (
    e: React.MouseEvent,
    entry: FileEntry,
    rootPath: string,
    host: string,
    sessionId?: string,
    blockId?: string
  ) => void;
  onHideRemoteHost: (host: string) => void;
  onRefreshRex: () => void;
  onCollapseAllDirs: () => void;
  onAddManualFolder: () => void;
  onRemoveManualRoot: (path: string) => void;
  onTogglePinnedCollapsed: () => void;
  windowScope: WorkspaceScope;
  currentWorkspace?: WorkspaceProfile | null;
  workspaces: WorkspaceProfile[];
  openWorkspaceIds: Set<string>;
  workspaceSwitcherOpen?: boolean;
  onToggleWorkspaceSwitcher?: (anchor: { left: number; top: number }) => void;
  statusBanner?: WorkspaceStatusBanner | null;
  onStatusBannerAction?: () => void;
  onDissolveCurrentWorkspace?: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onWorkspacePortalContextMenu: (
    e: React.MouseEvent,
    workspace: WorkspaceProfile,
    isOpen: boolean
  ) => void;
  onSessionContextMenu: (e: React.MouseEvent, session: RexSession) => void;
  explorerViewMode?: ExplorerViewMode;
  onChangeExplorerViewMode?: (mode: ExplorerViewMode) => void;
  gitChangesByRoot?: Record<string, GitChangesResult>;
  gitModeByRoot?: Record<string, "working" | "staged" | "branch">;
  gitBaseRefByRoot?: Record<string, string>;
  gitStatusByPath?: Record<string, GitChangedFile>;
  onChangeGitModeForRoot?: (rootPath: string, mode: "working" | "staged" | "branch") => void;
  onChangeGitBaseRefForRoot?: (rootPath: string, baseRef: string) => void;
  onRefreshGitChanges?: (rootPath?: string) => void;
  onSelectChangedFile?: (
    rootPath: string,
    file: GitChangedFile,
    mode: "working" | "staged" | "branch",
    baseRef: string,
    persistent?: boolean
  ) => void;
}

interface UnifiedExplorerRoot {
  key: string;
  host: string;
  path: string;
  name: string;
  rootId: string;
  sessionId: string;
  blockId: string;
  sessionLabels: string[];
  isPinned: boolean;
  isPrimaryScopedRoot?: boolean;
  portalWorkspace?: WorkspaceProfile;
}

function WorkspacePortalRow({
  workspace,
  isOpen,
  indented = false,
  onOpen,
  onContextMenu,
}: {
  workspace: WorkspaceProfile;
  isOpen: boolean;
  indented?: boolean;
  onOpen: (workspaceId: string) => void;
  onContextMenu: (e: React.MouseEvent, workspace: WorkspaceProfile, isOpen: boolean) => void;
}) {
  const colorMeta = getWorkspaceColorMeta(workspace.color);
  const dotColor =
    workspace.color && workspace.color !== "none" ? colorMeta.dot : "var(--accent)";

  return (
    <div className={indented ? "pl-3 pr-2 py-0.5" : "px-2 py-0.5"}>
      <button
        type="button"
        onClick={() => onOpen(workspace.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu(e, workspace, isOpen);
        }}
        title={`${workspace.name} — ${isOpen ? "Focus open workspace window" : "Open dormant workspace window"}\n${scopeSummaryLabel(workspace.scope)}`}
        style={
          isOpen && workspace.color && workspace.color !== "none"
            ? {
                backgroundColor: colorMeta.soft,
                borderColor: colorMeta.border,
              }
            : undefined
        }
        className={`group w-full flex items-center justify-between gap-2 h-[28px] px-2.5 rounded-md border text-left transition-colors cursor-pointer ${
          isOpen
            ? workspace.color && workspace.color !== "none"
              ? "text-[var(--text-heading)] hover:brightness-110"
              : "bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
            : "bg-[var(--bg-panel)]/70 border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full shrink-0"
            style={
              isOpen
                ? { backgroundColor: dotColor }
                : { border: `1.5px solid ${dotColor}`, opacity: 0.7 }
            }
          />
          <span className="text-[13px] font-medium truncate">{workspace.name}</span>
          {workspace.scope.host && (
            <span className="text-[10px] font-mono leading-[1.3] px-1.5 py-0.2 rounded bg-[var(--bg-base)]/80 border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
              {workspace.scope.host}
            </span>
          )}
        </span>
        <ArrowUpRight className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:text-[var(--text-heading)] shrink-0 transition-colors" />
      </button>
    </div>
  );
}

interface TreeNodesProps {
  scope: string;
  host: string;
  sessionId: string;
  contextSessionId?: string;
  blockId: string;
  dirPath: string;
  rootPath: string;
  depth: number;
  osName: string;
  activeTabId: string | null;
  dirCache: Record<string, FileEntry[]>;
  expandedDirs: Record<string, boolean>;
  gitStatusByPath?: Record<string, GitChangedFile>;
  onToggleDir: (scope: string, host: string, dirPath: string, sessionId?: string, blockId?: string) => void;
  onSelectFile: (host: string, filePath: string, rootPath: string, persistent?: boolean) => void;
  onContextMenu: (
    e: React.MouseEvent,
    entry: FileEntry,
    rootPath: string,
    host: string,
    sessionId?: string,
    blockId?: string
  ) => void;
}

function gitStatusColorClass(status: string): string {
  switch (status) {
    case "M":
      return "text-[#f59e0b]";
    case "A":
      return "text-[#22c55e]";
    case "D":
      return "text-[#ef4444]";
    case "R":
      return "text-[#60a5fa]";
    case "?":
      return "text-[#14b8a6]";
    default:
      return "text-[var(--text-muted)]";
  }
}

function TreeNodes({
  scope,
  host,
  sessionId,
  contextSessionId,
  blockId,
  dirPath,
  rootPath,
  depth,
  osName,
  activeTabId,
  dirCache,
  expandedDirs,
  gitStatusByPath,
  onToggleDir,
  onSelectFile,
  onContextMenu,
}: TreeNodesProps) {
  const dirKey = scopedPathKey(host, dirPath, osName);
  const entries = dirCache[dirKey];
  const menuSessionId = contextSessionId !== undefined ? contextSessionId : sessionId;

  if (!entries) {
    return (
      <div
        className="text-xs text-[var(--text-muted)] py-1 select-none"
        style={{ paddingLeft: `${depth * 12 + 26}px` }}
      >
        Loading...
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div
        className="text-xs text-[var(--text-muted)] py-1 italic select-none"
        style={{ paddingLeft: `${depth * 12 + 26}px` }}
      >
        Empty
      </div>
    );
  }

  return (
    <div>
      {entries.map((entry) => {
        const entryPathKey = scopedPathKey(host, entry.path, osName);
        const entryExpandKey = treeNodeKey(scope, host, entry.path, osName);
        const isExpanded = !!expandedDirs[entryExpandKey];
        const isActive = !entry.isDir && activeTabId === entryPathKey;
        const gitFile = !entry.isDir && !host ? gitStatusByPath?.[entryPathKey] : undefined;

        return (
          <div key={entryExpandKey}>
            <div
              role="button"
              tabIndex={0}
              data-entry-host={host}
              data-entry-path={entry.path}
              onClick={() => {
                if (entry.isDir) {
                  onToggleDir(scope, host, entry.path, sessionId, blockId);
                } else {
                  onSelectFile(host, entry.path, rootPath, false);
                }
              }}
              onDoubleClick={() => {
                if (!entry.isDir) {
                  onSelectFile(host, entry.path, rootPath, true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (entry.isDir) onToggleDir(scope, host, entry.path, sessionId, blockId);
                  else onSelectFile(host, entry.path, rootPath, e.key === "Enter");
                }
              }}
              onContextMenu={(e) => onContextMenu(e, entry, rootPath, host, menuSessionId, blockId)}
              style={{ paddingLeft: `${depth * 12 + 14}px` }}
              title={host ? `[${host}] ${entry.path}` : entry.path}
              className={`group flex items-center gap-1.5 h-[25px] pr-2.5 text-[13.5px] cursor-pointer select-none transition-colors ${
                isActive
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                  : entry.isIgnored
                    ? "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
              }`}
            >
              <span
                className={`w-3.5 h-3.5 flex items-center justify-center shrink-0 text-[var(--text-muted)]${
                  entry.isIgnored ? " opacity-55 group-hover:opacity-80 transition-opacity" : ""
                }`}
              >
                {entry.isDir ? (
                  isExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )
                ) : null}
              </span>
              <FileIcon
                name={entry.name}
                ext={entry.ext}
                isDir={entry.isDir}
                isOpen={isExpanded}
                className={`w-4 h-4 shrink-0${
                  entry.isIgnored ? " opacity-50 group-hover:opacity-75 transition-opacity" : ""
                }`}
              />
              <span
                className={`truncate flex-1${
                  entry.isIgnored ? " opacity-65 group-hover:opacity-90 transition-opacity" : ""
                }`}
              >
                {entry.name}
              </span>
              {gitFile && (
                <span
                  title={`Git status: ${gitFile.status}${
                    gitFile.added || gitFile.removed
                      ? ` (+${gitFile.added} -${gitFile.removed})`
                      : ""
                  }`}
                  className={`text-[11px] font-mono font-semibold shrink-0 ${gitStatusColorClass(
                    gitFile.status
                  )}`}
                >
                  {gitFile.status}
                </span>
              )}
            </div>

            {entry.isDir && isExpanded && (
              <TreeNodes
                scope={scope}
                host={host}
                sessionId={sessionId}
                contextSessionId={contextSessionId}
                blockId={blockId}
                dirPath={entry.path}
                rootPath={rootPath}
                depth={depth + 1}
                osName={osName}
                activeTabId={activeTabId}
                dirCache={dirCache}
                expandedDirs={expandedDirs}
                gitStatusByPath={gitStatusByPath}
                onToggleDir={onToggleDir}
                onSelectFile={onSelectFile}
                onContextMenu={onContextMenu}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function Sidebar({
  width,
  position,
  pinnedCollapsed,
  groupBySession,
  osName,
  rexConnecting,
  rexConnected,
  rexFound,
  sessions,
  manualRoots,
  activeTabId,
  dirCache,
  expandedDirs,
  collapsedSessions,
  treeStateLoaded,
  hasSavedTreeState,
  onToggleDir,
  onAutoExpandRoot,
  onToggleSession,
  onSelectFile,
  onContextMenu,
  onHideRemoteHost,
  onRefreshRex,
  onCollapseAllDirs,
  onAddManualFolder,
  onRemoveManualRoot,
  onTogglePinnedCollapsed,
  windowScope,
  currentWorkspace = null,
  workspaces,
  openWorkspaceIds,
  workspaceSwitcherOpen = false,
  onToggleWorkspaceSwitcher,
  statusBanner = null,
  onStatusBannerAction,
  onDissolveCurrentWorkspace,
  onOpenWorkspace,
  onWorkspacePortalContextMenu,
  onSessionContextMenu,
  explorerViewMode = "files",
  onChangeExplorerViewMode,
  gitChangesByRoot = {},
  gitModeByRoot = {},
  gitBaseRefByRoot = {},
  gitStatusByPath = {},
  onChangeGitModeForRoot,
  onChangeGitBaseRefForRoot,
  onRefreshGitChanges,
  onSelectChangedFile,
}: SidebarProps) {
  const autoExpandedOnceRef = useRef(false);
  const workspaceTriggerRef = useRef<HTMLButtonElement | null>(null);
  const isMainWindow = windowScope.kind === "all";
  const currentWsColorMeta = currentWorkspace ? getWorkspaceColorMeta(currentWorkspace.color) : null;

  const pinnedPathKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of manualRoots) {
      set.add(scopedPathKey("", m.path, osName));
    }
    return set;
  }, [manualRoots, osName]);

  // Filter sessions according to windowScope for scoped windows.
  const scopedSessions = useMemo<RexSession[]>(() => {
    if (windowScope.kind === "all") return sessions;
    if (windowScope.kind === "host") {
      const targetHost = windowScope.host || "";
      return sessions.filter((s) => (s.host || "") === targetHost);
    }
    if (windowScope.kind === "session") {
      return sessions.filter((s) => sessionMatchesScope(s, windowScope));
    }
    return sessions;
  }, [sessions, windowScope]);

  // For Main window: compact Workspaces strip of Host/Session portals whose parent header isn't visible.
  const headerlessPortals = useMemo<WorkspaceProfile[]>(() => {
    if (!isMainWindow) return [];
    const list: WorkspaceProfile[] = [];
    for (const ws of workspaces) {
      if (ws.scope.kind === "host") {
        const wsHost = ws.scope.host || "";
        const hasLiveSessions = sessions.some((s) => (s.host || "") === wsHost);
        if (openWorkspaceIds.has(ws.id) || hasLiveSessions) {
          list.push(ws);
        }
      } else if (ws.scope.kind === "session" && !groupBySession) {
        const hasLiveSession = sessions.some((s) => sessionMatchesScope(s, ws.scope));
        if (openWorkspaceIds.has(ws.id) || hasLiveSession) {
          list.push(ws);
        }
      }
    }
    return list;
  }, [isMainWindow, workspaces, sessions, openWorkspaceIds, groupBySession]);

  // Helper: check if a live session is claimed by a saved Host or Session workspace in Main.
  const isSessionClaimedInMain = (s: RexSession): WorkspaceProfile | undefined => {
    if (!isMainWindow) return undefined;
    const bySession = findSessionWorkspace(workspaces, s);
    if (bySession) return bySession;
    return findHostWorkspace(workspaces, s.host || "");
  };

  // Unified flat list for default mode (groupBySession === false) AND Folder-scoped windows:
  const unifiedRoots = useMemo<UnifiedExplorerRoot[]>(() => {
    const byKey = new Map<string, UnifiedExplorerRoot>();
    const list: UnifiedExplorerRoot[] = [];

    // Folder-scoped window: primary folder root comes first (durable even when no Rex pane is inside it).
    if (windowScope.kind === "folder" && windowScope.path) {
      const scopeHost = windowScope.host || "";
      const scopePath = windowScope.path;
      const key = scopedPathKey(scopeHost, scopePath, osName);
      const baseName = scopePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || scopePath;

      // Find any matching active Rex session/block inside this folder for remote listing & Open-in-Rex.
      let matchedSessionId = "";
      let matchedBlockId = "";
      const matchedLabels: string[] = [];
      for (const s of sessions) {
        if ((s.host || "") !== scopeHost) continue;
        const label = s.label || s.sessionId.slice(0, 12);
        const rootMatch = (s.roots ?? []).find((r) =>
          pathWithinWorkspace(scopePath, r.path, scopeHost, osName) ||
          pathWithinWorkspace(r.path, scopePath, scopeHost, osName)
        );
        const blockMatch = (s.blocks ?? []).find(
          (b) => b.cwd && pathWithinWorkspace(scopePath, b.cwd, scopeHost, osName)
        );
        if (rootMatch || blockMatch) {
          if (!matchedSessionId) matchedSessionId = rootMatch?.sessionId || s.sessionId;
          if (!matchedBlockId) {
            matchedBlockId =
              blockMatch?.blockId || rootMatch?.blockId || rootMatch?.blockIds?.[0] || "";
          }
          if (label && !matchedLabels.includes(label)) matchedLabels.push(label);
        }
      }

      const primaryEntry: UnifiedExplorerRoot = {
        key,
        host: scopeHost,
        path: scopePath,
        name: baseName,
        rootId: `ws-primary:${key}`,
        sessionId: matchedSessionId,
        blockId: matchedBlockId,
        sessionLabels: matchedLabels,
        isPinned: false,
        isPrimaryScopedRoot: true,
      };
      byKey.set(key, primaryEntry);
      list.push(primaryEntry);

      // Append workspace-local pinned folders (deduplicated against primary root).
      for (const m of manualRoots) {
        const mk = scopedPathKey("", m.path, osName);
        if (byKey.has(mk)) continue;
        const entry: UnifiedExplorerRoot = {
          key: mk,
          host: "",
          path: m.path,
          name: m.name,
          rootId: m.rootId,
          sessionId: "",
          blockId: "",
          sessionLabels: [],
          isPinned: true,
        };
        byKey.set(mk, entry);
        list.push(entry);
      }
      return list;
    }

    for (const m of manualRoots) {
      const key = scopedPathKey("", m.path, osName);
      if (byKey.has(key)) continue;
      const portalWorkspace = isMainWindow
        ? findFolderWorkspace(workspaces, "", m.path, osName)
        : undefined;
      const entry: UnifiedExplorerRoot = {
        key,
        host: "",
        path: m.path,
        name: m.name,
        rootId: m.rootId,
        sessionId: "",
        blockId: "",
        sessionLabels: [],
        isPinned: true,
        portalWorkspace,
      };
      byKey.set(key, entry);
      list.push(entry);
    }

    // Track whether a root belongs exclusively to claimed Host/Session workspaces in Main.
    const activeSessions = isMainWindow ? sessions : scopedSessions;
    for (const s of activeSessions) {
      const sessionHost = s.host || "";
      const sessionClaim = isSessionClaimedInMain(s);
      if (sessionClaim) {
        // Roots belonging exclusively to popped-out sessions/hosts are omitted from Main;
        // if another un-popped session also has the same root, it will be added when iterating that session.
        continue;
      }
      const sessionLabel = s.label || s.sessionId.slice(0, 12);
      for (const r of s.roots ?? []) {
        const rootHost = r.host || sessionHost;
        const key = scopedPathKey(rootHost, r.path, osName);
        const existing = byKey.get(key);
        if (existing) {
          if (!existing.sessionId) {
            existing.sessionId = r.sessionId || s.sessionId;
          }
          if (!existing.blockId) {
            existing.blockId = r.blockId || r.blockIds?.[0] || "";
          }
          if (sessionLabel && !existing.sessionLabels.includes(sessionLabel)) {
            existing.sessionLabels.push(sessionLabel);
          }
          continue;
        }
        const portalWorkspace = isMainWindow
          ? findFolderWorkspace(workspaces, rootHost, r.path, osName)
          : undefined;
        const merged: UnifiedExplorerRoot = {
          key,
          host: rootHost,
          path: r.path,
          name: r.name,
          rootId: r.rootId,
          sessionId: r.sessionId || s.sessionId,
          blockId: r.blockId || r.blockIds?.[0] || "",
          sessionLabels: sessionLabel ? [sessionLabel] : [],
          isPinned: false,
          portalWorkspace,
        };
        byKey.set(key, merged);
        list.push(merged);
      }
    }
    return list;
  }, [manualRoots, sessions, scopedSessions, osName, windowScope, isMainWindow, workspaces]);

  const effectiveGroupBySession = groupBySession && windowScope.kind !== "folder";

  useEffect(() => {
    if (!treeStateLoaded || hasSavedTreeState || autoExpandedOnceRef.current) {
      return;
    }
    const allRoots: { scope: string; host: string; path: string; sessionId?: string; blockId?: string }[] = [];
    if (effectiveGroupBySession) {
      if (!pinnedCollapsed) {
        for (const m of manualRoots) {
          if (isMainWindow && findFolderWorkspace(workspaces, "", m.path, osName)) continue;
          allRoots.push({ scope: PINNED_TREE_SCOPE, host: "", path: m.path });
        }
      }
      for (const s of scopedSessions) {
        if (isSessionClaimedInMain(s)) continue;
        const sessionHost = s.host || "";
        if (collapsedSessions[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          const rHost = r.host || sessionHost;
          if (isMainWindow && findFolderWorkspace(workspaces, rHost, r.path, osName)) continue;
          allRoots.push({
            scope,
            host: rHost,
            path: r.path,
            sessionId: r.sessionId || s.sessionId,
            blockId: r.blockId || r.blockIds?.[0] || "",
          });
        }
      }
    } else {
      for (const r of unifiedRoots) {
        if (r.portalWorkspace) continue;
        allRoots.push({
          scope: "",
          host: r.host,
          path: r.path,
          sessionId: r.sessionId,
          blockId: r.blockId,
        });
      }
    }
    const anyExpanded = Object.values(expandedDirs).some(Boolean);
    if (anyExpanded) {
      autoExpandedOnceRef.current = true;
      return;
    }
    if (allRoots.length > 0) {
      autoExpandedOnceRef.current = true;
      const first = allRoots[0];
      onAutoExpandRoot(first.scope, first.host, first.path, first.sessionId, first.blockId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treeStateLoaded, hasSavedTreeState, effectiveGroupBySession, scopedSessions.length, unifiedRoots.length, manualRoots.length]);

  const toggleSession = (sessionKey: string) => {
    onToggleSession(sessionKey);
  };

  const makeRootEntry = (path: string, name: string): FileEntry => ({
    name,
    path,
    isDir: true,
    size: 0,
    modTime: 0,
    ext: "",
    isHidden: false,
    isIgnored: false,
  });

  const mod = modKeyLabel(osName);
  const isConnecting = rexConnecting && !rexConnected;

  // Enable "Collapse Folders" only when at least one currently visible root is expanded.
  let hasExpandedDirs = false;
  if (effectiveGroupBySession) {
    if (!pinnedCollapsed) {
      for (const m of manualRoots) {
        if (isMainWindow && findFolderWorkspace(workspaces, "", m.path, osName)) continue;
        if (expandedDirs[treeNodeKey(PINNED_TREE_SCOPE, "", m.path, osName)]) {
          hasExpandedDirs = true;
          break;
        }
      }
    }
    if (!hasExpandedDirs) {
      for (const s of scopedSessions) {
        if (isSessionClaimedInMain(s)) continue;
        const sessionHost = s.host || "";
        if (collapsedSessions[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          const rHost = r.host || sessionHost;
          if (isMainWindow && findFolderWorkspace(workspaces, rHost, r.path, osName)) continue;
          const rootKey = treeNodeKey(scope, rHost, r.path, osName);
          if (expandedDirs[rootKey]) {
            hasExpandedDirs = true;
            break;
          }
        }
        if (hasExpandedDirs) break;
      }
    }
  } else {
    for (const r of unifiedRoots) {
      if (r.portalWorkspace) continue;
      const rootKey = treeNodeKey("", r.host, r.path, osName);
      if (expandedDirs[rootKey]) {
        hasExpandedDirs = true;
        break;
      }
    }
  }

  const hasAnyContent = effectiveGroupBySession
    ? scopedSessions.length > 0 || manualRoots.length > 0 || headerlessPortals.length > 0
    : unifiedRoots.length > 0 || headerlessPortals.length > 0 || (isMainWindow && sessions.length > 0);

  // Deduplicated visible local roots for the Explorer Changes view (keeps separate worktrees separate!)
  const visibleLocalRoots = useMemo(() => {
    const seen = new Set<string>();
    const list: { path: string; name: string; key: string }[] = [];
    const add = (p: string, name: string) => {
      const k = scopedPathKey("", p, osName);
      if (seen.has(k)) return;
      seen.add(k);
      list.push({ path: p, name, key: k });
    };
    for (const r of unifiedRoots) {
      if (r.host || r.portalWorkspace) continue;
      add(r.path, r.name);
    }
    return list;
  }, [unifiedRoots, osName]);

  const totalGitChangedCount = useMemo(() => {
    const seenRepos = new Set<string>();
    let total = 0;
    for (const r of visibleLocalRoots) {
      const info = gitChangesByRoot[r.key];
      if (!info?.isRepo) continue;
      const repoKey = scopedPathKey("", info.repoRoot || r.path, osName);
      if (seenRepos.has(repoKey)) continue;
      seenRepos.add(repoKey);
      total += (info.files ?? []).length;
    }
    return total;
  }, [visibleLocalRoots, gitChangesByRoot, osName]);

  const hasAnyGitRepo = useMemo(
    () => visibleLocalRoots.some((r) => Boolean(gitChangesByRoot[r.key]?.isRepo)),
    [visibleLocalRoots, gitChangesByRoot]
  );

  // On Main in unified mode, separate workspace portal rows cleanly into the Workspaces section
  // above the Explorer file tree.
  const mainPortalWorkspaces = useMemo<WorkspaceProfile[]>(() => {
    if (!isMainWindow) return [];
    const seen = new Set<string>();
    const list: WorkspaceProfile[] = [];
    for (const ws of headerlessPortals) {
      if (seen.has(ws.id)) continue;
      seen.add(ws.id);
      list.push(ws);
    }
    if (!effectiveGroupBySession) {
      for (const r of unifiedRoots) {
        if (!r.portalWorkspace || seen.has(r.portalWorkspace.id)) continue;
        seen.add(r.portalWorkspace.id);
        list.push(r.portalWorkspace);
      }
    }
    return list;
  }, [isMainWindow, headerlessPortals, effectiveGroupBySession, unifiedRoots]);

  const unifiedFileRoots = useMemo(
    () => unifiedRoots.filter((r) => !r.portalWorkspace),
    [unifiedRoots]
  );

  const isChangesView = explorerViewMode === "changes";

  const explorerActionButtons = (
    <div className="flex items-center gap-0.5 shrink-0">
      <button
        type="button"
        onClick={onAddManualFolder}
        title="Pin local folder"
        className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
      >
        <Pin className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onRefreshRex}
        title="Refresh Rex sessions"
        className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
      >
        <RefreshCw className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onCollapseAllDirs}
        disabled={!hasExpandedDirs}
        title="Collapse Folders in Explorer"
        aria-label="Collapse Folders in Explorer"
        className={`p-1 rounded transition-colors ${
          hasExpandedDirs
            ? "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
            : "text-[var(--text-muted)] opacity-35 cursor-default"
        }`}
      >
        <CopyMinus className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  const handleClickWorkspaceTrigger = () => {
    if (!onToggleWorkspaceSwitcher) return;
    const rect = workspaceTriggerRef.current?.getBoundingClientRect();
    onToggleWorkspaceSwitcher(
      rect ? { left: Math.round(rect.left), top: Math.round(rect.bottom + 6) } : { left: 12, top: 82 }
    );
  };

  return (
    <aside
      data-position={position}
      style={{ width: `${width}px` }}
      className="h-full shrink-0 bg-[var(--bg-surface)] rounded-lg border border-[var(--border-card)] flex flex-col select-none overflow-hidden"
    >
      {/* Top Workspace Switcher header */}
      {onToggleWorkspaceSwitcher && (
        <div className="px-2 py-2 border-b border-[var(--border-subtle)] shrink-0">
          <button
            ref={workspaceTriggerRef}
            data-workspace-switcher-trigger="true"
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClickWorkspaceTrigger}
            title={
              currentWorkspace
                ? `Workspace: ${currentWorkspace.name} (${mod}+Shift+W to switch or customize)`
                : `All Workspaces (${mod}+Shift+W to switch or create a workspace)`
            }
            style={
              currentWorkspace && currentWsColorMeta && currentWorkspace.color !== "none"
                ? {
                    backgroundColor: currentWsColorMeta.soft,
                    borderColor: currentWsColorMeta.border,
                  }
                : undefined
            }
            className={`w-full h-[32px] px-2.5 rounded-md border flex items-center justify-between gap-2 transition-colors cursor-pointer ${
              currentWorkspace
                ? currentWorkspace.color && currentWorkspace.color !== "none"
                  ? "text-[var(--text-heading)] font-medium hover:brightness-110"
                  : workspaceSwitcherOpen
                    ? "bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-heading)] font-medium"
                    : "bg-[var(--bg-panel)] border-[var(--border-card)] text-[var(--text-heading)] font-medium hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
                : workspaceSwitcherOpen
                  ? "bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-heading)]"
                  : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {currentWorkspace ? (
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      currentWsColorMeta && currentWorkspace.color !== "none"
                        ? currentWsColorMeta.dot
                        : "var(--accent)",
                  }}
                />
              ) : (
                <Layers className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              )}
              <span className="text-[13px] font-medium truncate">
                {currentWorkspace ? currentWorkspace.name : "All Workspaces"}
              </span>
            </span>

            <span className="flex items-center gap-1.5 shrink-0">
              {!currentWorkspace && workspaces.length > 0 && (
                <span className="text-[10.5px] font-mono leading-none px-1.5 py-0.5 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                  {workspaces.length}
                </span>
              )}
              <ChevronsUpDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </span>
          </button>
        </div>
      )}

      {/* VS Code-style connected icon tab bar (Files | Changes) */}
      {onChangeExplorerViewMode && (
        <div
          role="tablist"
          aria-label="Sidebar views"
          className="h-[38px] flex items-stretch bg-[var(--bg-base)]/80 border-b border-[var(--border-subtle)] shrink-0"
        >
          {/* Files tab */}
          <button
            type="button"
            role="tab"
            aria-selected={!isChangesView}
            aria-label="Files"
            title="Explorer (Files)"
            onClick={() => onChangeExplorerViewMode("files")}
            className={`relative w-[44px] flex items-center justify-center transition-colors cursor-pointer ${
              !isChangesView
                ? "h-[39px] -mt-px -mb-px bg-[var(--bg-surface)] text-[var(--text-heading)] rounded-tr-[9px] border-t border-r border-[var(--border-subtle)] z-10"
                : "h-full text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]/45"
            }`}
          >
            <Files className="w-[18px] h-[18px]" strokeWidth={1.65} />
            {!isChangesView && (
              <svg
                aria-hidden="true"
                width="9"
                height="9"
                viewBox="0 0 9 9"
                className="pointer-events-none absolute bottom-0 -right-[8px]"
              >
                <path
                  d="M 0 0 L 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5 L 9 9 L 0 9 Z"
                  fill="var(--bg-surface)"
                />
                <path
                  d="M 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5"
                  fill="none"
                  stroke="var(--border-subtle)"
                  strokeWidth="1"
                />
              </svg>
            )}
          </button>

          {/* Changes tab */}
          <button
            type="button"
            role="tab"
            aria-selected={isChangesView}
            aria-label={
              totalGitChangedCount > 0 ? `Changes (${totalGitChangedCount})` : "Changes"
            }
            title={
              totalGitChangedCount > 0
                ? `Source Control (${totalGitChangedCount} ${
                    totalGitChangedCount === 1 ? "change" : "changes"
                  })`
                : "Source Control (Changes)"
            }
            onClick={() => onChangeExplorerViewMode("changes")}
            className={`relative w-[44px] flex items-center justify-center transition-colors cursor-pointer ${
              isChangesView
                ? "h-[39px] -mt-px -mb-px bg-[var(--bg-surface)] text-[var(--text-heading)] rounded-t-[9px] border-t border-l border-r border-[var(--border-subtle)] z-10"
                : "h-full text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]/45"
            }`}
          >
            <GitBranch className="w-[18px] h-[18px]" strokeWidth={1.65} />
            {totalGitChangedCount > 0 && (
              <span className="absolute bottom-[5px] right-[5px] min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--accent)] text-[var(--bg-base)] font-mono text-[9.5px] font-bold leading-[15px] flex items-center justify-center shadow-sm">
                {totalGitChangedCount > 99 ? "99+" : totalGitChangedCount}
              </span>
            )}
            {isChangesView && (
              <>
                <svg
                  aria-hidden="true"
                  width="9"
                  height="9"
                  viewBox="0 0 9 9"
                  style={{ transform: "scaleX(-1)" }}
                  className="pointer-events-none absolute bottom-0 -left-[8px]"
                >
                  <path
                    d="M 0 0 L 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5 L 9 9 L 0 9 Z"
                    fill="var(--bg-surface)"
                  />
                  <path
                    d="M 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5"
                    fill="none"
                    stroke="var(--border-subtle)"
                    strokeWidth="1"
                  />
                </svg>
                <svg
                  aria-hidden="true"
                  width="9"
                  height="9"
                  viewBox="0 0 9 9"
                  className="pointer-events-none absolute bottom-0 -right-[8px]"
                >
                  <path
                    d="M 0 0 L 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5 L 9 9 L 0 9 Z"
                    fill="var(--bg-surface)"
                  />
                  <path
                    d="M 0.5 0 L 0.5 0.5 A 8 8 0 0 0 8.5 8.5 L 9 8.5"
                    fill="none"
                    stroke="var(--border-subtle)"
                    strokeWidth="1"
                  />
                </svg>
              </>
            )}
          </button>
        </div>
      )}

      {/* Calm inline banner for disconnected remote host or ended Rex session */}
      {statusBanner && (
        <div
          className={`mx-2 mt-2 px-2.5 py-2 rounded-md border text-xs space-y-1.5 shrink-0 ${
            statusBanner.tone === "warning"
              ? "bg-[#f59e0b]/10 border-[#f59e0b]/35 text-[var(--text-primary)]"
              : "bg-[var(--bg-panel)] border-[var(--border-strong)] text-[var(--text-primary)]"
          }`}
        >
          <div className="flex items-start gap-1.5">
            {statusBanner.tone === "warning" ? (
              <AlertTriangle className="w-3.5 h-3.5 text-[#f59e0b] shrink-0 mt-0.5" />
            ) : (
              <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className="font-medium text-[var(--text-heading)] leading-snug">
                {statusBanner.title}
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)] leading-snug mt-0.5">
                {statusBanner.detail}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 pt-0.5">
            {onStatusBannerAction && (
              <button
                type="button"
                onClick={onStatusBannerAction}
                className="px-2 py-1 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[11.5px] font-medium text-[var(--accent-text)] hover:brightness-110 cursor-pointer"
              >
                {statusBanner.actionLabel}
              </button>
            )}
            {onDissolveCurrentWorkspace && (
              <button
                type="button"
                onClick={onDissolveCurrentWorkspace}
                className="px-2 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Return to Main
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main scrollable Explorer tree OR flat cardless Changes view */}
      {explorerViewMode === "changes" ? (
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          {/* Changes section header matching Explorer header */}
          <div className="flex items-center justify-between px-3 pt-2 pb-1">
            <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Changes
            </span>
            {onRefreshGitChanges && (
              <button
                type="button"
                onClick={() => onRefreshGitChanges()}
                title="Refresh Git changes"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="divide-y divide-[var(--border-subtle)]">
          {visibleLocalRoots.length === 0 ? (
            <div className="px-3 py-3 text-xs text-[var(--text-muted)]">
              No local workspace folders open. Pin a folder or open a Rex terminal to inspect git changes.
            </div>
          ) : !hasAnyGitRepo ? (
            <div className="px-3 py-3 text-xs text-[var(--text-muted)] space-y-2">
              <div>No Git repositories detected in the current workspace roots.</div>
              {onRefreshGitChanges && (
                <button
                  type="button"
                  onClick={() => onRefreshGitChanges()}
                  className="px-2.5 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Refresh Git Status
                </button>
              )}
            </div>
          ) : (
            (() => {
              const seenRepos = new Set<string>();
              return visibleLocalRoots.map((root) => {
                const info = gitChangesByRoot[root.key];
                if (!info?.isRepo) return null;
                const repoKey = scopedPathKey("", info.repoRoot || root.path, osName);
                if (seenRepos.has(repoKey)) return null;
                seenRepos.add(repoKey);

                const activeMode =
                  gitModeByRoot[root.key] ??
                  (info.mode as "working" | "staged" | "branch") ??
                  "working";
                const activeRef =
                  gitBaseRefByRoot[root.key] ?? info.activeBaseRef ?? info.defaultBaseRef ?? "";
                const files = info.files ?? [];
                const refs = info.availableRefs ?? [];
                const displayName =
                  (info.repoRoot || root.path).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ||
                  root.name;

                return (
                  <div key={repoKey} className="py-1.5">
                    {/* Repo / Worktree header (flat, flush with sidebar) */}
                    <div className="px-3 pb-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <GitBranch className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                          <span
                            title={info.repoRoot || root.path}
                            className="text-[12.5px] font-medium text-[var(--text-heading)] truncate"
                          >
                            {displayName}
                          </span>
                          {info.isWorktree && (
                            <span
                              title="Linked Git Worktree"
                              className="text-[9.5px] uppercase tracking-wider font-semibold px-1.5 py-0.2 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] shrink-0"
                            >
                              WT
                            </span>
                          )}
                        </div>
                        {files.length > 0 && (
                          <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">
                            <span className="text-[#4ade80]">+{info.totalAdded}</span>{" "}
                            <span className="text-[#f87171]">-{info.totalRemoved}</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1.5 text-[11px] font-mono text-[var(--text-secondary)]">
                        <span className="truncate" title={`Branch: ${info.branch}`}>
                          {info.branch}
                        </span>
                        <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                          {files.length} {files.length === 1 ? "file" : "files"}
                        </span>
                      </div>

                      {/* Mode switcher: Working | Staged | Branch */}
                      <div className="flex items-center gap-1 pt-0.5">
                        <div className="flex-1 grid grid-cols-3 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11px]">
                          {(
                            [
                              { id: "working", label: "Working" },
                              { id: "staged", label: "Staged" },
                              { id: "branch", label: "Branch" },
                            ] as const
                          ).map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => onChangeGitModeForRoot?.(root.path, m.id)}
                              className={`py-0.5 rounded text-center transition-colors cursor-pointer ${
                                activeMode === m.id
                                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Base branch / ref picker when in Branch mode */}
                      {activeMode === "branch" && (
                        <div className="flex items-center gap-1.5 text-[11px] pt-0.5">
                          <span className="text-[var(--text-muted)] shrink-0">vs</span>
                          <select
                            value={activeRef || refs[0] || ""}
                            onChange={(e) => onChangeGitBaseRefForRoot?.(root.path, e.target.value)}
                            aria-label="Comparison base ref"
                            className="flex-1 min-w-0 h-6 rounded bg-[var(--bg-base)] border border-[var(--border-strong)] px-1.5 text-[11px] font-mono text-[var(--text-heading)] focus:outline-none focus:border-[var(--accent)] cursor-pointer"
                          >
                            {refs.map((ref) => (
                              <option key={ref} value={ref}>
                                {ref}
                              </option>
                            ))}
                            {activeRef && !refs.includes(activeRef) && (
                              <option value={activeRef}>{activeRef}</option>
                            )}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* Changed file rows (flush full-width like Files tree) */}
                    {files.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-[var(--text-muted)] italic">
                        {activeMode === "staged"
                          ? "No staged changes"
                          : activeMode === "branch"
                            ? `No unmerged changes vs ${info.activeBaseRef || "base"}`
                            : "Working tree clean"}
                      </div>
                    ) : (
                      <div className="pb-0.5">
                        {files.map((f) => {
                          const fileKey = scopedPathKey("", f.path, osName);
                          const isActive = activeTabId === fileKey;
                          const slashIdx = f.relPath.lastIndexOf("/");
                          const dirLabel = slashIdx >= 0 ? f.relPath.slice(0, slashIdx) : "";
                          const syntheticEntry: FileEntry = {
                            name: f.name,
                            path: f.path,
                            isDir: false,
                            size: 0,
                            modTime: 0,
                            ext: f.ext,
                            isHidden: f.name.startsWith("."),
                            isIgnored: false,
                          };
                          return (
                            <div
                              key={f.relPath}
                              role="button"
                              tabIndex={0}
                              onClick={() =>
                                onSelectChangedFile?.(
                                  info.repoRoot || root.path,
                                  f,
                                  activeMode,
                                  activeRef,
                                  false
                                )
                              }
                              onDoubleClick={() =>
                                onSelectChangedFile?.(
                                  info.repoRoot || root.path,
                                  f,
                                  activeMode,
                                  activeRef,
                                  true
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onSelectChangedFile?.(
                                    info.repoRoot || root.path,
                                    f,
                                    activeMode,
                                    activeRef,
                                    e.key === "Enter"
                                  );
                                }
                              }}
                              onContextMenu={(e) =>
                                onContextMenu(e, syntheticEntry, info.repoRoot || root.path, "")
                              }
                              title={`${f.relPath}${
                                f.oldRelPath ? ` (renamed from ${f.oldRelPath})` : ""
                              }`}
                              className={`group flex items-center gap-1.5 h-[26px] px-3 text-[13px] cursor-pointer transition-colors ${
                                isActive
                                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                                  : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
                              }`}
                            >
                              <FileIcon name={f.name} ext={f.ext} className="w-4 h-4 shrink-0" />
                              <div className="min-w-0 flex-1 flex items-baseline gap-1.5">
                                <span
                                  className={`truncate ${
                                    f.status === "D" ? "line-through opacity-75" : ""
                                  }`}
                                >
                                  {f.name}
                                </span>
                                {dirLabel && (
                                  <span className="text-[11px] text-[var(--text-muted)] truncate">
                                    {dirLabel}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10.5px]">
                                {f.isBinary ? (
                                  <span className="text-[var(--text-muted)]">bin</span>
                                ) : (
                                  <>
                                    {f.added > 0 && (
                                      <span className="text-[#4ade80]">+{f.added}</span>
                                    )}
                                    {f.removed > 0 && (
                                      <span className="text-[#f87171]">-{f.removed}</span>
                                    )}
                                  </>
                                )}
                                <span
                                  className={`w-3 text-center font-semibold ${gitStatusColorClass(
                                    f.status
                                  )}`}
                                >
                                  {f.status}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              });
            })()
          )}
          </div>
        </div>
      ) : (
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-2 space-y-2.5">
        {/* Workspaces section in Main, cleanly separated from the Explorer file tree */}
        {isMainWindow && mainPortalWorkspaces.length > 0 && (
          <div className="space-y-0.5">
            <div className="px-2.5 pb-0.5 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Workspaces
            </div>
            {mainPortalWorkspaces.map((ws) => (
              <WorkspacePortalRow
                key={ws.id}
                workspace={ws}
                isOpen={openWorkspaceIds.has(ws.id)}
                onOpen={onOpenWorkspace}
                onContextMenu={onWorkspacePortalContextMenu}
              />
            ))}
          </div>
        )}

        {hasAnyContent ? (
          effectiveGroupBySession ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-2.5 -mb-1.5">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Explorer
                </span>
                {explorerActionButtons}
              </div>
              {manualRoots.length > 0 && (
                <div className="space-y-0.5">
                  <div className="group flex items-center justify-between px-2.5 py-1.5 hover:bg-[var(--bg-hover)] transition-colors">
                    <button
                      type="button"
                      onClick={onTogglePinnedCollapsed}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {pinnedCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <Pin className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-medium text-[var(--text-secondary)] truncate">
                        Pinned Folders
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddManualFolder();
                      }}
                      title="Pin local folder"
                      className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {!pinnedCollapsed && (
                    <div>
                      {manualRoots.map((root) => {
                        const portalWs = isMainWindow
                          ? findFolderWorkspace(workspaces, "", root.path, osName)
                          : undefined;
                        if (portalWs) {
                          return (
                            <WorkspacePortalRow
                              key={`portal:${root.rootId}`}
                              workspace={portalWs}
                              isOpen={openWorkspaceIds.has(portalWs.id)}
                              indented
                              onOpen={onOpenWorkspace}
                              onContextMenu={onWorkspacePortalContextMenu}
                            />
                          );
                        }
                        const rootKey = treeNodeKey(PINNED_TREE_SCOPE, "", root.path, osName);
                        const isRootExpanded = !!expandedDirs[rootKey];
                        return (
                          <div key={root.rootId}>
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => onToggleDir(PINNED_TREE_SCOPE, "", root.path)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onToggleDir(PINNED_TREE_SCOPE, "", root.path);
                                }
                              }}
                              onContextMenu={(e) =>
                                onContextMenu(e, makeRootEntry(root.path, root.name), root.path, "")
                              }
                              title={root.path}
                              className="group flex items-center justify-between pl-4 pr-2.5 h-[27px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isRootExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                )}
                                <FileIcon name={root.name} isDir isOpen={isRootExpanded} />
                                <span className="text-[13.5px] font-medium text-[var(--text-heading)] truncate">
                                  {root.name}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRemoveManualRoot(root.path);
                                }}
                                title="Unpin folder"
                                className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            {isRootExpanded && (
                              <TreeNodes
                                scope={PINNED_TREE_SCOPE}
                                host=""
                                sessionId=""
                                blockId=""
                                dirPath={root.path}
                                rootPath={root.path}
                                depth={1}
                                osName={osName}
                                activeTabId={activeTabId}
                                dirCache={dirCache}
                                expandedDirs={expandedDirs}
                                gitStatusByPath={gitStatusByPath}
                                onToggleDir={onToggleDir}
                                onSelectFile={onSelectFile}
                                onContextMenu={onContextMenu}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {scopedSessions.map((session) => {
                const sessionHost = session.host || "";
                const sessionKey = `${sessionHost}::${session.sessionId}`;

                // In Main: sessions belonging to a Host workspace are represented in the Workspaces strip;
                // sessions claimed by a Session workspace collapse in-place into a portal button.
                if (isMainWindow) {
                  const hostWs = findHostWorkspace(workspaces, sessionHost);
                  if (hostWs) {
                    return null;
                  }
                  const sessionWs = findSessionWorkspace(workspaces, session);
                  if (sessionWs) {
                    return (
                      <WorkspacePortalRow
                        key={`portal:${sessionKey}`}
                        workspace={sessionWs}
                        isOpen={openWorkspaceIds.has(sessionWs.id)}
                        onOpen={onOpenWorkspace}
                        onContextMenu={onWorkspacePortalContextMenu}
                      />
                    );
                  }
                }

                const scope = sessionTreeScope(sessionHost, session.sessionId);
                const isSessionCollapsed = !!collapsedSessions[sessionKey];
                const roots = session.roots ?? [];

                return (
                  <div key={sessionKey} className="space-y-0.5">
                    <div
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSessionContextMenu(e, session);
                      }}
                      className="group flex items-center justify-between px-2.5 py-1.5 hover:bg-[var(--bg-hover)] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSession(sessionKey)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {isSessionCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        )}
                        <span className="text-xs font-medium text-[var(--text-secondary)] truncate">
                          {session.label || session.sessionId.slice(0, 12)}
                        </span>
                        {sessionHost && (
                          <span
                            title={`Remote host: ${sessionHost}`}
                            className="text-[10.5px] font-mono leading-[1.3] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] shrink-0"
                          >
                            {sessionHost}
                          </span>
                        )}
                      </button>

                      {sessionHost && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onHideRemoteHost(sessionHost);
                            }}
                            title={`Hide remote host "${sessionHost}" (re-enable in Settings)`}
                            className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {!isSessionCollapsed && (
                      <div>
                        {roots.length === 0 ? (
                          <div className="px-7 py-1 text-xs text-[var(--text-muted)] italic">
                            {sessionHost ? "No working directory detected" : "No local working directory detected"}
                          </div>
                        ) : (
                          roots.map((root) => {
                            const rootHost = root.host || sessionHost;
                            const portalWs = isMainWindow
                              ? findFolderWorkspace(workspaces, rootHost, root.path, osName)
                              : undefined;
                            if (portalWs) {
                              return (
                                <WorkspacePortalRow
                                  key={`portal:${sessionKey}:${root.rootId}`}
                                  workspace={portalWs}
                                  isOpen={openWorkspaceIds.has(portalWs.id)}
                                  indented
                                  onOpen={onOpenWorkspace}
                                  onContextMenu={onWorkspacePortalContextMenu}
                                />
                              );
                            }

                            const rootSessionId = root.sessionId || session.sessionId;
                            const rootBlockId = root.blockId || root.blockIds?.[0] || "";
                            const rootKey = treeNodeKey(scope, rootHost, root.path, osName);
                            const isRootExpanded = !!expandedDirs[rootKey];
                            const isPinned = !rootHost && pinnedPathKeys.has(scopedPathKey("", root.path, osName));

                            return (
                              <div key={`${sessionKey}:${root.rootId}`}>
                                <div
                                  role="button"
                                  tabIndex={0}
                                  onClick={() => onToggleDir(scope, rootHost, root.path, rootSessionId, rootBlockId)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      onToggleDir(scope, rootHost, root.path, rootSessionId, rootBlockId);
                                    }
                                  }}
                                  onContextMenu={(e) =>
                                    onContextMenu(
                                      e,
                                      makeRootEntry(root.path, root.name),
                                      root.path,
                                      rootHost,
                                      rootSessionId,
                                      rootBlockId
                                    )
                                  }
                                  title={rootHost ? `[${rootHost}] ${root.path}` : root.path}
                                  className="flex items-center justify-between pl-4 pr-2.5 h-[27px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {isRootExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                    )}
                                    <FileIcon name={root.name} isDir isOpen={isRootExpanded} />
                                    <span className="text-[13.5px] font-medium text-[var(--text-heading)] truncate">
                                      {root.name}
                                    </span>
                                  </div>
                                  {isPinned && (
                                    <Pin
                                      aria-label="Pinned"
                                      className="w-3 h-3 text-[var(--text-muted)] shrink-0"
                                    />
                                  )}
                                </div>

                                {isRootExpanded && (
                                  <TreeNodes
                                    scope={scope}
                                    host={rootHost}
                                    sessionId={rootSessionId}
                                    blockId={rootBlockId}
                                    dirPath={root.path}
                                    rootPath={root.path}
                                    depth={1}
                                    osName={osName}
                                    activeTabId={activeTabId}
                                    dirCache={dirCache}
                                    expandedDirs={expandedDirs}
                                    gitStatusByPath={gitStatusByPath}
                                    onToggleDir={onToggleDir}
                                    onSelectFile={onSelectFile}
                                    onContextMenu={onContextMenu}
                                  />
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : unifiedFileRoots.length === 0 ? (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-2.5 pb-0.5">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Explorer
                </span>
                {explorerActionButtons}
              </div>
              {mainPortalWorkspaces.length === 0 && (
                <div className="px-4 py-1 text-xs text-[var(--text-muted)] italic">
                  No working directory detected
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-2.5 pb-0.5">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Explorer
                </span>
                {explorerActionButtons}
              </div>
              {unifiedFileRoots.map((root) => {

                const rootKey = treeNodeKey("", root.host, root.path, osName);
                const isRootExpanded = !!expandedDirs[rootKey];
                const contextSessionId = root.sessionLabels.length === 1 ? root.sessionId : "";
                const baseTitle = root.host ? `[${root.host}] ${root.path}` : root.path;
                const fullTitle =
                  root.sessionLabels.length > 1
                    ? `${baseTitle}\nRex sessions: ${root.sessionLabels.join(", ")}`
                    : baseTitle;

                return (
                  <div key={root.key}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => onToggleDir("", root.host, root.path, root.sessionId, root.blockId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onToggleDir("", root.host, root.path, root.sessionId, root.blockId);
                        }
                      }}
                      onContextMenu={(e) =>
                        onContextMenu(
                          e,
                          makeRootEntry(root.path, root.name),
                          root.path,
                          root.host,
                          contextSessionId,
                          root.blockId
                        )
                      }
                      title={fullTitle}
                      className="group flex items-center justify-between pl-2.5 pr-2.5 h-[27px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isRootExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        )}
                        <FileIcon name={root.name} isDir isOpen={isRootExpanded} />
                        <span className="text-[13.5px] font-medium text-[var(--text-heading)] truncate">
                          {root.name}
                        </span>
                        {root.host && (
                          <span
                            title={`Remote host: ${root.host}`}
                            className="text-[10.5px] font-mono leading-[1.3] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] shrink-0"
                          >
                            {root.host}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {root.isPinned && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveManualRoot(root.path);
                            }}
                            title="Pinned folder (click to unpin)"
                            className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] transition-colors cursor-pointer"
                          >
                            <Pin className="w-3 h-3" />
                          </button>
                        )}
                        {root.host && isMainWindow && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onHideRemoteHost(root.host);
                            }}
                            title={`Hide remote host "${root.host}" (re-enable in Settings)`}
                            className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isRootExpanded && (
                      <TreeNodes
                        scope=""
                        host={root.host}
                        sessionId={root.sessionId}
                        contextSessionId={contextSessionId}
                        blockId={root.blockId}
                        dirPath={root.path}
                        rootPath={root.path}
                        depth={1}
                        osName={osName}
                        activeTabId={activeTabId}
                        dirCache={dirCache}
                        expandedDirs={expandedDirs}
                        gitStatusByPath={gitStatusByPath}
                        onToggleDir={onToggleDir}
                        onSelectFile={onSelectFile}
                        onContextMenu={onContextMenu}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="px-3.5 py-3 mx-2.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] space-y-2">
            <div className="font-medium text-[var(--text-heading)]">
              {rexConnected
                ? "No active Rex sessions"
                : isConnecting
                  ? "Connecting to Rex..."
                  : rexFound
                    ? "Rex is not running"
                    : "Rex CLI not detected"}
            </div>
            <p className="text-xs leading-relaxed">
              {isConnecting
                ? "Checking local Rex sessions..."
                : "Open a terminal in Rex to track its workspace automatically, or pin a local folder."}
            </p>
            <button
              type="button"
              onClick={onAddManualFolder}
              className="mt-1 px-3 py-1.5 w-full rounded border border-dashed border-[var(--border-strong)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer text-center"
            >
              + Open Local Folder
            </button>
          </div>
        )}
      </div>
      )}
    </aside>
  );
}
