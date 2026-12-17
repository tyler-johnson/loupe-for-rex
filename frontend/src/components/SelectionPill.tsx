import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, MessageSquarePlus, Send } from "lucide-react";
import type { SelectionAnchor, TargetRexBlock } from "../types";
import { AgentIcon } from "./AgentIcon";
import { buildSendToRexPaneOptions } from "./SendToRexMenu";

interface SelectionPillProps {
  x: number;
  y: number;
  anchor: SelectionAnchor;
  availableBlocks: TargetRexBlock[];
  targetRexBlock?: TargetRexBlock | null;
  hasTargetRexBlock?: boolean;
  onSendSelection: (anchor: SelectionAnchor, targetBlock: TargetRexBlock) => void;
  onAddComment: (anchor: SelectionAnchor) => void;
  onDismiss: () => void;
}

export function SelectionPill({
  x,
  y,
  anchor,
  availableBlocks,
  targetRexBlock = null,
  hasTargetRexBlock,
  onSendSelection,
  onAddComment,
  onDismiss,
}: SelectionPillProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const pillRef = useRef<HTMLDivElement | null>(null);

  const options = buildSendToRexPaneOptions(availableBlocks, targetRexBlock);
  const canSend = (hasTargetRexBlock ?? options.length > 0) && options.length > 0;
  const primaryBlock = targetRexBlock ?? options[0]?.block ?? null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDismiss();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (pillRef.current && !pillRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [onDismiss]);

  const pillWidth = 230;
  const clampedLeft = Math.max(10, Math.min(window.innerWidth - pillWidth - 10, x - pillWidth / 2));
  const showBelow = y < 56;
  const clampedTop = showBelow
    ? Math.min(window.innerHeight - 48, y + 14)
    : Math.max(10, y - 40);

  return (
    <div
      ref={pillRef}
      style={{ left: `${Math.round(clampedLeft)}px`, top: `${Math.round(clampedTop)}px` }}
      onMouseDown={(e) => {
        // Keep the user's text selection intact while clicking the pill
        e.preventDefault();
        e.stopPropagation();
      }}
      className="fixed z-40 flex items-center gap-0.5 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-xl p-1 select-none"
    >
      <div className="relative flex items-center">
        <button
          type="button"
          disabled={!canSend || !primaryBlock}
          title={
            primaryBlock
              ? `Send selection to ${primaryBlock.title || primaryBlock.blockLabel}`
              : "No Rex terminal pane available"
          }
          onClick={() => {
            if (!primaryBlock) return;
            onSendSelection(anchor, primaryBlock);
            onDismiss();
          }}
          className={`flex items-center gap-1.5 px-2 py-1 rounded-l text-xs font-medium transition-colors ${
            canSend
              ? "bg-[var(--accent-soft)] text-[var(--accent-text)] hover:brightness-110 cursor-pointer"
              : "text-[var(--text-muted)] opacity-50 cursor-not-allowed"
          } ${options.length <= 1 ? "rounded-r" : ""}`}
        >
          <Send className="w-3 h-3 shrink-0" />
          <span className="whitespace-nowrap">Send to Rex</span>
        </button>

        {canSend && options.length > 1 && (
          <button
            type="button"
            title="Choose Rex pane"
            onClick={() => setPickerOpen((v) => !v)}
            className="flex items-center justify-center px-1.5 py-1 rounded-r bg-[var(--accent-soft)] border-l border-[var(--accent-border)]/50 text-[var(--accent-text)] hover:brightness-110 cursor-pointer"
          >
            <ChevronDown className="w-3 h-3" />
          </button>
        )}

        {pickerOpen && options.length > 1 && (
          <div className="absolute left-0 top-full mt-1.5 z-50 w-[240px] max-h-[240px] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 space-y-0.5">
            {options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                title={opt.tooltip}
                onClick={() => {
                  onSendSelection(anchor, opt.block);
                  setPickerOpen(false);
                  onDismiss();
                }}
                className={`w-full flex items-center gap-2 px-2 py-1.5 text-left rounded transition-colors cursor-pointer ${
                  opt.isSelected
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <AgentIcon app={opt.block.app} className="w-3.5 h-3.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] truncate leading-tight flex items-center gap-1">
                    <span className="truncate">{opt.paneTitle}</span>
                    {opt.host && (
                      <span className="text-[10px] font-mono px-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0">
                        {opt.host}
                      </span>
                    )}
                  </div>
                  {opt.sessionLabel && opt.sessionLabel !== opt.paneTitle && (
                    <div className="text-[10.5px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                      {opt.sessionLabel}
                    </div>
                  )}
                </div>
                {opt.isSelected && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="w-px h-4 bg-[var(--border-subtle)] mx-0.5" />

      <button
        type="button"
        title="Add inline review comment to queue"
        onClick={() => {
          onAddComment(anchor);
          onDismiss();
        }}
        className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] transition-colors cursor-pointer"
      >
        <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
        <span className="whitespace-nowrap">Comment</span>
      </button>
    </div>
  );
}
