import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AppWindow,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Pin,
  RotateCw,
  Send,
  X,
} from "lucide-react";
import type { TabContextMenuState, TargetRexBlock } from "../types";
import { modKeyLabel } from "../lib/platform";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { AgentIcon } from "./AgentIcon";
import { computeCornerMenuPosition } from "./MenuPopup";

interface TabContextMenuProps {
  menu: TabContextMenuState | null;
  osName: string;
  fileManagerLabel: string;
  hasTargetRexBlock: boolean;
  targetRexBlock?: TargetRexBlock | null;
  onClose: () => void;
  onKeepOpen: (tabId: string) => void;
  onMoveToNewWindow: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onCloseToRight: (tabId: string) => void;
  onCloseSaved: () => void;
  onCloseAll: () => void;
  onSendToRex: (host: string, path: string, rootPath: string, mode: "at" | "relative" | "absolute") => void;
  onCopyPath: (path: string, rootPath: string, mode: "relative" | "absolute") => void;
  onReveal: (path: string) => void;
  onOpenDefault: (path: string) => void;
  onDownloadRemote: (host: string, path: string) => void;
  onReload: (tabId: string) => void;
}

export function TabContextMenu({
  menu,
  osName,
  fileManagerLabel,
  hasTargetRexBlock,
  targetRexBlock = null,
  onClose,
  onKeepOpen,
  onMoveToNewWindow,
  onCloseTab,
  onCloseOthers,
  onCloseToRight,
  onCloseSaved,
  onCloseAll,
  onSendToRex,
  onCopyPath,
  onReveal,
  onOpenDefault,
  onDownloadRemote,
  onReload,
}: TabContextMenuProps) {
  const [rexSubOpen, setRexSubOpen] = useState(false);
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
    setRexSubOpen(false);
    return clearCloseTimer;
  }, [menu]);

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
      const measuredW = el?.offsetWidth || 248;
      const measuredH = el?.scrollHeight || 390;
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

  const { tab, tabIndex, totalTabs, hasCleanTabs } = menu;
  const isRemote = !!tab.host;
  const hasOthers = totalTabs > 1;
  const hasRight = tabIndex < totalTabs - 1;
  const mod = modKeyLabel(osName);

  const menuWidth = 248;
  const subMenuLeft = pos.left + menuWidth + 228 > window.innerWidth;
  const targetTitle = targetRexBlock ? targetRexBlock.title || targetRexBlock.blockLabel : "";
  const targetSessionDisplay = targetRexBlock
    ? targetRexBlock.host
      ? `${targetRexBlock.host} / ${targetRexBlock.sessionLabel}`
      : targetRexBlock.sessionLabel
    : "";

  const itemCls =
    "w-full flex items-center justify-between gap-3 px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded transition-colors cursor-pointer";
  const disabledCls =
    "w-full flex items-center justify-between gap-3 px-2.5 py-1.5 text-left text-[13px] text-[var(--text-muted)] opacity-45 rounded cursor-not-allowed";

  return (
    <>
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
        className="fixed z-50 w-[248px] rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
      >
        {tab.preview && (
          <>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onKeepOpen(tab.id);
                onClose();
              }}
            >
              <span className="flex items-center gap-2.5">
                <Pin className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>Keep Open</span>
              </span>
            </button>
            <div className="my-1 border-t border-[var(--border-subtle)]" />
          </>
        )}

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onCloseTab(tab.id);
            onClose();
          }}
        >
          <span className="flex items-center gap-2.5">
            <X className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <span>Close</span>
          </span>
          <span className="text-[11.5px] font-mono text-[var(--text-muted)]">{mod}+W</span>
        </button>

        <button
          type="button"
          disabled={!hasOthers}
          className={hasOthers ? itemCls : disabledCls}
          onClick={() => {
            onCloseOthers(tab.id);
            onClose();
          }}
        >
          <span className="pl-[26px]">Close Others</span>
        </button>

        <button
          type="button"
          disabled={!hasRight}
          className={hasRight ? itemCls : disabledCls}
          onClick={() => {
            onCloseToRight(tab.id);
            onClose();
          }}
        >
          <span className="pl-[26px]">Close to the Right</span>
        </button>

        <button
          type="button"
          disabled={!hasCleanTabs}
          className={hasCleanTabs ? itemCls : disabledCls}
          onClick={() => {
            onCloseSaved();
            onClose();
          }}
        >
          <span className="pl-[26px]">Close Saved</span>
        </button>

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onCloseAll();
            onClose();
          }}
        >
          <span className="pl-[26px]">Close All</span>
        </button>

        <div className="my-1 border-t border-[var(--border-subtle)]" />

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onMoveToNewWindow(tab.id);
            onClose();
          }}
        >
          <span className="flex items-center gap-2.5">
            <AppWindow className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <span>Move to New Window</span>
          </span>
        </button>

        <div className="my-1 border-t border-[var(--border-subtle)]" />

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
            className={hasTargetRexBlock ? itemCls : disabledCls}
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
                    onSendToRex(tab.host, tab.path, tab.rootPath, "at");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs text-[var(--accent-text)]">@relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onSendToRex(tab.host, tab.path, tab.rootPath, "relative");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onSendToRex(tab.host, tab.path, tab.rootPath, "absolute");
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
            onCopyPath(tab.path, tab.rootPath, "relative");
            onClose();
          }}
        >
          <span className="flex items-center gap-2.5">
            <Copy className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <span>Copy Relative Path</span>
          </span>
        </button>

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onCopyPath(tab.path, tab.rootPath, "absolute");
            onClose();
          }}
        >
          <span className="flex items-center gap-2.5">
            <Copy className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <span>Copy Absolute Path</span>
          </span>
        </button>

        <div className="my-1 border-t border-[var(--border-subtle)]" />

        {isRemote ? (
          <button
            type="button"
            className={itemCls}
            onClick={() => {
              onDownloadRemote(tab.host, tab.path);
              onClose();
            }}
          >
            <span className="flex items-center gap-2.5">
              <Download className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Download Locally...</span>
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onReveal(tab.path);
                onClose();
              }}
            >
              <span className="flex items-center gap-2.5">
                <FolderOpen className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>{fileManagerLabel}</span>
              </span>
            </button>

            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onOpenDefault(tab.path);
                onClose();
              }}
            >
              <span className="flex items-center gap-2.5">
                <ExternalLink className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>Open with Default App</span>
              </span>
            </button>
          </>
        )}

        <button
          type="button"
          className={itemCls}
          onClick={() => {
            onReload(tab.id);
            onClose();
          }}
        >
          <span className="flex items-center gap-2.5">
            <RotateCw className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <span>{isRemote ? "Reload from Remote" : "Reload from Disk"}</span>
          </span>
        </button>
      </div>
    </>
  );
}
