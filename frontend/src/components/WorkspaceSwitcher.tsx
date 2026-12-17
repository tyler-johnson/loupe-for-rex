import { useEffect, useMemo, useState } from "react";
import {
  Folder,
  FolderPlus,
  Layers,
  Palette,
  RotateCcw,
  Server,
  Terminal,
  Trash2,
} from "lucide-react";
import type {
  CreateWorkspaceRequest,
  ManualRoot,
  RexHost,
  RexSession,
  WorkspaceProfile,
  WorkspacesState,
} from "../../bindings/loupe-for-rex/models";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { modKeyLabel } from "../lib/platform";
import {
  findFolderWorkspace,
  findHostWorkspace,
  findSessionWorkspace,
  getWorkspaceColorMeta,
  MAIN_WORKSPACE_ID,
  scopeSummaryLabel,
  workspaceScopeDisplayKind,
} from "../lib/workspaces";

interface WorkspaceSwitcherProps {
  open: boolean;
  anchorLeft: number;
  anchorTop: number;
  osName: string;
  currentWorkspaceId: string;
  workspacesState: WorkspacesState;
  sessions: RexSession[];
  hosts: RexHost[];
  manualRoots: ManualRoot[];
  onClose: () => void;
  onFocusMain: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onRemoveWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (req: CreateWorkspaceRequest) => void;
  onPickFolderWorkspace: () => void;
  onCustomizeWorkspace: (workspaceId: string) => void;
  onWorkspaceContextMenu?: (
    e: React.MouseEvent,
    workspace: WorkspaceProfile,
    isOpen: boolean
  ) => void;
  onReopenLastSet: () => void;
}

