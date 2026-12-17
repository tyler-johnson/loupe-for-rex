import { GitBranch, GitCompareArrows, RefreshCw } from "lucide-react";
import type { GitDiffMode } from "../../types";

interface DiffBaseBarProps {
  mode: GitDiffMode;
  baseLabel: string;
  activeBaseRef: string;
  availableRefs?: string[];
  compareName?: string;
  oldRelPath?: string;
  loading?: boolean;
  onChangeMode?: (mode: "working" | "staged" | "branch") => void;
  onChangeBaseRef?: (baseRef: string) => void;
  onRefresh?: () => void;
  rightSlot?: React.ReactNode;
}

export function DiffBaseBar({
  mode,
  baseLabel,
  activeBaseRef,
  availableRefs = [],
  compareName,
  oldRelPath,
  loading = false,
  onChangeMode,
  onChangeBaseRef,
  onRefresh,
  rightSlot,
}: DiffBaseBarProps) {
  return (
    <div className="flex items-center justify-between gap-2 h-10 px-3 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0 select-none overflow-x-auto overflow-y-hidden no-scrollbar">
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        {mode === "compare" ? (
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
            <GitCompareArrows className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="font-medium truncate max-w-[260px]">
              Comparing with {compareName || baseLabel}
            </span>
          </div>
        ) : (
          <>
            {onChangeMode && (
              <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11.5px]">
                {(
                  [
                    { id: "working", label: "Working" },
                    { id: "staged", label: "Staged" },
                    { id: "branch", label: "Branch" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeMode(item.id)}
                    className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                      mode === item.id
                        ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            {mode === "branch" && onChangeBaseRef && availableRefs.length > 0 ? (
              <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                <GitBranch className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="text-[var(--text-muted)]">vs</span>
                <select
                  value={activeBaseRef || availableRefs[0] || ""}
                  onChange={(e) => onChangeBaseRef(e.target.value)}
                  aria-label="Compare base branch or ref"
                  className="h-6 max-w-[160px] rounded bg-[var(--bg-base)] border border-[var(--border-strong)] px-1.5 text-xs font-mono text-[var(--text-heading)] focus:outline-none focus:border-[var(--accent)] cursor-pointer"
                >
                  {availableRefs.map((ref) => (
                    <option key={ref} value={ref}>
                      {ref}
                    </option>
                  ))}
                  {activeBaseRef && !availableRefs.includes(activeBaseRef) && (
                    <option value={activeBaseRef}>{activeBaseRef}</option>
                  )}
                </select>
              </div>
            ) : (
              <span className="text-xs font-mono text-[var(--text-muted)] truncate max-w-[180px]">
                vs {baseLabel}
              </span>
            )}

            {oldRelPath && (
              <span
                title={`Renamed from ${oldRelPath}`}
                className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] truncate max-w-[180px]"
              >
                ← {oldRelPath}
              </span>
            )}

            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                title="Refresh diff"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            )}
          </>
        )}
      </div>

      {rightSlot && <div className="flex items-center gap-1.5 shrink-0">{rightSlot}</div>}
    </div>
  );
}
