import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AppWindow,
  ChevronRight,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileDiff,
  FilePlus,
  FolderOpen,
  FolderPlus,
  GitCompareArrows,
  Layers,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Terminal,
  Trash2,
} from "lucide-react";
import type { RexSession } from "../../bindings/loupe-for-rex/models";
import type { CompareAnchor, ContextMenuState, TargetRexBlock } from "../types";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { computeCornerMenuPosition } from "./MenuPopup";
import { SendToRexSubmenu } from "./SendToRexMenu";

interface ContextMenuProps {
  menu: ContextMenuState | null;
  osName: string;
  fileManagerLabel: string;
  hasTargetRexBlock: boolean;
  targetRexBlock?: TargetRexBlock | null;
  availableBlocks?: TargetRexBlock[];
  sessions?: RexSession[];
  canOpenInRex?: boolean;
  isPinnedFolder?: boolean;
  defaultRexSubOpen?: boolean;
  compareAnchor?: CompareAnchor | null;
  activeTabCompareTarget?: CompareAnchor | null;
  onClose: () => void;
  onOpen: (host: string, path: string, rootPath: string, forceSource: boolean) => void;
  onOpenDiff?: (path: string, rootPath: string) => void;
  onSelectForCompare?: (anchor: CompareAnchor) => void;
  onCompareWith?: (base: CompareAnchor, target: CompareAnchor) => void;
  onOpenInNewWindow?: (host: string, path: string, rootPath: string) => void;
  onSendToRex: (host: string, path: string, rootPath: string, targetBlock: TargetRexBlock) => void;
  onOpenInRex: (host: string, sessionId: string, cwd: string) => void;
  onOpenFolderWorkspace?: (host: string, dirPath: string, name: string) => void;
  onPinFolder: (path: string) => void;
  onUnpinFolder: (path: string) => void;
  onCopyPath: (path: string, rootPath: string, mode: "at" | "relative" | "absolute") => void;
  onReveal: (path: string) => void;
  onOpenDefault: (path: string) => void;
  onDownloadRemote: (host: string, path: string) => void;
  onNewFile: (parentDir: string) => void;
  onNewFolder: (parentDir: string) => void;
  onRename: (path: string, currentName: string) => void;
  onDelete: (path: string, name: string, isDir: boolean) => void;
}

