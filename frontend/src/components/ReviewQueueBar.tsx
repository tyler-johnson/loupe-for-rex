import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  MessageSquare,
  Pencil,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { ReviewComment, SelectionAnchor, TargetRexBlock } from "../types";
import { formatLineAnchorSuffix } from "../lib/reviewFormat";
import { modKeyLabel, relativeDisplayPath } from "../lib/platform";
import { AgentIcon } from "./AgentIcon";
import { buildSendToRexPaneOptions } from "./SendToRexMenu";

interface ReviewCommentComposerProps {
  draft: SelectionAnchor | null;
  osName: string;
  onCancel: () => void;
  onSubmit: (anchor: SelectionAnchor, body: string) => void;
}

export function ReviewCommentComposer({
  draft,
  osName,
  onCancel,
  onSubmit,
}: ReviewCommentComposerProps) {
  const [body, setBody] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (draft) {
      setBody("");
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [draft]);

  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, onCancel]);

  if (!draft) return null;

  const rel = relativeDisplayPath(draft.path, draft.rootPath);
  const anchorSuffix = formatLineAnchorSuffix(
    draft.startLine,
    draft.endLine,
    draft.page,
    draft.heading,
    draft.diffSide,
    draft.diffBaseLabel
  );
  const snippetLines = (draft.selectedText || "").replace(/\r\n/g, "\n").trim().split("\n");
  const previewSnippet =
    snippetLines.length > 6
      ? [...snippetLines.slice(0, 6), `... (+${snippetLines.length - 6} more lines)`].join("\n")
      : snippetLines.join("\n");
  const mod = modKeyLabel(osName);

  const handleSubmit = () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    onSubmit(draft, trimmed);
    setBody("");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-lg rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquare className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="text-[13px] font-medium text-[var(--text-heading)] truncate">
              Add Review Comment
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-mono text-[var(--accent-text)] bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-md px-2.5 py-1.5 truncate">
            <span className="truncate">
              @{rel}
              {anchorSuffix}
            </span>
          </div>

          {previewSnippet && (
            <pre className="max-h-[120px] overflow-auto rounded-md bg-[var(--code-bg)] border border-[var(--border-subtle)] px-3 py-2 text-[12px] font-mono text-[var(--text-secondary)] whitespace-pre-wrap break-words m-0">
              {previewSnippet}
            </pre>
          )}

          <textarea
            ref={textareaRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            rows={4}
            placeholder="Write your feedback for the coding agent..."
            className="w-full rounded-md bg-[var(--bg-base)] border border-[var(--border-strong)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] resize-y"
          />

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11.5px] text-[var(--text-muted)]">
              {mod}+Enter to queue · batched until you click Send Review
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-1.5 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!body.trim()}
                onClick={handleSubmit}
                className="px-3.5 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:brightness-110 disabled:opacity-40 cursor-pointer transition-all"
              >
                Queue Comment
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ReviewQueueBarProps {
  comments: ReviewComment[];
  availableBlocks: TargetRexBlock[];
  targetRexBlock: TargetRexBlock | null;
  onJumpToComment: (comment: ReviewComment) => void;
  onUpdateComment: (id: string, body: string) => void;
  onDeleteComment: (id: string) => void;
  onClearAll: () => void;
  onSendReview: (targetBlock: TargetRexBlock, clearAfter: boolean) => void;
}

