import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FolderPlus,
  Pin,
  RefreshCw,
  Search,
  Server,
  Terminal,
  X,
} from "lucide-react";
import type { FileEntry, ManualRoot, RexSession } from "../../bindings/loupe-for-rex/models";
import { FileIcon } from "../lib/fileIcons";
import { modKeyLabel, scopedPathKey } from "../lib/platform";

interface SidebarProps {
  width: number;
  position: "left" | "right";
  pinnedCollapsed: boolean;
  pinnedHeight: number;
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
  onToggleDir: (host: string, dirPath: string, sessionId?: string, blockId?: string) => void;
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
  onAddManualFolder: () => void;
  onRemoveManualRoot: (path: string) => void;
  onOpenQuickOpen: () => void;
  onTogglePinnedCollapsed: () => void;
  onCommitPinnedHeight: (height: number) => void;
}

interface TreeNodesProps {
  host: string;
  sessionId: string;
  blockId: string;
  dirPath: string;
  rootPath: string;
  depth: number;
  osName: string;
  activeTabId: string | null;
  dirCache: Record<string, FileEntry[]>;
  expandedDirs: Record<string, boolean>;
  onToggleDir: (host: string, dirPath: string, sessionId?: string, blockId?: string) => void;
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
  host,
  sessionId,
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

  if (!entries) {
    return (
      <div
        className="text-xs text-[var(--text-muted)] py-1 select-none"
        style={{ paddingLeft: `${depth * 15 + 24}px` }}
      >
        Loading...
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div
        className="text-xs text-[var(--text-muted)] py-1 italic select-none"
        style={{ paddingLeft: `${depth * 15 + 24}px` }}
      >
        Empty
      </div>
    );
  }

