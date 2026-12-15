import React, { useEffect, useMemo, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  CopyMinus,
  Eye,
  EyeOff,
  FolderPlus,
  Pin,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { FileEntry, ManualRoot, RexSession } from "../../bindings/loupe-for-rex/models";
import { FileIcon } from "../lib/fileIcons";
import {
  modKeyLabel,
  PINNED_TREE_SCOPE,
  scopedPathKey,
  sessionTreeScope,
  treeNodeKey,
} from "../lib/platform";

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
  showIgnored: boolean;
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
  onToggleIgnored: () => void;
  onRefreshRex: () => void;
  onCollapseAllDirs: () => void;
  onAddManualFolder: () => void;
  onRemoveManualRoot: (path: string) => void;
  onOpenQuickOpen: () => void;
  onTogglePinnedCollapsed: () => void;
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
                className={`truncate${
                  entry.isIgnored ? " opacity-65 group-hover:opacity-90 transition-opacity" : ""
                }`}
              >
                {entry.name}
              </span>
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
  showIgnored,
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
  onToggleIgnored,
  onRefreshRex,
  onCollapseAllDirs,
  onAddManualFolder,
  onRemoveManualRoot,
  onOpenQuickOpen,
  onTogglePinnedCollapsed,
}: SidebarProps) {
  const autoExpandedOnceRef = useRef(false);

  const pinnedPathKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of manualRoots) {
      set.add(scopedPathKey("", m.path, osName));
    }
    return set;
  }, [manualRoots, osName]);

  // Unified flat list for default mode (groupBySession === false):
  // pinned folders first (deduplicated with any matching active Rex folder),
  // followed by remaining deduplicated active Rex folders.
  const unifiedRoots = useMemo<UnifiedExplorerRoot[]>(() => {
    const byKey = new Map<string, UnifiedExplorerRoot>();
    const list: UnifiedExplorerRoot[] = [];

    for (const m of manualRoots) {
      const key = scopedPathKey("", m.path, osName);
      if (byKey.has(key)) continue;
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
      };
      byKey.set(key, entry);
      list.push(entry);
    }

    for (const s of sessions) {
      const sessionHost = s.host || "";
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
        };
        byKey.set(key, merged);
        list.push(merged);
      }
    }
    return list;
  }, [manualRoots, sessions, osName]);

  useEffect(() => {
    if (!treeStateLoaded || hasSavedTreeState || autoExpandedOnceRef.current) {
      return;
    }
    const allRoots: { scope: string; host: string; path: string; sessionId?: string; blockId?: string }[] = [];
    if (groupBySession) {
      if (!pinnedCollapsed) {
        for (const m of manualRoots) {
          allRoots.push({ scope: PINNED_TREE_SCOPE, host: "", path: m.path });
        }
      }
      for (const s of sessions) {
        const sessionHost = s.host || "";
        if (collapsedSessions[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          allRoots.push({
            scope,
            host: r.host || sessionHost,
            path: r.path,
            sessionId: r.sessionId || s.sessionId,
            blockId: r.blockId || r.blockIds?.[0] || "",
          });
        }
      }
    } else {
      for (const r of unifiedRoots) {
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
  }, [treeStateLoaded, hasSavedTreeState, groupBySession, sessions.length, unifiedRoots.length, manualRoots.length]);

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
  if (groupBySession) {
    if (!pinnedCollapsed) {
      for (const m of manualRoots) {
        if (expandedDirs[treeNodeKey(PINNED_TREE_SCOPE, "", m.path, osName)]) {
          hasExpandedDirs = true;
          break;
        }
      }
    }
    if (!hasExpandedDirs) {
      for (const s of sessions) {
        const sessionHost = s.host || "";
        if (collapsedSessions[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          const rootKey = treeNodeKey(scope, r.host || sessionHost, r.path, osName);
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
      const rootKey = treeNodeKey("", r.host, r.path, osName);
      if (expandedDirs[rootKey]) {
        hasExpandedDirs = true;
        break;
      }
    }
  }

  const hasAnyContent = groupBySession
    ? sessions.length > 0 || manualRoots.length > 0
    : unifiedRoots.length > 0 || sessions.length > 0;

  return (
    <aside
      data-position={position}
      style={{ width: `${width}px` }}
      className="h-full shrink-0 bg-[var(--bg-surface)] rounded-lg border border-[var(--border-card)] flex flex-col select-none overflow-hidden"
    >
      {/* Top sidebar header */}
      <div className="h-10 px-3 flex items-center justify-between border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-medium tracking-[0.08em] text-[var(--text-secondary)] uppercase">
            Explorer
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenQuickOpen}
            title={`Quick Open (${mod}+P)`}
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleIgnored}
            title={showIgnored ? "Hide git-ignored files" : "Show git-ignored files"}
            className={`p-1.5 rounded transition-colors cursor-pointer ${
              showIgnored
                ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {showIgnored ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onAddManualFolder}
            title="Pin local folder"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onRefreshRex}
            title="Refresh Rex sessions"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onCollapseAllDirs}
            disabled={!hasExpandedDirs}
            title="Collapse Folders in Explorer"
            aria-label="Collapse Folders in Explorer"
            className={`p-1.5 rounded transition-colors ${
              hasExpandedDirs
                ? "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
                : "text-[var(--text-muted)] opacity-40 cursor-default"
            }`}
          >
            <CopyMinus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main scrollable Explorer tree */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-2 space-y-2.5">
        {hasAnyContent ? (
          groupBySession ? (
            <>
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

              {sessions.map((session) => {
                const sessionHost = session.host || "";
                const sessionKey = `${sessionHost}::${session.sessionId}`;
                const scope = sessionTreeScope(sessionHost, session.sessionId);
                const isSessionCollapsed = !!collapsedSessions[sessionKey];
                const roots = session.roots ?? [];

                return (
                  <div key={sessionKey} className="space-y-0.5">
                    <div className="group flex items-center justify-between px-2.5 py-1.5 hover:bg-[var(--bg-hover)] transition-colors">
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
            </>
          ) : unifiedRoots.length === 0 ? (
            <div className="px-4 py-1 text-xs text-[var(--text-muted)] italic">
              No working directory detected
            </div>
          ) : (
            <div className="space-y-0.5">
              {unifiedRoots.map((root) => {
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
                        {root.host && (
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
    </aside>
  );
}
