import { Code2, Columns2, Eye, Save, X } from "lucide-react";
import type { TabItem, ViewMode } from "../types";
import { FileIcon } from "../lib/fileIcons";
import { modKeyLabel } from "../lib/platform";

interface TabBarProps {
  tabs: TabItem[];
  activeTabId: string | null;
  osName: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onTabContextMenu: (e: React.MouseEvent, tab: TabItem, index: number) => void;
  onChangeViewMode: (tabId: string, mode: ViewMode) => void;
  onSaveActive: () => void;
}

export function TabBar({
  tabs,
  activeTabId,
  osName,
  onSelectTab,
  onCloseTab,
  onTabContextMenu,
  onChangeViewMode,
  onSaveActive,
}: TabBarProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const mod = modKeyLabel(osName);

  const showMarkdownToggle = activeTab?.kind === "markdown";
  const showHtmlToggle = activeTab?.kind === "html" || activeTab?.kind === "svg";

  return (
    <div className="h-10 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0 select-none">
      <div className="flex items-center min-w-0 flex-1 h-full overflow-x-auto no-scrollbar">
        {tabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              title={tab.host ? `[${tab.host}] ${tab.path}` : tab.path}
              onClick={() => onSelectTab(tab.id)}
              onContextMenu={(e) => onTabContextMenu(e, tab, idx)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              className={`group relative flex items-center gap-2 h-full px-3.5 max-w-[230px] border-r border-[var(--border-subtle)] cursor-pointer transition-colors shrink-0 ${
                isActive
                  ? "bg-[var(--bg-base)] text-[var(--text-heading)] font-medium"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
              }`}
            >
              {isActive && (
                <span className="absolute top-0 left-0 right-0 h-[2px] bg-[var(--accent)]" />
              )}
              <FileIcon name={tab.name} ext={tab.ext} className="w-4 h-4 shrink-0" />
              <span className="text-[13.5px] truncate">{tab.name}</span>
              {tab.host && (
                <span className="text-[10px] font-mono leading-[1.3] px-1 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                  {tab.host}
                </span>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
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
              title={`Toggle Preview / Source (${mod}+Shift+V)`}
            >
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
                onClick={() => onChangeViewMode(activeTab.id, "split")}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition-colors cursor-pointer ${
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

          {showHtmlToggle && (
            <div
              className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-xs"
              title={`Toggle Preview / Source (${mod}+Shift+V)`}
            >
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
        </div>
      )}
    </div>
  );
}
