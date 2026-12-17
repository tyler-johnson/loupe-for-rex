import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppWindow,
  Code2,
  Columns2,
  Eye,
  FileDiff,
  GitCompareArrows,
  Globe,
  Plus,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import type { TabItem, ViewMode } from "../types";
import { FileIcon } from "../lib/fileIcons";
import { modKeyLabel } from "../lib/platform";

interface TabBarProps {
  tabs: TabItem[];
  activeTabId: string | null;
  osName: string;
  activeTabInGitRepo?: boolean;
  activeTabHasGitChanges?: boolean;
  onSelectTab: (tabId: string) => void;
  onNewTab: () => void;
  onPinTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onReorderTab: (fromIndex: number, toIndex: number) => void;
  onDetachTabToNewWindow: (tabId: string, screenX: number, screenY: number) => void;
  onTabContextMenu: (e: React.MouseEvent, tab: TabItem, index: number) => void;
  onChangeViewMode: (tabId: string, mode: ViewMode) => void;
  onToggleDiffMode?: (tabId: string) => void;
  onSaveActive: () => void;
}

interface TabDragState {
  tab: TabItem;
  fromIndex: number;
  clientX: number;
  clientY: number;
  willTearOff: boolean;
  insertSlot: number | null;
  indicatorX: number | null;
  indicatorTop: number;
  indicatorHeight: number;
}

interface PendingDrag {
  tab: TabItem;
  fromIndex: number;
  startX: number;
  startY: number;
}

const DRAG_THRESHOLD_PX = 6;

