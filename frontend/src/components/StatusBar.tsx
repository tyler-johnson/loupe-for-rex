import { Download, Send, Terminal } from "lucide-react";
import type { TabItem, TargetRexBlock } from "../types";
import { formatBytes, isEditableKind } from "../lib/platform";
import { detectLanguageLabel } from "../lib/editorLanguages";

interface StatusBarProps {
  rexConnecting: boolean;
  rexConnected: boolean;
  rexFound: boolean;
  rexError: string;
  activeTab: TabItem | null;
  availableBlocks: TargetRexBlock[];
  selectedBlockKey: string;
  onSelectBlockKey: (key: string) => void;
  onRefreshRex: () => void;
  onQuickSendActiveFile: () => void;
  formatDisplayPath?: (path: string, host: string) => string;
  updateAvailableVersion?: string;
  onOpenUpdates?: () => void;
}

export function StatusBar({
  rexConnecting,
  rexConnected,
  rexFound,
  rexError,
  activeTab,
  availableBlocks,
  selectedBlockKey,
  onSelectBlockKey,
  onRefreshRex,
  onQuickSendActiveFile,
  formatDisplayPath,
  updateAvailableVersion,
  onOpenUpdates,
}: StatusBarProps) {
  const isConnecting = rexConnecting && !rexConnected;
  const statusText = rexConnected
    ? "Rex Connected"
    : isConnecting
      ? "Connecting to Rex..."
      : rexFound
        ? rexError || "Rex Offline"
        : "Rex Not Found";

  return (
    <footer className="h-[28px] px-3 bg-[var(--bg-shell)] flex items-center justify-between gap-3 text-[13px] text-[var(--text-secondary)] select-none shrink-0">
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

        {activeTab && (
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
                activeTab.host
                  ? `[${activeTab.host}] ${activeTab.path}`
                  : formatDisplayPath
                    ? formatDisplayPath(activeTab.path, activeTab.host)
                    : activeTab.path
              }
            >
              {formatDisplayPath ? formatDisplayPath(activeTab.path, activeTab.host) : activeTab.path}
            </span>
          </>
        )}
      </div>

      {/* Right: optional update pill + file info + target Rex block picker */}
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

        {activeTab && (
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

        {availableBlocks.length > 0 && (
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <select
              aria-label="Target Rex terminal block"
              value={selectedBlockKey}
              onChange={(e) => onSelectBlockKey(e.target.value)}
              className="bg-[var(--bg-surface)] border border-[var(--border-card)] rounded-md px-2 py-0.5 text-[12px] text-[var(--text-primary)] outline-none hover:border-[var(--border-strong)] max-w-[290px] cursor-pointer"
            >
              {availableBlocks.map((b) => {
                const key = `${b.host}::${b.sessionId}::${b.blockId}`;
                const hostPrefix = b.host ? `[${b.host}] ` : "";
                const proc = b.processName ? ` (${b.processName})` : "";
                const label = `${hostPrefix}${b.sessionLabel} / ${b.blockLabel}${proc}${b.focused ? " ★" : ""}`;
                return (
                  <option
                    key={key}
                    value={key}
                    className="bg-[var(--bg-panel)] text-[var(--text-primary)]"
                  >
                    {label}
                  </option>
                );
              })}
            </select>

            {activeTab && (
              <button
                type="button"
                onClick={onQuickSendActiveFile}
                title="Send active file path to target Rex block (without pressing Enter)"
                className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[12.5px] text-[var(--accent-text)] hover:brightness-110 transition-all cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>@file</span>
              </button>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}