export function WorkspaceSwitcher({
  open,
  anchorLeft,
  anchorTop,
  osName,
  currentWorkspaceId,
  workspacesState,
  sessions,
  hosts,
  manualRoots,
  onClose,
  onFocusMain,
  onOpenWorkspace,
  onRemoveWorkspace,
  onCreateWorkspace,
  onPickFolderWorkspace,
  onCustomizeWorkspace,
  onWorkspaceContextMenu,
  onReopenLastSet,
}: WorkspaceSwitcherProps) {
  const [newSectionTab, setNewSectionTab] = useState<"folders" | "hosts" | "sessions">("folders");

  const workspaces = workspacesState.workspaces ?? [];
  const openSet = useMemo(
    () => new Set(workspacesState.openWorkspaceIds ?? []),
    [workspacesState.openWorkspaceIds]
  );

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    };
  }, [open, onClose]);

  const sortedWorkspaces = useMemo(() => {
    return [...workspaces].sort((a, b) => {
      const aOpen = openSet.has(a.id) ? 0 : 1;
      const bOpen = openSet.has(b.id) ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  }, [workspaces, openSet]);

  const candidateFolders = useMemo(() => {
    const list: { host: string; path: string; name: string; key: string }[] = [];
    const seen = new Set<string>();
    const add = (host: string, path: string, name: string) => {
      const key = `${host}::${osName === "windows" && !host ? path.toLowerCase() : path}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (findFolderWorkspace(workspaces, host, path, osName)) return;
      list.push({ host, path, name, key });
    };
    for (const s of sessions) {
      const sh = s.host || "";
      for (const r of s.roots ?? []) {
        add(r.host || sh, r.path, r.name);
      }
    }
    for (const m of manualRoots) {
      add("", m.path, m.name);
    }
    return list;
  }, [sessions, manualRoots, workspaces, osName]);

  const candidateHosts = useMemo(() => {
    const list: { host: string; label: string; connected: boolean }[] = [];
    if (!findHostWorkspace(workspaces, "")) {
      list.push({ host: "", label: "Local", connected: true });
    }
    for (const h of hosts) {
      if (!h.enabled) continue;
      if (findHostWorkspace(workspaces, h.label)) continue;
      list.push({ host: h.label, label: h.label, connected: h.connected });
    }
    return list;
  }, [hosts, workspaces]);

  const candidateSessions = useMemo(() => {
    return sessions.filter((s) => !findSessionWorkspace(workspaces, s));
  }, [sessions, workspaces]);

  const lastMultiSet = workspacesState.lastMultiWindowSet ?? [];
  const canReopenLastSet =
    lastMultiSet.length >= 2 && lastMultiSet.some((id) => !openSet.has(id));

  if (!open) return null;

  const mod = modKeyLabel(osName);
  const popoverWidth = 340;
  const clampedLeft = Math.max(
    8,
    Math.min(anchorLeft, (typeof window !== "undefined" ? window.innerWidth : 1280) - popoverWidth - 8)
  );
  const clampedTop = Math.max(36, anchorTop);

  return (
    <>
      {/* Full-screen transparent click shield ABOVE iframes */}
      <div
        className="fixed inset-0 z-40"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
      />

      <div
        role="dialog"
        aria-label="Workspace Switcher"
        style={{
          left: `${clampedLeft}px`,
          top: `${clampedTop}px`,
          width: `${popoverWidth}px`,
        }}
        className="fixed z-50 max-h-[calc(100vh-56px)] flex flex-col rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl overflow-hidden select-none"
      >
        <div className="flex flex-col min-h-0">
          {/* Header */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span className="text-[12.5px] font-semibold text-[var(--text-heading)]">
                Workspaces
              </span>
            </div>
            <kbd className="inline-flex items-center justify-center h-[18px] px-1.5 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[10.5px] font-mono leading-none text-[var(--text-muted)]">
              {mod}+Shift+W
            </kbd>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-2">
            {/* Main Window */}
            <div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onFocusMain();
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors cursor-pointer ${
                  currentWorkspaceId === MAIN_WORKSPACE_ID
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      workspacesState.mainOpen
                        ? "bg-[var(--accent)]"
                        : "border-[1.5px] border-[var(--text-muted)] bg-transparent"
                    }`}
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium truncate">
                      Main Window
                    </span>
                    <span className="block text-[11px] text-[var(--text-muted)] truncate">
                      {workspacesState.mainOpen
                        ? currentWorkspaceId === MAIN_WORKSPACE_ID
                          ? "Current window · All unclaimed"
                          : "Open · Focus Main Window"
                        : "Closed · Click to reopen"}
                    </span>
                  </span>
                </span>
                <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">
                  {workspacesState.mainOpen
                    ? currentWorkspaceId === MAIN_WORKSPACE_ID
                      ? "Active"
                      : `${mod}+⇧M`
                    : "Reopen"}
                </span>
              </button>
            </div>

            {/* Saved Workspaces */}
            {sortedWorkspaces.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Saved Workspaces
                </div>
                {sortedWorkspaces.map((ws) => {
                  const isOpen = openSet.has(ws.id);
                  const isCurrent = ws.id === currentWorkspaceId;
                  const colorMeta = getWorkspaceColorMeta(ws.color);
                  const dotColor =
                    ws.color && ws.color !== "none" ? colorMeta.dot : "var(--text-secondary)";

                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenWorkspace(ws.id);
                      }}
                      onContextMenu={(e) => {
                        if (!onWorkspaceContextMenu) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onClose();
                        onWorkspaceContextMenu(e, ws, isOpen);
                      }}
                      title={scopeSummaryLabel(ws.scope)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors cursor-pointer ${
                        isCurrent
                          ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                          : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={
                            isOpen
                              ? { backgroundColor: dotColor }
                              : {
                                  border: `1.5px solid ${dotColor}`,
                                  opacity: 0.7,
                                }
                          }
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="text-[13px] font-medium truncate">{ws.name}</span>
                            <span className="text-[10px] px-1 py-0.2 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
                              {workspaceScopeDisplayKind(ws.scope)}
                            </span>
                          </span>
                          <span className="block text-[11px] font-mono text-[var(--text-muted)] truncate">
                            {scopeSummaryLabel(ws.scope)}
                          </span>
                        </span>
                      </span>
                      {(isCurrent || isOpen) && (
                        <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">
                          {isCurrent ? "Active" : "Open"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Reopen last workspace set */}
            {canReopenLastSet && (
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onReopenLastSet();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs text-[var(--accent-text)] bg-[var(--accent-soft)] border border-[var(--accent-border)] hover:brightness-110 transition-all cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    Reopen last workspace set ({lastMultiSet.length} windows)
                  </span>
                </button>
              </div>
            )}

            {/* New Workspace from... */}
            <div className="pt-1 border-t border-[var(--border-subtle)] space-y-1.5">
              <div className="flex items-center justify-between px-2">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  New Workspace From
                </span>
                <div className="flex items-center gap-0.5 bg-[var(--bg-base)] p-0.5 rounded border border-[var(--border-subtle)]">
                  {(
                    [
                      { id: "folders", label: "Folders" },
                      { id: "hosts", label: "Hosts" },
                      { id: "sessions", label: "Sessions" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setNewSectionTab(tab.id)}
                      className={`px-1.5 py-0.5 rounded text-[10.5px] transition-colors cursor-pointer ${
                        newSectionTab === tab.id
                          ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[168px] overflow-y-auto space-y-0.5">
                {newSectionTab === "folders" && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onPickFolderWorkspace();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-[12.5px] text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                      <span>Open Folder as Workspace…</span>
                    </button>
                    {candidateFolders.map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        title={f.host ? `[${f.host}] ${f.path}` : f.path}
                        onClick={() => {
                          onClose();
                          onCreateWorkspace({
                            scope: { kind: "folder", host: f.host, path: f.path },
                            name: f.name,
                            color: "",
                            theme: "",
                          });
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Folder className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">{f.name}</span>
                        </span>
                        {f.host && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                            {f.host}
                          </span>
                        )}
                      </button>
                    ))}
                    {candidateFolders.length === 0 && (
                      <div className="px-2.5 py-1 text-[11.5px] text-[var(--text-muted)] italic">
                        All active folders already have workspaces.
                      </div>
                    )}
                  </>
                )}

                {newSectionTab === "hosts" && (
                  <>
                    {candidateHosts.map((h) => (
                      <button
                        key={h.host || "__local"}
                        type="button"
                        onClick={() => {
                          onClose();
                          onCreateWorkspace({
                            scope: { kind: "host", host: h.host },
                            name: h.label,
                            color: "",
                            theme: "",
                          });
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Server className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate">{h.label}</span>
                        </span>
                        <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                          {h.host ? (h.connected ? "Connected" : "Offline") : "This machine"}
                        </span>
                      </button>
                    ))}
                    {candidateHosts.length === 0 && (
                      <div className="px-2.5 py-1 text-[11.5px] text-[var(--text-muted)] italic">
                        All hosts already have workspaces.
                      </div>
                    )}
                  </>
                )}

                {newSectionTab === "sessions" && (
                  <>
                    {candidateSessions.map((s) => {
                      const label = s.label || s.sessionId.slice(0, 12);
                      return (
                        <button
                          key={`${s.host || ""}::${s.sessionId}`}
                          type="button"
                          onClick={() => {
                            onClose();
                            onCreateWorkspace({
                              scope: {
                                kind: "session",
                                host: s.host || "",
                                sessionId: s.sessionId,
                                sessionLabel: s.label || "",
                              },
                              name: label,
                              color: "",
                              theme: "",
                            });
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Terminal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                            <span className="truncate">{label}</span>
                          </span>
                          {s.host && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                              {s.host}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {candidateSessions.length === 0 && (
                      <div className="px-2.5 py-1 text-[11.5px] text-[var(--text-muted)] italic">
                        No unclaimed active Rex sessions.
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Footer: Workspace Settings & Remove Workspace (scoped windows) */}
          <div className="p-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => {
                onClose();
                onCustomizeWorkspace(currentWorkspaceId || MAIN_WORKSPACE_ID);
              }}
              className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] transition-colors cursor-pointer ${
                currentWorkspaceId && currentWorkspaceId !== MAIN_WORKSPACE_ID ? "" : "w-full"
              }`}
            >
              <Palette className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
              <span>Workspace Settings…</span>
            </button>
            {currentWorkspaceId && currentWorkspaceId !== MAIN_WORKSPACE_ID && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRemoveWorkspace(currentWorkspaceId);
                }}
                title="Remove this workspace and return its folders to Main"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12.5px] text-[var(--text-muted)] hover:text-[#f87171] hover:bg-[#ef4444]/10 transition-colors cursor-pointer shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Remove Workspace</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
