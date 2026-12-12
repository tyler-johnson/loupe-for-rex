import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";
import type { ContextMenuState, TargetRexBlock } from "../types";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { AgentIcon } from "./AgentIcon";
import { computeCornerMenuPosition } from "./MenuPopup";

interface ContextMenuProps {
  menu: ContextMenuState | null;
  fileManagerLabel: string;
  hasTargetRexBlock: boolean;
  targetRexBlock?: TargetRexBlock | null;
  defaultRexSubOpen?: boolean;
  onClose: () => void;
  onOpen: (host: string, path: string, rootPath: string, forceSource: boolean) => void;
  onSendToRex: (host: string, path: string, rootPath: string, mode: "at" | "relative" | "absolute") => void;
  onCopyPath: (path: string, rootPath: string, mode: "relative" | "absolute") => void;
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
  fileManagerLabel,
  hasTargetRexBlock,
  targetRexBlock = null,
  defaultRexSubOpen = false,
  onClose,
  onOpen,
  onSendToRex,
  onCopyPath,
  onReveal,
  onOpenDefault,
  onDownloadRemote,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
}: ContextMenuProps) {
  const [rexSubOpen, setRexSubOpen] = useState(Boolean(defaultRexSubOpen));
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

  const openSubmenu = () => {
    clearCloseTimer();
    setRexSubOpen(true);
  };

  const scheduleCloseSubmenu = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setRexSubOpen(false);
    }, 150);
  };

  useEffect(() => {
    clearCloseTimer();
    setRexSubOpen(Boolean(menu && (defaultRexSubOpen || menu.defaultRexSubOpen)));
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
  const parentDirForNew = entry.isDir
    ? entry.path
    : entry.path.replace(/[\\/][^\\/]+$/, "");

  const menuWidth = 240;
  const subMenuLeft = pos.left + menuWidth + 228 > window.innerWidth;
  const targetTitle = targetRexBlock ? targetRexBlock.title || targetRexBlock.blockLabel : "";
  const targetSessionDisplay = targetRexBlock
    ? targetRexBlock.host
      ? `${targetRexBlock.host} / ${targetRexBlock.sessionLabel}`
      : targetRexBlock.sessionLabel
    : "";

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
            <div className="my-1 border-t border-[var(--border-subtle)]" />
          </>
        )}

        {/* Send to Rex submenu */}
        <div
          className="relative"
          onMouseEnter={openSubmenu}
          onMouseLeave={scheduleCloseSubmenu}
        >
          <button
            type="button"
            disabled={!hasTargetRexBlock}
            onClick={() => (rexSubOpen ? setRexSubOpen(false) : openSubmenu())}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[13px] rounded transition-colors ${
              hasTargetRexBlock
                ? `text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer${
                    rexSubOpen ? " bg-[var(--bg-hover)]" : ""
                  }`
                : "text-[var(--text-muted)] opacity-55 cursor-not-allowed"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>Send to Rex</span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          </button>

          {rexSubOpen && hasTargetRexBlock && (
            <div
              onMouseEnter={openSubmenu}
              onMouseLeave={scheduleCloseSubmenu}
              className={`absolute -top-1.5 z-50 ${
                subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
              }`}
            >
              <div className="w-[224px] rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5">
                {targetRexBlock && (
                  <>
                    <div
                      title={`${targetTitle} · ${targetSessionDisplay}`}
                      className="flex items-start gap-2 px-2.5 py-1.5 text-left select-none"
                    >
                      <AgentIcon app={targetRexBlock.app} className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11.5px] font-medium text-[var(--text-primary)] truncate leading-tight">
                          {targetTitle}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                          {targetSessionDisplay}
                        </div>
                      </div>
                    </div>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                  </>
                )}
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onSendToRex(host, entry.path, rootPath, "at");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs text-[var(--accent-text)]">@relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onSendToRex(host, entry.path, rootPath, "relative");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onSendToRex(host, entry.path, rootPath, "absolute");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">absolute/path</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="my-1 border-t border-[var(--border-subtle)]" />

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onCopyPath(entry.path, rootPath, "relative");
            onClose();
          }}
        >
          <Copy className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
          <span>Copy Relative Path</span>
        </button>
        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onCopyPath(entry.path, rootPath, "absolute");
            onClose();
          }}
        >
          <Copy className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
          <span>Copy Absolute Path</span>
        </button>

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