export function ReviewQueueBar({
  comments,
  availableBlocks,
  targetRexBlock,
  onJumpToComment,
  onUpdateComment,
  onDeleteComment,
  onClearAll,
  onSendReview,
}: ReviewQueueBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [clearAfterSend, setClearAfterSend] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const options = useMemo(
    () => buildSendToRexPaneOptions(availableBlocks, targetRexBlock),
    [availableBlocks, targetRexBlock]
  );
  const canSend = options.length > 0;
  const primaryBlock = targetRexBlock ?? options[0]?.block ?? null;

  const uniqueFilesCount = useMemo(() => {
    const s = new Set(comments.map((c) => `${c.host}::${c.path}`));
    return s.size;
  }, [comments]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen]);

  if (comments.length === 0) return null;

  return (
    <div className="shrink-0 border-t border-[var(--border-card)] bg-[var(--bg-surface)]">
      {/* Compact bar header */}
      <div className="h-9 px-3 flex items-center justify-between gap-2 select-none">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 text-left text-xs text-[var(--text-primary)] hover:text-[var(--text-heading)] cursor-pointer"
        >
          <MessageSquare className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span className="font-medium truncate">
            {comments.length} review {comments.length === 1 ? "comment" : "comments"}
          </span>
          <span className="text-[var(--text-muted)] shrink-0">
            across {uniqueFilesCount} {uniqueFilesCount === 1 ? "file" : "files"}
          </span>
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          )}
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <label className="hidden sm:inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={clearAfterSend}
              onChange={(e) => setClearAfterSend(e.target.checked)}
              className="w-3 h-3 accent-[var(--accent)] cursor-pointer"
            />
            <span>Clear on send</span>
          </label>

          <button
            type="button"
            onClick={onClearAll}
            title="Clear all queued review comments"
            className="px-2 py-1 rounded text-xs text-[var(--text-muted)] hover:text-[#ef4444] hover:bg-[#ef4444]/10 transition-colors cursor-pointer"
          >
            Clear
          </button>

          <div ref={pickerRef} className="relative flex items-center">
            <button
              type="button"
              disabled={!canSend || !primaryBlock}
              title={
                primaryBlock
                  ? `Send ${comments.length} review comments to ${primaryBlock.title || primaryBlock.blockLabel}`
                  : "No Rex terminal pane available"
              }
              onClick={() => {
                if (!primaryBlock) return;
                onSendReview(primaryBlock, clearAfterSend);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium transition-all ${
                canSend
                  ? "bg-[var(--accent)] text-white hover:brightness-110 cursor-pointer"
                  : "bg-[var(--bg-elevated)] text-[var(--text-muted)] opacity-50 cursor-not-allowed"
              } ${options.length > 1 ? "rounded-l-md" : "rounded-md"}`}
            >
              <Send className="w-3 h-3 shrink-0" />
              <span>Send Review to Rex</span>
            </button>

            {canSend && options.length > 1 && (
              <button
                type="button"
                title="Choose target Rex pane"
                onClick={() => setPickerOpen((v) => !v)}
                className="flex items-center justify-center px-1.5 py-1 rounded-r-md bg-[var(--accent)] border-l border-white/25 text-white hover:brightness-110 cursor-pointer"
              >
                <ChevronUp className="w-3 h-3" />
              </button>
            )}

            {pickerOpen && options.length > 1 && (
              <div className="absolute right-0 bottom-full mb-1.5 z-50 w-[256px] max-h-[260px] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 space-y-0.5">
                {options.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    title={opt.tooltip}
                    onClick={() => {
                      setPickerOpen(false);
                      onSendReview(opt.block, clearAfterSend);
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left rounded transition-colors cursor-pointer ${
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
                    {opt.isSelected && (
                      <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Expandable drawer listing queued comments */}
      {expanded && (
        <div className="max-h-[240px] overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-base)] divide-y divide-[var(--border-subtle)]">
          {comments.map((c) => {
            const rel = relativeDisplayPath(c.path, c.rootPath);
            const suffix = formatLineAnchorSuffix(
              c.startLine,
              c.endLine,
              c.page,
              c.heading,
              c.diffSide,
              c.diffBaseLabel
            );
            const isEditing = editingId === c.id;
            const snippetPreview = (c.selectedText || "").replace(/\r\n/g, "\n").trim();

            return (
              <div key={c.id} className="px-3.5 py-2.5 space-y-1.5 hover:bg-[var(--bg-surface)]/50">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpToComment(c)}
                    title="Jump to file and line"
                    className="flex items-center gap-1.5 min-w-0 text-xs font-mono text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    <CornerDownRight className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      @{rel}
                      {suffix}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    {!isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(c.id);
                          setEditingBody(c.body);
                        }}
                        title="Edit comment"
                        className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteComment(c.id)}
                      title="Delete comment"
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[#ef4444] hover:bg-[#ef4444]/10 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {snippetPreview && (
                  <div className="text-[11.5px] font-mono text-[var(--text-muted)] bg-[var(--bg-panel)] border-l-2 border-[var(--border-strong)] px-2 py-1 rounded-r truncate">
                    {snippetPreview.split("\n")[0]}
                    {snippetPreview.includes("\n") ? " …" : ""}
                  </div>
                )}

                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      value={editingBody}
                      onChange={(e) => setEditingBody(e.target.value)}
                      rows={2}
                      className="w-full rounded bg-[var(--bg-panel)] border border-[var(--accent)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="px-2 py-0.5 rounded text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!editingBody.trim()}
                        onClick={() => {
                          if (!editingBody.trim()) return;
                          onUpdateComment(c.id, editingBody.trim());
                          setEditingId(null);
                        }}
                        className="px-2.5 py-0.5 rounded bg-[var(--accent)] text-white text-xs font-medium hover:brightness-110 disabled:opacity-40 cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[12.5px] text-[var(--text-primary)] whitespace-pre-wrap m-0">
                    {c.body}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
