import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronUp, Download, LocateFixed, Send } from "lucide-react";
import { targetBlockKey, type TabItem, type TargetRexBlock } from "../types";
import { formatBytes, isEditableKind, isMacOS } from "../lib/platform";
import { detectLanguageLabel } from "../lib/editorLanguages";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { AgentIcon } from "./AgentIcon";

interface StatusBarProps {
  rexConnecting: boolean;
  rexConnected: boolean;
  rexFound: boolean;
  rexError: string;
  activeTab: TabItem | null;
  availableBlocks: TargetRexBlock[];
  targetBlockMode: "auto" | "manual";
  effectiveTargetBlock: TargetRexBlock | null;
  autoTargetBlock: TargetRexBlock | null;
  onSelectAutoTarget: () => void;
  onSelectManualBlockKey: (key: string) => void;
  onRefreshRex: () => void;
  onQuickSendActiveFile: () => void;
  formatDisplayPath?: (path: string, host: string) => string;
  updateAvailableVersion?: string;
  onOpenUpdates?: () => void;
  osName?: string;
}

function formatSessionDisplay(block: TargetRexBlock): string {
  return block.host ? `${block.host}/${block.sessionLabel}` : block.sessionLabel;
}

export function StatusBar({
  rexConnecting,
  rexConnected,
  rexFound,
  rexError,
  activeTab,
  availableBlocks,
  targetBlockMode,
  effectiveTargetBlock,
  autoTargetBlock,
  onSelectAutoTarget,
  onSelectManualBlockKey,
  onRefreshRex,
  onQuickSendActiveFile,
  formatDisplayPath,
  updateAvailableVersion,
  onOpenUpdates,
  osName = "",
}: StatusBarProps) {
  // macOS 26 windows have large rounded corners; inset the bar ends so they clear the curve.
  const mac = isMacOS(osName);
  const [pickerOpen, setPickerOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [popoverPos, setPopoverPos] = useState<{
    left: number;
    bottom: number;
    width: number;
    ready: boolean;
  }>({
    left: 8,
    bottom: 34,
    width: 360,
    ready: false,
  });

  // Close popover if blocks disappear
  useEffect(() => {
    if (availableBlocks.length === 0 && pickerOpen) {
      setPickerOpen(false);
    }
  }, [availableBlocks.length, pickerOpen]);

  // Dismiss popover on Escape, window blur, or global menu dismiss signal
  useEffect(() => {
    if (!pickerOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    const handleDismiss = () => setPickerOpen(false);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    };
  }, [pickerOpen]);

  // Anchor upward popover cleanly above the trigger button, clamped inside viewport
  useLayoutEffect(() => {
    if (!pickerOpen) return;
    const compute = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      const width = Math.min(360, Math.max(220, vw - margin * 2));
      if (!rect) {
        setPopoverPos({ left: Math.max(margin, vw - width - margin), bottom: 34, width, ready: true });
        return;
      }
      const idealLeft = rect.right - width;
      const clampedLeft = Math.max(margin, Math.min(idealLeft, vw - width - margin));
      const bottom = Math.max(margin, vh - rect.top + 6);
      setPopoverPos({
        left: Math.round(clampedLeft),
        bottom: Math.round(bottom),
        width: Math.round(width),
        ready: true,
      });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [pickerOpen]);

  const isConnecting = rexConnecting && !rexConnected;
  const statusText = rexConnected
    ? "Rex Connected"
    : isConnecting
      ? "Connecting to Rex..."
      : rexFound
        ? rexError || "Rex Offline"
        : "Rex Not Found";

  const effectiveKey = effectiveTargetBlock ? targetBlockKey(effectiveTargetBlock) : "";
  const effectiveTitle = effectiveTargetBlock
    ? effectiveTargetBlock.title || effectiveTargetBlock.blockLabel
    : "";
  const effectiveSessionDisplay = effectiveTargetBlock
    ? formatSessionDisplay(effectiveTargetBlock)
    : "";
  const triggerTooltip = effectiveTargetBlock
    ? `Target Rex pane for "Send to Rex" (${
        targetBlockMode === "auto" ? "Auto" : "Pinned"
      }): ${effectiveTitle} · ${effectiveSessionDisplay} — click to switch`
    : "Target Rex pane";

  return (
    <footer className={`${mac ? "h-[32px] pb-1 px-5" : "h-[28px] px-3"} bg-[var(--bg-shell)] flex items-center justify-between gap-3 text-[13px] text-[var(--text-secondary)] select-none shrink-0`}>
      {/* Left: Rex connection + active file path */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onRefreshRex}
          title="Click to refresh Rex connection"
          className="flex items-center gap-2 hover:text-[var(--text-heading)] transition-colors shrink-0 cursor-pointer"
        >
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              rexConnected
                ? "bg-[#34d399]"
                : isConnecting
                  ? "bg-[var(--accent)] animate-pulse"
                  : rexFound
                    ? "bg-[#f59e0b]"
                    : "bg-[var(--text-muted)]"
            }`}
          />
          <span>{statusText}</span>
        </button>

        {activeTab && activeTab.kind !== "newtab" && (
          <>
            <span className="text-[var(--border-strong)]">|</span>
            {activeTab.host && (
              <span
                title={`Remote host: ${activeTab.host}`}
                className="font-mono text-[11px] leading-[1.3] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] shrink-0"
              >
                {activeTab.host}
              </span>
            )}
            <span
              className="font-mono text-[12.5px] text-[var(--text-primary)] truncate"
              title={
                activeTab.kind === "web"
                  ? activeTab.webUrl || activeTab.name
                  : activeTab.host
                    ? `[${activeTab.host}] ${activeTab.path}`
                    : formatDisplayPath
                      ? formatDisplayPath(activeTab.path, activeTab.host)
                      : activeTab.path
              }
            >
              {activeTab.kind === "web"
                ? activeTab.webUrl || activeTab.name
                : formatDisplayPath
                  ? formatDisplayPath(activeTab.path, activeTab.host)
                  : activeTab.path}
            </span>
          </>
        )}
      </div>

      {/* Right: optional update pill + file info + target Rex pane picker */}
      <div className="flex items-center gap-3 shrink-0">
        {updateAvailableVersion && onOpenUpdates && (
          <button
            type="button"
            onClick={onOpenUpdates}
            title="Open Settings → Updates to review and install"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[11.5px] leading-tight text-[var(--accent-text)] hover:brightness-110 transition-all cursor-pointer shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>
              {updateAvailableVersion.startsWith("v")
                ? updateAvailableVersion
                : `v${updateAvailableVersion}`}{" "}
              available
            </span>
          </button>
        )}

        {activeTab && activeTab.kind !== "newtab" && activeTab.kind !== "web" && (
          <div className="flex items-center gap-2 font-mono text-[12.5px] text-[var(--text-muted)]">
            {isEditableKind(activeTab.kind) && (
              <>
                <span className="text-[var(--text-secondary)]">
                  {detectLanguageLabel(activeTab.name)}
                </span>
                <span>·</span>
              </>
            )}
            <span>{activeTab.encoding}</span>
            <span>·</span>
            <span>{formatBytes(activeTab.size)}</span>
          </div>
        )}

        {availableBlocks.length > 0 && effectiveTargetBlock && (
          <div className="flex items-center gap-2">
            {/* Custom Rex-style Target Pane Picker Trigger */}
            <button
              ref={triggerRef}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={pickerOpen}
              aria-label="Target Rex terminal pane"
              title={triggerTooltip}
              onClick={() => setPickerOpen((v) => !v)}
              className={`max-w-[340px] min-w-[160px] h-[22px] px-2 rounded-md bg-[var(--bg-surface)] border flex items-center gap-1.5 overflow-hidden cursor-pointer transition-colors ${
                pickerOpen
                  ? "border-[var(--accent)]"
                  : "border-[var(--border-card)] hover:border-[var(--border-strong)]"
              }`}
            >
              <AgentIcon app={effectiveTargetBlock.app} className="w-3.5 h-3.5 shrink-0" />
              <span className="flex-1 min-w-[72px] truncate text-left text-[12.5px] text-[var(--text-primary)]">
                {effectiveTitle}
              </span>
              <span className="shrink max-w-[110px] min-w-[42px] truncate text-[11.5px] text-[var(--text-muted)]">
                {effectiveSessionDisplay}
              </span>
              {targetBlockMode === "auto" && (
                <span className="text-[10.5px] leading-none px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] shrink-0">
                  Auto
                </span>
              )}
              <ChevronUp
                className={`w-3 h-3 text-[var(--text-muted)] shrink-0 transition-transform ${
                  pickerOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {activeTab && (
              <button
                type="button"
                onClick={onQuickSendActiveFile}
                title={`Send active file path to ${effectiveTitle} (${effectiveSessionDisplay}) without pressing Enter`}
                className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[12.5px] text-[var(--accent-text)] hover:brightness-110 transition-all cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>@file</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Full-screen transparent click shield above iframes when target picker is open */}
      {pickerOpen && (
        <>
          <div
            className="fixed inset-0 z-40"
            onMouseDown={(e) => {
              e.preventDefault();
              setPickerOpen(false);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setPickerOpen(false);
            }}
          />

          <div
            role="listbox"
            aria-label="Select target Rex terminal pane"
            style={{
              left: `${popoverPos.left}px`,
              bottom: `${popoverPos.bottom}px`,
              width: `${popoverPos.width}px`,
              visibility: popoverPos.ready ? "visible" : "hidden",
            }}
            onMouseDown={(e) => e.preventDefault()}
            className="fixed z-50 max-h-[min(360px,calc(100vh-80px))] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
          >
            {/* Top option: Smart Auto */}
            <button
              type="button"
              role="option"
              aria-selected={targetBlockMode === "auto"}
              onClick={() => {
                onSelectAutoTarget();
                setPickerOpen(false);
              }}
              className={`w-full flex items-start gap-2 px-2.5 py-1.5 rounded text-left transition-colors cursor-pointer ${
                targetBlockMode === "auto"
                  ? "bg-[var(--bg-active)]"
                  : "hover:bg-[var(--bg-hover)]"
              }`}
            >
              <LocateFixed className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                  Auto (Follow Active File &amp; Rex Focus)
                </div>
                {autoTargetBlock && (
                  <div className="text-[11.5px] text-[var(--text-muted)] truncate mt-0.5">
                    Currently: {autoTargetBlock.title || autoTargetBlock.blockLabel} ·{" "}
                    {formatSessionDisplay(autoTargetBlock)}
                  </div>
                )}
              </div>
              <span className="w-4 h-4 flex items-center justify-center shrink-0 mt-0.5">
                {targetBlockMode === "auto" && (
                  <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                )}
              </span>
            </button>

            <div className="my-1 border-t border-[var(--border-subtle)]" />

            {/* Live Rex pane rows */}
            <div className="space-y-0.5">
              {availableBlocks.map((b) => {
                const key = targetBlockKey(b);
                const paneTitle = b.title || b.blockLabel;
                const isEffective = key === effectiveKey;
                const isManualSelected = targetBlockMode === "manual" && isEffective;
                const isAutoActive = targetBlockMode === "auto" && isEffective;

                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={isManualSelected}
                    title={`${paneTitle} · ${formatSessionDisplay(b)}${b.cwd ? `\n${b.cwd}` : ""}`}
                    onClick={() => {
                      onSelectManualBlockKey(key);
                      setPickerOpen(false);
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-left transition-colors cursor-pointer ${
                      isManualSelected
                        ? "bg-[var(--bg-active)]"
                        : isAutoActive
                          ? "bg-[var(--bg-active)]/55 hover:bg-[var(--bg-hover)]"
                          : "hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <AgentIcon app={b.app} className="w-4 h-4 shrink-0" />
                    <span className="flex-1 min-w-0 truncate text-[13px] text-[var(--text-primary)]">
                      {paneTitle}
                    </span>
                    <span className="shrink-0 max-w-[136px] flex items-center gap-1.5 min-w-0">
                      {b.host && (
                        <span className="font-mono text-[10px] leading-[1.2] px-1 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] shrink-0">
                          {b.host}
                        </span>
                      )}
                      <span className="truncate text-[12px] text-[var(--text-muted)]">
                        {b.sessionLabel}
                      </span>
                    </span>
                    <span className="w-4 h-4 flex items-center justify-center shrink-0">
                      {isManualSelected ? (
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                      ) : isAutoActive ? (
                        <Check className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </footer>
  );
}