export function TabBar({
  tabs,
  activeTabId,
  osName,
  activeTabInGitRepo = false,
  activeTabHasGitChanges = false,
  onSelectTab,
  onNewTab,
  onPinTab,
  onCloseTab,
  onReorderTab,
  onDetachTabToNewWindow,
  onTabContextMenu,
  onChangeViewMode,
  onToggleDiffMode,
  onSaveActive,
}: TabBarProps) {
  const [dragState, setDragState] = useState<TabDragState | null>(null);

  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const tabElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingDragRef = useRef<PendingDrag | null>(null);
  const activeDragRef = useRef<TabDragState | null>(null);
  const suppressNextClickRef = useRef(false);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);

  const tabsRef = useRef(tabs);
  const onReorderTabRef = useRef(onReorderTab);
  const onDetachTabRef = useRef(onDetachTabToNewWindow);
  tabsRef.current = tabs;
  onReorderTabRef.current = onReorderTab;
  onDetachTabRef.current = onDetachTabToNewWindow;

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const mod = modKeyLabel(osName);

  const showMarkdownToggle = activeTab?.kind === "markdown";
  const showHtmlToggle = activeTab?.kind === "html" || activeTab?.kind === "svg";
  const isDiffActive = activeTab?.viewMode === "diff" || activeTab?.viewMode === "rich-diff";
  const canDiffActiveTab = Boolean(
    activeTab &&
      !activeTab.host &&
      activeTab.kind !== "newtab" &&
      activeTab.kind !== "web" &&
      activeTab.kind !== "pdf" &&
      activeTab.kind !== "video" &&
      activeTab.kind !== "audio" &&
      activeTab.kind !== "binary" &&
      (activeTabInGitRepo || Boolean(activeTab.diff))
  );
  const showMarkdownDiffTabs = showMarkdownToggle && (isDiffActive || activeTabHasGitChanges || Boolean(activeTab?.diff));

  const computeDragGeometry = useCallback(
    (clientX: number, clientY: number, fromIndex: number) => {
      const stripRect = tabStripRef.current?.getBoundingClientRect();
      if (!stripRect) {
        return {
          willTearOff: true,
          insertSlot: null as number | null,
          indicatorX: null as number | null,
          indicatorTop: 0,
          indicatorHeight: 28,
        };
      }

      const indicatorTop = stripRect.top + 4;
      const indicatorHeight = Math.max(16, stripRect.height - 8);

      const withinTabStrip =
        clientY >= stripRect.top - 36 &&
        clientY <= stripRect.bottom + 48 &&
        clientX >= -24 &&
        clientX <= window.innerWidth + 24;

      if (!withinTabStrip) {
        return {
          willTearOff: true,
          insertSlot: null as number | null,
          indicatorX: null as number | null,
          indicatorTop,
          indicatorHeight,
        };
      }

      const currentTabs = tabsRef.current;
      const rects: DOMRect[] = [];
      for (const t of currentTabs) {
        const el = tabElsRef.current.get(t.id);
        if (el) {
          rects.push(el.getBoundingClientRect());
        }
      }

      let insertSlot = rects.length;
      for (let i = 0; i < rects.length; i++) {
        const mid = rects[i].left + rects[i].width / 2;
        if (clientX < mid) {
          insertSlot = i;
          break;
        }
      }

      let indicatorX: number | null = null;
      if (insertSlot !== fromIndex && insertSlot !== fromIndex + 1 && rects.length > 0) {
        const rawX =
          insertSlot < rects.length
            ? rects[insertSlot].left - 1
            : rects[rects.length - 1].right - 1;
        indicatorX = Math.max(stripRect.left, Math.min(stripRect.right - 2, rawX));
      }

      return {
        willTearOff: false,
        insertSlot,
        indicatorX,
        indicatorTop,
        indicatorHeight,
      };
    },
    []
  );

  const stopDragSession = useCallback(() => {
    if (cleanupDragListenersRef.current) {
      cleanupDragListenersRef.current();
      cleanupDragListenersRef.current = null;
    }
    pendingDragRef.current = null;
    activeDragRef.current = null;
    setDragState(null);
  }, []);

  useEffect(() => stopDragSession, [stopDragSession]);

  const handleTabMouseDown = useCallback(
    (e: React.MouseEvent, tab: TabItem, idx: number) => {
      if (e.button === 1) {
        e.preventDefault();
        onCloseTab(tab.id);
        return;
      }
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("[data-tab-close]")) return;

      stopDragSession();

      pendingDragRef.current = {
        tab,
        fromIndex: idx,
        startX: e.clientX,
        startY: e.clientY,
      };

      const handleMouseMove = (moveEv: MouseEvent) => {
        const pending = pendingDragRef.current;
        if (!pending) return;

        if (!activeDragRef.current) {
          const dist = Math.hypot(moveEv.clientX - pending.startX, moveEv.clientY - pending.startY);
          if (dist <= DRAG_THRESHOLD_PX) return;
        }

        moveEv.preventDefault();
        const geom = computeDragGeometry(moveEv.clientX, moveEv.clientY, pending.fromIndex);
        const nextState: TabDragState = {
          tab: pending.tab,
          fromIndex: pending.fromIndex,
          clientX: moveEv.clientX,
          clientY: moveEv.clientY,
          ...geom,
        };
        activeDragRef.current = nextState;
        setDragState(nextState);
      };

      const handleMouseUp = (upEv: MouseEvent) => {
        const finished = activeDragRef.current;
        stopDragSession();

        if (!finished) return;

        suppressNextClickRef.current = true;
        window.requestAnimationFrame(() => {
          suppressNextClickRef.current = false;
        });

        const finalGeom = computeDragGeometry(upEv.clientX, upEv.clientY, finished.fromIndex);
        if (finalGeom.willTearOff) {
          onDetachTabRef.current(finished.tab.id, upEv.screenX, upEv.screenY);
          return;
        }

        if (
          finalGeom.insertSlot !== null &&
          finalGeom.insertSlot !== finished.fromIndex &&
          finalGeom.insertSlot !== finished.fromIndex + 1
        ) {
          const toIndex =
            finalGeom.insertSlot > finished.fromIndex
              ? finalGeom.insertSlot - 1
              : finalGeom.insertSlot;
          onReorderTabRef.current(finished.fromIndex, toIndex);
        }
      };

      const handleKeyDown = (keyEv: KeyboardEvent) => {
        if (keyEv.key === "Escape") {
          keyEv.preventDefault();
          stopDragSession();
        }
      };

      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
      window.addEventListener("keydown", handleKeyDown);
      cleanupDragListenersRef.current = () => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        window.removeEventListener("keydown", handleKeyDown);
      };
    },
    [computeDragGeometry, onCloseTab, stopDragSession]
  );

  return (
    <div className="h-10 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0 select-none">
      <div
        ref={tabStripRef}
        onWheel={(e) => {
          const el = tabStripRef.current;
          if (!el || el.scrollWidth <= el.clientWidth) return;
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            el.scrollLeft += e.deltaY;
          }
        }}
        className="flex items-center min-w-0 flex-1 h-full overflow-x-auto overflow-y-hidden no-scrollbar"
      >
        {tabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          const isDraggingThis = dragState?.tab.id === tab.id;
          const baseTitle =
            tab.kind === "newtab"
              ? "New Tab"
              : tab.kind === "web"
                ? tab.webUrl || tab.name
                : tab.host
                  ? `[${tab.host}] ${tab.path}`
                  : tab.path;
          const tabTitle = tab.preview
            ? `${baseTitle} (Preview — double-click to keep open)`
            : baseTitle;

          return (
            <div
              key={tab.id}
              ref={(el) => {
                if (el) tabElsRef.current.set(tab.id, el);
                else tabElsRef.current.delete(tab.id);
              }}
              role="tab"
              aria-selected={isActive}
              title={tabTitle}
              onClick={() => {
                if (suppressNextClickRef.current) return;
                onSelectTab(tab.id);
              }}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest("[data-tab-close]")) return;
                if (tab.preview) {
                  onPinTab(tab.id);
                }
              }}
              onContextMenu={(e) => onTabContextMenu(e, tab, idx)}
              onMouseDown={(e) => handleTabMouseDown(e, tab, idx)}
              className={`group relative flex items-center gap-2 h-full px-3.5 max-w-[230px] border-r border-[var(--border-subtle)] cursor-pointer transition-colors shrink-0 ${
                isActive
                  ? "bg-[var(--bg-base)] text-[var(--text-heading)] font-medium"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
              } ${isDraggingThis ? "opacity-50" : ""}`}
            >
              {isActive && (
                <span className="absolute top-0 left-0 right-0 h-[2px] bg-[var(--accent)]" />
              )}
              {tab.kind === "newtab" || tab.kind === "web" ? (
                <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" />
              ) : tab.viewMode === "diff" || tab.viewMode === "rich-diff" ? (
                <GitCompareArrows className="w-4 h-4 text-[var(--accent)] shrink-0" />
              ) : (
                <FileIcon name={tab.name} ext={tab.ext} className="w-4 h-4 shrink-0" />
              )}
              <span
                className={`text-[13.5px] truncate ${tab.preview ? "italic" : "not-italic"}`}
              >
                {tab.name}
              </span>
              {tab.host && (
                <span className="text-[10px] font-mono leading-[1.3] px-1 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                  {tab.host}
                </span>
              )}

              <button
                type="button"
                data-tab-close="true"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                title={`Close (${mod}+W)`}
                className="ml-1 w-5 h-5 rounded flex items-center justify-center hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
              >
                {tab.dirty ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[var(--accent)] group-hover:hidden" />
                    <X className="w-3.5 h-3.5 hidden group-hover:block text-[var(--text-secondary)]" />
                  </>
                ) : (
                  <X className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-heading)] transition-opacity" />
                )}
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewTab}
          title={`New Tab (${mod}+T)`}
          aria-label="New Tab"
          className="flex items-center justify-center w-8 h-8 mx-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Right contextual controls for active tab */}
      {activeTab && (
        <div className="flex items-center gap-2 px-3 shrink-0 border-l border-[var(--border-subtle)] h-full">
          {activeTab.dirty && (
            <button
              type="button"
              onClick={onSaveActive}
              title={`Save (${mod}+S)`}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-xs text-[var(--accent-text)] hover:brightness-110 cursor-pointer transition-all"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save</span>
            </button>
          )}

          {showMarkdownToggle && (
            <div
              className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-xs"
              title={`Toggle View Mode (${mod}+Shift+V)`}
            >
              {showMarkdownDiffTabs && (
                <>
                  <button
                    type="button"
                    onClick={() => onChangeViewMode(activeTab.id, "rich-diff")}
                    className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                      activeTab.viewMode === "rich-diff"
                        ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Rendered Diff</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeViewMode(activeTab.id, "diff")}
                    className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                      activeTab.viewMode === "diff"
                        ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                    }`}
                  >
                    <FileDiff className="w-3.5 h-3.5" />
                    <span>Source Diff</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => onChangeViewMode(activeTab.id, "preview")}
                className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                  activeTab.viewMode === "preview"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode(activeTab.id, "split")}
                className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                  activeTab.viewMode === "split"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode(activeTab.id, "source")}
                className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                  activeTab.viewMode === "source"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>Source</span>
              </button>
            </div>
          )}

          {showHtmlToggle && (
            <div
              className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-xs"
              title={`Toggle Preview / Source (${mod}+Shift+V)`}
            >
              {canDiffActiveTab && (
                <button
                  type="button"
                  onClick={() => onChangeViewMode(activeTab.id, "diff")}
                  className={`flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                    activeTab.viewMode === "diff"
                      ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                  }`}
                >
                  <FileDiff className="w-3.5 h-3.5" />
                  <span>Diff</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onChangeViewMode(activeTab.id, "preview")}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  activeTab.viewMode === "preview"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode(activeTab.id, "source")}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  activeTab.viewMode === "source"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>Source</span>
              </button>
            </div>
          )}

          {!showHtmlToggle &&
            !(showMarkdownToggle && showMarkdownDiffTabs) &&
            canDiffActiveTab &&
            onToggleDiffMode && (
              <button
                type="button"
                onClick={() => onToggleDiffMode(activeTab.id)}
                title={isDiffActive ? "Exit Diff View" : "View Git Diff"}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors cursor-pointer ${
                  isDiffActive
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)] font-medium"
                    : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileDiff className="w-3.5 h-3.5" />
                <span>Diff</span>
              </button>
            )}
        </div>
      )}

      {/* Invisible drag overlay so iframes (HtmlPreview/PdfViewer) never swallow mouse events */}
      {dragState && <div className="fixed inset-0 z-40 cursor-grabbing" />}

      {/* Crisp 2px accent drop indicator when reordering inside the tab strip */}
      {dragState && !dragState.willTearOff && dragState.indicatorX !== null && (
        <div
          style={{
            left: `${dragState.indicatorX}px`,
            top: `${dragState.indicatorTop}px`,
            height: `${dragState.indicatorHeight}px`,
          }}
          className="fixed z-50 w-[2px] rounded-full bg-[var(--accent)] pointer-events-none shadow-[0_0_6px_var(--accent)]"
        />
      )}

      {/* Floating drag ghost pill near cursor */}
      {dragState && (
        <div
          style={{
            left: `${Math.max(
              8,
              Math.min(
                window.innerWidth - (dragState.willTearOff ? 290 : 210),
                dragState.clientX + 14
              )
            )}px`,
            top: `${Math.max(8, Math.min(window.innerHeight - 44, dragState.clientY + 14))}px`,
          }}
          className={`fixed z-50 pointer-events-none flex items-center gap-2 px-3 py-1.5 rounded-lg border shadow-2xl text-[13px] select-none transition-colors ${
            dragState.willTearOff
              ? "bg-[var(--bg-panel)] border-[var(--accent)] text-[var(--text-heading)]"
              : "bg-[var(--bg-panel)]/95 border-[var(--border-strong)] text-[var(--text-heading)]"
          }`}
        >
          <FileIcon
            name={dragState.tab.name}
            ext={dragState.tab.ext}
            className="w-4 h-4 shrink-0"
          />
          <span
            className={`max-w-[160px] truncate ${dragState.tab.preview ? "italic" : "not-italic"}`}
          >
            {dragState.tab.name}
          </span>
          {dragState.willTearOff && (
            <span className="ml-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[11px] font-medium text-[var(--accent-text)] whitespace-nowrap">
              <AppWindow className="w-3 h-3 shrink-0" />
              <span>Open in New Window</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
