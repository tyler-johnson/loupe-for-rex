import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Options as SanitizeSchema } from "rehype-sanitize";
import rehypeHighlight from "rehype-highlight";
import {
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  FileCode2,
  MessageSquarePlus,
} from "lucide-react";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { GitDiffMode, SelectionAnchor, TargetRexBlock } from "../../types";
import { buildRichMarkdownDiff } from "../../lib/markdownDiff";
import { mapMarkdownSelectionToLines } from "../../lib/reviewFormat";
import { writeClipboardText } from "../../lib/clipboard";
import { isMacOS } from "../../lib/platform";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";
import { DiffBaseBar } from "./DiffBaseBar";

interface MarkdownDiffViewerProps {
  host: string;
  filePath: string;
  rootPath: string;
  fileName: string;
  localUrl: string;
  original: string;
  modified: string;
  mode: GitDiffMode;
  baseLabel: string;
  activeBaseRef: string;
  availableRefs?: string[];
  compareName?: string;
  oldRelPath?: string;
  loading?: boolean;
  settings: AppSettings;
  osName: string;
  hasTargetRexBlock: boolean;
  targetRexBlock: TargetRexBlock | null;
  availableBlocks: TargetRexBlock[];
  onChangeMode?: (mode: "working" | "staged" | "branch") => void;
  onChangeBaseRef?: (baseRef: string) => void;
  onRefresh?: () => void;
  onSwitchToSourceDiff?: () => void;
  onCopyRelativePath?: () => void;
  onCopyAbsolutePath?: () => void;
  onSendToRex?: (targetBlock: TargetRexBlock) => void;
  onSendSelectionToRex?: (anchor: SelectionAnchor, targetBlock: TargetRexBlock) => void;
  onAddReviewComment?: (anchor: SelectionAnchor) => void;
  onOpenRelativeLink?: (href: string) => void;
  onOpenExternalLink?: (href: string) => void;
}

const RICH_DIFF_SANITIZE_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  strip: Array.from(
    new Set([
      ...(defaultSchema.strip ?? []),
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "noscript",
      "template",
      "textarea",
      "title",
    ])
  ),
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames ?? []),
      "details",
      "summary",
      "kbd",
      "mark",
      "ins",
      "del",
      "div",
      "span",
      "p",
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "img",
      "a",
      "br",
      "hr",
      "sub",
      "sup",
    ])
  ),
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, /^lang-./, "no-highlight", "nohighlight"]],
    ins: [["className", /^loupe-diff-/]],
    del: [["className", /^loupe-diff-/]],
    div: [...(defaultSchema.attributes?.div ?? []), "align", ["className", /^loupe-md-diff-/]],
    span: [["className", /^loupe-diff-/]],
    "*": Array.from(
      new Set([
        ...(defaultSchema.attributes?.["*"] ?? []),
        "align",
        "title",
        "alt",
        "id",
        "width",
        "height",
        "colSpan",
        "rowSpan",
      ])
    ),
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },
};

const REMARK_PLUGINS: React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"] = [remarkGfm];
const REHYPE_PLUGINS: React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"] = [
  rehypeRaw,
  [rehypeSanitize, RICH_DIFF_SANITIZE_SCHEMA],
  rehypeHighlight,
];

function resolveImgSrc(baseFileUrl: string, rawSrc?: string): string | undefined {
  if (!rawSrc) return rawSrc;
  if (/^(https?:|data:|blob:|\/__local__\/|\/__remote__\/|\/__git__\/)/i.test(rawSrc)) {
    return rawSrc;
  }
  if (!baseFileUrl) return rawSrc;
  try {
    const base = new URL(baseFileUrl, window.location.origin);
    const resolved = new URL(rawSrc, base);
    return resolved.pathname + resolved.search + resolved.hash;
  } catch {
    return rawSrc;
  }
}