  return (
    <div>
      {entries.map((entry) => {
        const entryKey = scopedPathKey(host, entry.path, osName);
        const isExpanded = !!expandedDirs[entryKey];
        const isActive = !entry.isDir && activeTabId === entryKey;

        return (
          <div key={entryKey}>
            <div
              role="button"
              tabIndex={0}
              data-entry-host={host}
              data-entry-path={entry.path}
              onClick={() => {
                if (entry.isDir) {
                  onToggleDir(host, entry.path, sessionId, blockId);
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
                  if (entry.isDir) onToggleDir(host, entry.path, sessionId, blockId);
                  else onSelectFile(host, entry.path, rootPath, e.key === "Enter");
                }
              }}
              onContextMenu={(e) => onContextMenu(e, entry, rootPath, host, sessionId, blockId)}
              style={{ paddingLeft: `${depth * 15 + 10}px` }}
              title={host ? `[${host}] ${entry.path}` : entry.path}
              className={`group flex items-center gap-2 h-[25px] pr-2.5 text-[13.5px] cursor-pointer select-none transition-colors ${
                isActive
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                  : entry.isIgnored
                    ? "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
              }`}
            >
              <span
                className={`w-4 h-4 flex items-center justify-center shrink-0 text-[var(--text-muted)]${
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
                host={host}
                sessionId={sessionId}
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
  pinnedHeight: persistedPinnedHeight,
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
  onToggleDir,
  onSelectFile,
  onContextMenu,
  onHideRemoteHost,
  onToggleIgnored,
  onRefreshRex,
  onAddManualFolder,
  onRemoveManualRoot,
  onOpenQuickOpen,
  onTogglePinnedCollapsed,
  onCommitPinnedHeight,
}: SidebarProps) {
  const [collapsedSessions, setCollapsedSessions] = useState<Record<string, boolean>>({});
  const [pinnedHeight, setPinnedHeight] = useState(persistedPinnedHeight);
  const [resizingPinned, setResizingPinned] = useState(false);

  const asideRef = useRef<HTMLElement | null>(null);
  const latestPinnedHeightRef = useRef(pinnedHeight);
  latestPinnedHeightRef.current = pinnedHeight;

  useEffect(() => {
    setPinnedHeight(persistedPinnedHeight);
  }, [persistedPinnedHeight]);

  useEffect(() => {
    const allRoots: { host: string; path: string; sessionId?: string; blockId?: string }[] = [];
    for (const s of sessions) {
      for (const r of s.roots ?? []) {
        allRoots.push({
          host: r.host || s.host || "",
          path: r.path,
          sessionId: r.sessionId || s.sessionId,
          blockId: r.blockId || r.blockIds?.[0] || "",
        });
      }
    }
    if (allRoots.length === 0) {
      for (const m of manualRoots) {
        allRoots.push({ host: "", path: m.path });
      }
    }
    const anyExpanded = Object.values(expandedDirs).some(Boolean);
    if (!anyExpanded && allRoots.length > 0) {
      const first = allRoots[0];
      onToggleDir(first.host, first.path, first.sessionId, first.blockId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.length, manualRoots.length]);

  // Vertical drag resize for Pinned Folders pane (commits to persisted settings on mouseup).
  useEffect(() => {
    if (!resizingPinned) return;
    const onMove = (e: MouseEvent) => {
      const rect = asideRef.current?.getBoundingClientRect();
      if (!rect) return;
      const headerHeight = 36;
      const fromBottom = rect.bottom - e.clientY - headerHeight;
      const maxHeight = Math.max(120, Math.floor(rect.height * 0.68));
      const clamped = Math.round(Math.max(72, Math.min(maxHeight, fromBottom)));
      latestPinnedHeightRef.current = clamped;
      setPinnedHeight(clamped);
    };
    const onUp = () => {
      setResizingPinned(false);
      onCommitPinnedHeight(latestPinnedHeightRef.current);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingPinned, onCommitPinnedHeight]);

  const toggleSession = (sessionKey: string) => {
    setCollapsedSessions((prev) => ({ ...prev, [sessionKey]: !prev[sessionKey] }));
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

  return (
    <aside
      ref={asideRef}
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
          <span
            title={
              rexConnected
                ? "Connected to Rex"
                : isConnecting
                  ? "Connecting to Rex..."
                  : rexFound
                    ? "Rex server not running"
                    : "Rex CLI not found"
            }
            className={`w-2 h-2 rounded-full ${
              rexConnected
                ? "bg-[#34d399]"
                : isConnecting
                  ? "bg-[var(--accent)] animate-pulse"
                  : rexFound
                    ? "bg-[#f59e0b]"
                    : "bg-[var(--text-muted)]"
            }`}
          />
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
            onClick={onRefreshRex}
            title="Refresh Rex sessions"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onAddManualFolder}
            title="Open local folder"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Upper scrollable section: Rex Sessions */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden py-2 space-y-2.5">
        {sessions.length > 0 ? (
          sessions.map((session) => {
            const sessionHost = session.host || "";
            const sessionKey = `${sessionHost}::${session.sessionId}`;
            const isSessionCollapsed = !!collapsedSessions[sessionKey];
            const roots = session.roots ?? [];
            const terminalCount = (session.blocks ?? []).filter(
              (b) => b.creatorName === "com.superlogical.terminal"
            ).length;

            return (
              <div key={sessionKey} className="space-y-0.5">
                <div className="group flex items-center justify-between px-2.5 py-1.5 hover:bg-[var(--bg-hover)] transition-colors">
                  <button
                    type="button"
                    onClick={() => toggleSession(sessionKey)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {isSessionCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    )}
                    {sessionHost ? (
                      <Server className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    ) : (
                      <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    )}
                    <span className="text-xs font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate">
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

                  <div className="flex items-center gap-1 shrink-0">
                    {sessionHost && (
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
                    )}
                    <span className="text-[11px] font-mono text-[var(--text-muted)] px-1.5">
                      {terminalCount}
                    </span>
                  </div>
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
                        const rootKey = scopedPathKey(rootHost, root.path, osName);
                        const isRootExpanded = !!expandedDirs[rootKey];
                        const paneCount = root.blockIds?.length ?? 0;

                        return (
                          <div key={`${sessionKey}:${root.rootId}`}>
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => onToggleDir(rootHost, root.path, rootSessionId, rootBlockId)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onToggleDir(rootHost, root.path, rootSessionId, rootBlockId);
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
                              <div className="flex items-center gap-2 min-w-0">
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
                              {paneCount > 1 && (
                                <span
                                  title={`${paneCount} panes sharing this directory`}
                                  className="text-[11px] font-mono text-[var(--text-muted)] bg-[var(--bg-elevated)] px-1.5 py-0.5 rounded shrink-0"
                                >
                                  {paneCount}p
                                </span>
                              )}
                            </div>

                            {isRootExpanded && (
                              <TreeNodes
                                host={rootHost}
                                sessionId={rootSessionId}
                                blockId={rootBlockId}
                                dirPath={root.path}
                                rootPath={root.path}
                                depth={2}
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
          })
        ) : (
          <div className="px-3.5 py-3 mx-2.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] space-y-1.5">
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
                : "Open a terminal in Rex to track its workspace automatically, or add a local folder below."}
            </p>
          </div>
        )}
      </div>

      {/* Vertical resize handle above Pinned Folders (active when expanded) */}
      {!pinnedCollapsed && (
        <div
          onMouseDown={() => setResizingPinned(true)}
          title="Drag to resize Pinned Folders"
          className={`h-[4px] shrink-0 cursor-row-resize border-t border-[var(--border-subtle)] transition-colors ${
            resizingPinned ? "bg-[var(--accent)]" : "hover:bg-[var(--accent)]/60"
          }`}
        />
      )}

      {/* Prevent iframes from swallowing mouse events while dragging vertical split */}
      {resizingPinned && <div className="fixed inset-0 z-40 cursor-row-resize" />}

      {/* Bottom-docked Pinned / Manual Folders section */}
      <div
        className={`shrink-0 flex flex-col bg-[var(--bg-surface)] ${
          pinnedCollapsed ? "border-t border-[var(--border-subtle)]" : ""
        }`}
      >
        <div className="h-9 px-2.5 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={onTogglePinnedCollapsed}
            className="flex items-center gap-2 text-left hover:text-[var(--text-heading)] cursor-pointer flex-1 min-w-0 h-full"
          >
            {pinnedCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            )}
            <Pin className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="text-xs font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate">
              Pinned Folders
            </span>
            {manualRoots.length > 0 && (
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {manualRoots.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={onAddManualFolder}
            title="Add folder"
            className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
        </div>

        {!pinnedCollapsed && (
          <div
            style={{ height: `${pinnedHeight}px` }}
            className="overflow-y-auto overflow-x-hidden pb-2"
          >
            {manualRoots.length === 0 ? (
              <button
                type="button"
                onClick={onAddManualFolder}
                className="mx-3 mt-1 px-3 py-2 w-[calc(100%-24px)] rounded border border-dashed border-[var(--border-strong)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer text-center"
              >
                + Open Local Folder
              </button>
            ) : (
              manualRoots.map((root) => {
                const rootKey = scopedPathKey("", root.path, osName);
                const isRootExpanded = !!expandedDirs[rootKey];
                return (
                  <div key={root.rootId}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => onToggleDir("", root.path)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onToggleDir("", root.path);
                        }
                      }}
                      onContextMenu={(e) =>
                        onContextMenu(e, makeRootEntry(root.path, root.name), root.path, "")
                      }
                      title={root.path}
                      className="group flex items-center justify-between pl-4 pr-2.5 h-[27px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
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
                        title="Remove pinned folder"
                        className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {isRootExpanded && (
                      <TreeNodes
                        host=""
                        sessionId=""
                        blockId=""
                        dirPath={root.path}
                        rootPath={root.path}
                        depth={2}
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
    </aside>
  );
}
