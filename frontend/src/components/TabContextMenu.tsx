import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AppWindow,
  Check,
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
import type { RexSession } from "../../bindings/loupe-for-rex/models";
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
  availableBlocks?: TargetRexBlock[];
  sessions?: RexSession[];
  onClose: () => void;
  onKeepOpen: (tabId: string) => void;
  onMoveToNewWindow: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onCloseToRight: (tabId: string) => void;
  onCloseSaved: () => void;
  onCloseAll: () => void;
  onSendToRex: (host: string, path: string, rootPath: string, targetBlock: TargetRexBlock) => void;
  onCopyPath: (path: string, rootPath: string, mode: "at" | "relative" | "absolute") => void;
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
  availableBlocks = [],
  sessions = [],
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
  const [activeSubmenu, setActiveSubmenu] = useState<"send" | "copy" | null>(null);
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

  const openSubmenu = (which: "send" | "copy") => {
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
    setActiveSubmenu(null);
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
  const hasFilePath = Boolean(tab.path) && tab.kind !== "newtab" && tab.kind !== "web";
  const isWebTab = tab.kind === "web";
  const isRemote = !!tab.host;
  const isWindowsPath =
    /^[a-zA-Z]:[\\/]/.test(tab.path) || (!isRemote && osName === "windows");
  const absolutePathLabel = isWindowsPath ? "C:\\absolute\\path" : "/absolute/path";
  const hasOthers = totalTabs > 1;
  const hasRight = tabIndex < totalTabs - 1;
  const mod = modKeyLabel(osName);

  const menuWidth = 248;
  const subMenuLeft = pos.left + menuWidth + 236 > window.innerWidth;
  const sendSessionOptions = sessions.flatMap((s) => {
    const sessHost = s.host || "";
    const sessionBlocks = availableBlocks.filter(
      (b) => b.host === sessHost && b.sessionId === s.sessionId
    );
    if (sessionBlocks.length === 0) return [];
    const isSelected = Boolean(
      targetRexBlock &&
        targetRexBlock.host === sessHost &&
        targetRexBlock.sessionId === s.sessionId
    );
    const chosenBlock =
      isSelected && targetRexBlock
        ? targetRexBlock
        : (sessionBlocks.find((b) => b.focused) ?? sessionBlocks[0]);
    return [
      {
        key: `${sessHost}::${s.sessionId}`,
        host: sessHost,
        sessionLabel: s.label || s.sessionId.slice(0, 12),
        block: chosenBlock,
        isSelected,
      },
    ];
  });
  const canSendToRex = hasTargetRexBlock && sendSessionOptions.length > 0;
  const rexSubOpen = activeSubmenu === "send";
  const copySubOpen = activeSubmenu === "copy";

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

        {hasFilePath && (
          <>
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
          </>
        )}

        {/* Send to Rex submenu (lists open sessions, highlights bottom-right target) */}
        {hasFilePath && (
          <>
            <div
          className="relative"
          onMouseEnter={() => canSendToRex && openSubmenu("send")}
          onMouseLeave={scheduleCloseSubmenu}
        >
          <button
            type="button"
            disabled={!canSendToRex}
            onClick={() => canSendToRex && (rexSubOpen ? setActiveSubmenu(null) : openSubmenu("send"))}
            className={
              canSendToRex
                ? `${itemCls}${rexSubOpen ? " bg-[var(--bg-hover)]" : ""}`
                : disabledCls
            }
          >
            <span className="flex items-center gap-2.5">
              <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>Send to Rex</span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          </button>

          {rexSubOpen && canSendToRex && (
            <div
              onMouseEnter={() => openSubmenu("send")}
              onMouseLeave={scheduleCloseSubmenu}
              className={`absolute -top-1.5 z-50 ${
                subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
              }`}
            >
              <div className="w-[232px] max-h-[280px] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 space-y-0.5">
                {sendSessionOptions.map((opt) => {
                  const paneTitle = opt.block.title || opt.block.blockLabel;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      title={`${opt.sessionLabel} · ${paneTitle}${opt.host ? ` [${opt.host}]` : ""}`}
                      className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left rounded transition-colors cursor-pointer ${
                        opt.isSelected
                          ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
                          : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                      onClick={() => {
                        onSendToRex(tab.host, tab.path, tab.rootPath, opt.block);
                        onClose();
                      }}
                    >
                      <AgentIcon app={opt.block.app} className="w-3.5 h-3.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] truncate leading-tight flex items-center gap-1.5">
                          <span className="truncate">{opt.sessionLabel}</span>
                          {opt.host && (
                            <span className="text-[10px] font-mono px-1 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0">
                              {opt.host}
                            </span>
                          )}
                        </div>
                        {paneTitle && paneTitle !== opt.sessionLabel && (
                          <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5 font-normal">
                            {paneTitle}
                          </div>
                        )}
                      </div>
                      {opt.isSelected && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Copy Path submenu */}
        <div
          className="relative"
          onMouseEnter={() => openSubmenu("copy")}
          onMouseLeave={scheduleCloseSubmenu}
        >
          <button
            type="button"
            onClick={() => (copySubOpen ? setActiveSubmenu(null) : openSubmenu("copy"))}
            className={`${itemCls}${copySubOpen ? " bg-[var(--bg-hover)]" : ""}`}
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
                    onCopyPath(tab.path, tab.rootPath, "at");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs text-[var(--accent-text)]">@relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onCopyPath(tab.path, tab.rootPath, "relative");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">relative/path</span>
                </button>
                <button
                  type="button"
                  className={itemCls}
                  onClick={() => {
                    onCopyPath(tab.path, tab.rootPath, "absolute");
                    onClose();
                  }}
                >
                  <span className="font-mono text-xs">{absolutePathLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>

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
        </>
        )}

        {isWebTab && tab.webUrl && (
          <button
            type="button"
            className={itemCls}
            onClick={() => {
              onOpenDefault(tab.webUrl!);
              onClose();
            }}
          >
            <span className="flex items-center gap-2.5">
              <ExternalLink className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Open in Default Browser</span>
            </span>
          </button>
        )}

        {tab.kind !== "newtab" && (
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
              <span>
                {isWebTab ? "Reload" : isRemote ? "Reload from Remote" : "Reload from Disk"}
              </span>
            </span>
          </button>
        )}
      </div>
    </>
  );
}