export function MarkdownDiffViewer({
  host,
  filePath,
  rootPath,
  fileName,
  localUrl,
  original,
  modified,
  mode,
  baseLabel,
  activeBaseRef,
  availableRefs = [],
  compareName,
  oldRelPath,
  loading = false,
  settings,
  osName,
  hasTargetRexBlock,
  targetRexBlock,
  availableBlocks,
  onChangeMode,
  onChangeBaseRef,
  onRefresh,
  onSwitchToSourceDiff,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onSendSelectionToRex,
  onAddReviewComment,
  onOpenRelativeLink,
  onOpenExternalLink,
}: MarkdownDiffViewerProps) {
  const articleRef = useRef<HTMLElement | null>(null);
  const [changeCount, setChangeCount] = useState(0);
  const [changeIdx, setChangeIdx] = useState(0);
  const [pill, setPill] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    selectedText: string;
    anchor: SelectionAnchor;
  } | null>(null);

  const diffResult = useMemo(
    () => buildRichMarkdownDiff(original, modified),
    [original, modified]
  );

  useEffect(() => {
    const el = articleRef.current;
    if (!el) return;
    const nodes = el.querySelectorAll(
      "ins.loupe-diff-ins, del.loupe-diff-del, .loupe-md-diff-added, .loupe-md-diff-removed, .loupe-md-diff-code"
    );
    setChangeCount(nodes.length);
    setChangeIdx(0);
  }, [diffResult.markdown]);

  const jumpChange = (delta: -1 | 1) => {
    const el = articleRef.current;
    if (!el) return;
    const nodes = Array.from(
      el.querySelectorAll<HTMLElement>(
        "ins.loupe-diff-ins, del.loupe-diff-del, .loupe-md-diff-added, .loupe-md-diff-removed, .loupe-md-diff-code"
      )
    );
    if (nodes.length === 0) return;
    const nextIdx = (changeIdx + delta + nodes.length) % nodes.length;
    setChangeIdx(nextIdx);
    nodes[nextIdx].scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const makeAnchor = (selectedText: string): SelectionAnchor => {
    const loc = mapMarkdownSelectionToLines(modified, selectedText);
    return {
      host,
      path: filePath,
      rootPath,
      fileName,
      selectedText,
      startLine: loc.startLine,
      endLine: loc.endLine,
      heading: loc.heading,
    };
  };

  const handleMouseUp = () => {
    window.requestAnimationFrame(() => {
      const sel = window.getSelection();
      const text = sel?.toString() ?? "";
      if (!sel || sel.isCollapsed || !text.trim() || !articleRef.current) {
        setPill(null);
        return;
      }
      if (!articleRef.current.contains(sel.anchorNode)) {
        setPill(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setPill(null);
        return;
      }
      setPill({
        x: rect.left + rect.width / 2,
        y: rect.top,
        anchor: makeAnchor(text),
      });
    });
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setPill(null);
    const selectedText = window.getSelection()?.toString() ?? "";
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      selectedText,
      anchor: makeAnchor(selectedText),
    });
  };

  const components = useMemo(
    () => ({
      a: ({
        node: _node,
        href,
        children,
        ...props
      }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => (
        <a
          {...props}
          href={href}
          onClick={(e) => {
            if (!href) return;
            e.preventDefault();
            if (/^(https?:|mailto:)/i.test(href)) {
              onOpenExternalLink?.(href);
            } else if (!href.startsWith("#")) {
              onOpenRelativeLink?.(href);
            }
          }}
        >
          {children}
        </a>
      ),
      img: ({
        node: _node,
        src,
        alt,
        ...props
      }: React.ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }) => (
        <img {...props} src={resolveImgSrc(localUrl, src)} alt={alt ?? ""} />
      ),
    }),
    [localUrl, onOpenExternalLink, onOpenRelativeLink]
  );

  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];
    const hasSelection = ctxMenu.selectedText.trim().length > 0;
    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !hasSelection,
        onSelect: () => {
          void writeClipboardText(ctxMenu.selectedText);
        },
      },
    ];

    if (onAddReviewComment && hasSelection) {
      items.push({
        type: "item",
        label: "Add Review Comment on Selection",
        icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
        onSelect: () => onAddReviewComment(ctxMenu.anchor),
      });
    }

    if (onSendSelectionToRex || onSendToRex) {
      items.push({ type: "separator" });
      if (hasSelection && onSendSelectionToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: "Send Selection to Rex",
            onSelectBlock: (block) => onSendSelectionToRex(ctxMenu.anchor, block),
          })
        );
      } else if (onSendToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            onSelectBlock: onSendToRex,
          })
        );
      }
    }

    if (onCopyRelativePath || onCopyAbsolutePath) {
      items.push({ type: "separator" });
      if (onCopyRelativePath) {
        items.push({
          type: "item",
          label: "Copy Relative Path",
          icon: <FileCode2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onCopyRelativePath,
        });
      }
      if (onCopyAbsolutePath) {
        items.push({
          type: "item",
          label: "Copy Absolute Path",
          icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onCopyAbsolutePath,
        });
      }
    }

    return items;
  }, [
    ctxMenu,
    mac,
    availableBlocks,
    targetRexBlock,
    hasTargetRexBlock,
    onAddReviewComment,
    onSendSelectionToRex,
    onSendToRex,
    onCopyRelativePath,
    onCopyAbsolutePath,
  ]);

  const hasChanges =
    diffResult.addedBlocks > 0 || diffResult.removedBlocks > 0 || diffResult.modifiedBlocks > 0;

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)] overflow-hidden">
      <DiffBaseBar
        mode={mode}
        baseLabel={baseLabel}
        activeBaseRef={activeBaseRef}
        availableRefs={availableRefs}
        compareName={compareName}
        oldRelPath={oldRelPath}
        loading={loading}
        onChangeMode={onChangeMode}
        onChangeBaseRef={onChangeBaseRef}
        onRefresh={onRefresh}
        rightSlot={
          <>
            <div className="flex items-center gap-0.5 text-xs">
              <button
                type="button"
                disabled={changeCount === 0}
                onClick={() => jumpChange(-1)}
                title="Previous change"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <span className="px-1 font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
                {changeCount === 0 ? "Unchanged" : `${changeIdx + 1} / ${changeCount}`}
              </span>
              <button
                type="button"
                disabled={changeCount === 0}
                onClick={() => jumpChange(1)}
                title="Next change"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>

            {onSwitchToSourceDiff && (
              <>
                <div className="h-4 w-px bg-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={onSwitchToSourceDiff}
                  className="flex items-center gap-1 px-2 py-1 rounded text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Source Diff</span>
                </button>
              </>
            )}
          </>
        }
      />

      <div
        onMouseDown={() => setPill(null)}
        onMouseUp={handleMouseUp}
        onContextMenu={handleContextMenu}
        className="flex-1 overflow-y-auto px-8 py-6 bg-[var(--bg-base)]"
      >
        {!hasChanges && (
          <div className="max-w-[880px] mx-auto mb-4 px-3 py-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
            No differences compared to {compareName || baseLabel}.
          </div>
        )}
        <article
          ref={articleRef}
          className="loupe-markdown"
          style={{ fontSize: `${settings.markdownFontSize}px` }}
        >
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            components={components}
          >
            {diffResult.markdown}
          </ReactMarkdown>
        </article>
      </div>

      {pill && onSendSelectionToRex && onAddReviewComment && (
        <SelectionPill
          x={pill.x}
          y={pill.y}
          anchor={pill.anchor}
          availableBlocks={availableBlocks}
          targetRexBlock={targetRexBlock}
          hasTargetRexBlock={hasTargetRexBlock}
          onSendSelection={onSendSelectionToRex}
          onAddComment={onAddReviewComment}
          onDismiss={() => setPill(null)}
        />
      )}

      {ctxMenu && (
        <MenuPopup
          x={ctxMenu.x}
          y={ctxMenu.y}
          width={260}
          entries={menuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