export function ContextMenu({
  menu,
  osName,
  fileManagerLabel,
  hasTargetRexBlock,
  targetRexBlock = null,
  availableBlocks = [],
  sessions = [],
  canOpenInRex = false,
  isPinnedFolder = false,
  defaultRexSubOpen = false,
  compareAnchor = null,
  activeTabCompareTarget = null,
  onClose,
  onOpen,
  onOpenDiff,
  onSelectForCompare,
  onCompareWith,
  onOpenInNewWindow,
  onSendToRex,
  onOpenInRex,
  onOpenFolderWorkspace,
  onPinFolder,
  onUnpinFolder,
  onCopyPath,
  onReveal,
  onOpenDefault,
  onDownloadRemote,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
}: ContextMenuProps) {
  const [activeSubmenu, setActiveSubmenu] = useState<"send" | "open-rex" | "copy" | null>(
    defaultRexSubOpen ? "send" : null
  );
  const closeTimerRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    maxHeight?: number;
    needsScroll: boolean;
    ready: boolean;
  }>({
    left: 0,
    top: 0,
    needsScroll: false,
    ready: false,
  });

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openSubmenu = (which: "send" | "open-rex" | "copy") => {
    clearCloseTimer();
    setActiveSubmenu(which);
  };

  const scheduleCloseSubmenu = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setActiveSubmenu(null);
    }, 150);
  };

  useEffect(() => {
    clearCloseTimer();
    setActiveSubmenu(menu && (defaultRexSubOpen || menu.defaultRexSubOpen) ? "send" : null);
    return clearCloseTimer;
  }, [menu, defaultRexSubOpen]);

  useEffect(() => {
    if (!menu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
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
  }, [menu, onClose]);

  useLayoutEffect(() => {
    if (!menu) return;
    const compute = () => {
      const el = menuRef.current;
      const measuredW = el?.offsetWidth || 240;
      const measuredH = el?.scrollHeight || (menu.host ? 250 : 380);
      const next = computeCornerMenuPosition(menu.x, menu.y, measuredW, measuredH, 6);
      setPos({
        left: next.left,
        top: next.top,
        maxHeight: next.needsScroll ? next.maxHeight : undefined,
        needsScroll: next.needsScroll,
        ready: true,
      });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [menu]);

  if (!menu) return null;

  const { entry, rootPath, host } = menu;
  const isRemote = !!host;
  const isWindowsPath =
    /^[a-zA-Z]:[\\/]/.test(entry.path) || (!isRemote && osName === "windows");
  const absolutePathLabel = isWindowsPath ? "C:\\absolute\\path" : "/absolute/path";
  const hostSessions = sessions.filter((s) => (s.host || "") === host);
  const openRexSubOpen = activeSubmenu === "open-rex";
  const rexSubOpen = activeSubmenu === "send";
  const copySubOpen = activeSubmenu === "copy";
  const parentDirForNew = entry.isDir
    ? entry.path
    : entry.path.replace(/[\\/][^\\/]+$/, "");

  const menuWidth = 240;
  const subMenuLeft = pos.left + menuWidth + 252 > window.innerWidth;

  const itemCls =
    "w-full flex items-center gap-2.5 px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded transition-colors cursor-pointer";

  return (
    <>
      {/* Full-screen transparent backdrop sits ABOVE iframes so clicking web browser panes dismisses menu */}
      <div
        className="fixed inset-0 z-40"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />

      <div
        ref={menuRef}
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          maxHeight: pos.maxHeight ? `${pos.maxHeight}px` : undefined,
          overflowY: pos.needsScroll ? "auto" : undefined,
          visibility: pos.ready ? "visible" : "hidden",
        }}
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-50 w-[240px] rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
      >
        {!entry.isDir && (
          <>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onOpen(host, entry.path, rootPath, false);
                onClose();
              }}
            >
              <FolderOpen className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Open</span>
            </button>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onOpen(host, entry.path, rootPath, true);
                onClose();
              }}
            >
              <Code2 className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Open in Source Editor</span>
            </button>
            {!isRemote && onOpenDiff && (
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  onOpenDiff(entry.path, rootPath);
                  onClose();
                }}
              >
                <FileDiff className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span>Open Git Diff</span>
              </button>
            )}
            {onOpenInNewWindow && (
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  onOpenInNewWindow(host, entry.path, rootPath);
                  onClose();
                }}
              >
                <AppWindow className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>Open in New Window</span>
              </button>
            )}
            {(onSelectForCompare || onCompareWith) && (
              <>
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                {onSelectForCompare && (
                  <button
                    type="button"
                    className={itemCls}
                    onClick={() => {
                      onSelectForCompare({
                        host,
                        path: entry.path,
                        rootPath,
                        name: entry.name,
                      });
                      onClose();
                    }}
                  >
                    <GitCompareArrows className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                    <span>Select for Compare</span>
                  </button>
                )}
                {compareAnchor &&
                  onCompareWith &&
                  (compareAnchor.path !== entry.path || compareAnchor.host !== host) && (
                    <button
                      type="button"
                      className={itemCls}
                      onClick={() => {
                        onCompareWith(compareAnchor, {
                          host,
                          path: entry.path,
                          rootPath,
                          name: entry.name,
                        });
                        onClose();
                      }}
                    >
                      <GitCompareArrows className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <span className="truncate">Compare with {compareAnchor.name}</span>
                    </button>
                  )}
                {!compareAnchor &&
                  activeTabCompareTarget &&
                  onCompareWith &&
                  (activeTabCompareTarget.path !== entry.path ||
                    activeTabCompareTarget.host !== host) && (
                    <button
                      type="button"
                      className={itemCls}
                      onClick={() => {
                        onCompareWith(activeTabCompareTarget, {
                          host,
                          path: entry.path,
                          rootPath,
                          name: entry.name,
                        });
                        onClose();
                      }}
                    >
                      <GitCompareArrows className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <span className="truncate">
                        Compare with {activeTabCompareTarget.name}
                      </span>
                    </button>
                  )}
              </>
            )}
            <div className="my-1 border-t border-[var(--border-subtle)]" />
          </>
        )}

        {entry.isDir && (
          <>
            {onOpenFolderWorkspace && (
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  onOpenFolderWorkspace(host, entry.path, entry.name);
                  onClose();
                }}
              >
                <Layers className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span>Open in Workspace Window</span>
              </button>
            )}
            {!isRemote && (
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  if (isPinnedFolder) {
                    onUnpinFolder(entry.path);
                  } else {
                    onPinFolder(entry.path);
                  }
                  onClose();
                }}
              >
                {isPinnedFolder ? (
                  <PinOff className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                ) : (
                  <Pin className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
                <span>{isPinnedFolder ? "Unpin Folder" : "Pin Folder"}</span>
              </button>
            )}
            {(onOpenFolderWorkspace || !isRemote) && (
              <div className="my-1 border-t border-[var(--border-subtle)]" />
            )}

            {/* Open in Rex submenu (new pane in existing session or new session) */}
            <div
              className="relative"
              onMouseEnter={() => canOpenInRex && openSubmenu("open-rex")}
              onMouseLeave={scheduleCloseSubmenu}
            >
              <button
                type="button"
                disabled={!canOpenInRex}
                onClick={() =>
                  canOpenInRex && (openRexSubOpen ? setActiveSubmenu(null) : openSubmenu("open-rex"))
                }
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[13px] rounded transition-colors ${
                  canOpenInRex
                    ? `text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer${
                        openRexSubOpen ? " bg-[var(--bg-hover)]" : ""
                      }`
                    : "text-[var(--text-muted)] opacity-55 cursor-not-allowed"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Terminal className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>Open in Rex</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              </button>

              {openRexSubOpen && canOpenInRex && (
                <div
                  onMouseEnter={() => openSubmenu("open-rex")}
                  onMouseLeave={scheduleCloseSubmenu}
                  className={`absolute -top-1.5 z-50 ${
                    subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
                  }`}
                >
                  <div className="w-[224px] max-h-[280px] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5">
                    {hostSessions.length > 0 && (
                      <>
                        <div className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)] select-none">
                          New Pane in Session
                        </div>
                        {hostSessions.map((s) => {
                          const label = s.label || s.sessionId.slice(0, 12);
                          return (
                            <button
                              key={`${s.host || ""}::${s.sessionId}`}
                              type="button"
                              title={label}
                              className={itemCls}
                              onClick={() => {
                                onOpenInRex(host, s.sessionId, entry.path);
                                onClose();
                              }}
                            >
                              <Terminal className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                              <span className="truncate">{label}</span>
                            </button>
                          );
                        })}
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                      </>
                    )}
                    <button
                      type="button"
                      className={itemCls}
                      onClick={() => {
                        onOpenInRex(host, "", entry.path);
                        onClose();
                      }}
                    >
                      <Plus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="font-medium">New Session</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* Send to Rex (lists open panes, highlights bottom-right target) */}
        <SendToRexSubmenu
          availableBlocks={availableBlocks}
          targetRexBlock={targetRexBlock}
          hasTargetRexBlock={hasTargetRexBlock}
          isOpen={rexSubOpen}
          subMenuLeft={subMenuLeft}
          forceSubmenu={Boolean(defaultRexSubOpen || menu.defaultRexSubOpen)}
          itemClassName="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] rounded transition-colors text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          activeItemClassName="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] rounded transition-colors text-[var(--text-primary)] bg-[var(--bg-hover)] cursor-pointer"
          disabledClassName="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] rounded transition-colors text-[var(--text-muted)] opacity-55 cursor-not-allowed"
          onOpenSubmenu={() => openSubmenu("send")}
          onScheduleClose={scheduleCloseSubmenu}
          onToggleSubmenu={() => (rexSubOpen ? setActiveSubmenu(null) : openSubmenu("send"))}
          onSelectBlock={(block) => {
            onSendToRex(host, entry.path, rootPath, block);
            onClose();
          }}
        />

        {/* Copy Path submenu */}
        <div
          className="relative"
          onMouseEnter={() => openSubmenu("copy")}
          onMouseLeave={scheduleCloseSubmenu}
        >
          <button
            type="button"
            onClick={() => (copySubOpen ? setActiveSubmenu(null) : openSubmenu("copy"))}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[13px] rounded transition-colors text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer${
              copySubOpen ? " bg-[var(--bg-hover)]" : ""
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Copy className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Copy Path</span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          </button>

          {copySubOpen && (
            <div
              onMouseEnter={() => openSubmenu("copy")}
              onMouseLeave={scheduleCloseSubmenu}
              className={`absolute -top-1.5 z-50 ${
                subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
              }`}
            >
              <div className="w-[200px] rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5">
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onCopyPath(entry.path, rootPath, "at");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs text-[var(--accent-text)]">@relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onCopyPath(entry.path, rootPath, "relative");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onCopyPath(entry.path, rootPath, "absolute");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">{absolutePathLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {isRemote ? (
          !entry.isDir && (
            <>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  onDownloadRemote(host, entry.path);
                  onClose();
                }}
              >
                <Download className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>Download Locally...</span>
              </button>
            </>
          )
        ) : (
          <>
            <div className="my-1 border-t border-[var(--border-subtle)]" />

            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onReveal(entry.path);
                onClose();
              }}
            >
              <FolderOpen className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>{fileManagerLabel}</span>
            </button>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onOpenDefault(entry.path);
                onClose();
              }}
            >
              <ExternalLink className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Open with Default App</span>
            </button>

            <div className="my-1 border-t border-[var(--border-subtle)]" />

            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onNewFile(parentDirForNew);
                onClose();
              }}
            >
              <FilePlus className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>New File...</span>
            </button>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onNewFolder(parentDirForNew);
                onClose();
              }}
            >
              <FolderPlus className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>New Folder...</span>
            </button>

            {entry.path !== rootPath && (
              <>
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onRename(entry.path, entry.name);
                    onClose();
                  }}
                >
                  <Pencil className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                  <span>Rename...</span>
                </button>
                <button
                  type="button"
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-left text-[13px] text-[#ef4444] hover:bg-[#ef4444]/15 rounded transition-colors cursor-pointer"
                  onClick={() => {
                    onDelete(entry.path, entry.name, entry.isDir);
                    onClose();
                  }}
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>Delete...</span>
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
