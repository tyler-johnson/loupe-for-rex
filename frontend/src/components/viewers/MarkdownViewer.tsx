import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Options as SanitizeSchema } from "rehype-sanitize";
import rehypeHighlight from "rehype-highlight";
import {
  AlertTriangle,
  Check,
  Code2,
  Columns2,
  Copy,
  Eye,
  FileCode2,
  Flame,
  Info,
  Lightbulb,
  Link2,
  MessageSquarePlus,
  ShieldAlert,
  TextSelect,
} from "lucide-react";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { SelectionAnchor, ViewMode } from "../../types";
import { isMacOS } from "../../lib/platform";
import { writeClipboardText } from "../../lib/clipboard";
import { mapMarkdownSelectionToLines } from "../../lib/reviewFormat";
import {
  markPreviewActive,
  registerPreviewContainer,
  selectAllInContainer,
  unregisterPreviewContainer,
} from "../../lib/editActions";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";
import { CodeEditor, type EditorFileContextProps } from "./CodeEditor";

interface MarkdownViewerProps extends EditorFileContextProps {
  content: string;
  fileName: string;
  localUrl: string;
  viewMode: ViewMode;
  settings: AppSettings;
  isLightTheme: boolean;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  initialScrollTop?: number;
  scrollRestoreNonce?: number;
  onScrollChange?: (scrollTop: number) => void;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onChangeViewMode?: (mode: ViewMode) => void;
  onOpenRelativeLink: (href: string) => void;
  onOpenExternalLink: (href: string) => void;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

interface MarkdownContextMenuState {
  x: number;
  y: number;
  selectedText: string;
  linkHref: string;
}

const CALLOUT_STYLES: Record<
  string,
  { label: string; border: string; bg: string; text: string; icon: React.ReactNode }
> = {
  NOTE: {
    label: "Note",
    border: "border-l-[#5b8af5]",
    bg: "bg-[#5b8af5]/8",
    text: "text-[#8ab4ff]",
    icon: <Info className="w-3.5 h-3.5" />,
  },
  TIP: {
    label: "Tip",
    border: "border-l-[#34d399]",
    bg: "bg-[#34d399]/8",
    text: "text-[#6ee7b7]",
    icon: <Lightbulb className="w-3.5 h-3.5" />,
  },
  IMPORTANT: {
    label: "Important",
    border: "border-l-[#a78bfa]",
    bg: "bg-[#a78bfa]/8",
    text: "text-[#c4b5fd]",
    icon: <ShieldAlert className="w-3.5 h-3.5" />,
  },
  WARNING: {
    label: "Warning",
    border: "border-l-[#fbbf24]",
    bg: "bg-[#fbbf24]/8",
    text: "text-[#fcd34d]",
    icon: <AlertTriangle className="w-3.5 h-3.5" />,
  },
  CAUTION: {
    label: "Caution",
    border: "border-l-[#f87171]",
    bg: "bg-[#f87171]/8",
    text: "text-[#fca5a5]",
    icon: <Flame className="w-3.5 h-3.5" />,
  },
};

const GITHUB_SANITIZE_SCHEMA: SanitizeSchema = {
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
      "picture",
      "source",
      "mark",
      "abbr",
      "figure",
      "figcaption",
      "sub",
      "sup",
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
      "small",
      "u",
      "caption",
      "colgroup",
      "col",
    ])
  ),
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, /^lang-./, "no-highlight", "nohighlight"]],
    img: [
      ...(defaultSchema.attributes?.img ?? []),
      "srcSet",
      "sizes",
      "loading",
      "decoding",
      "align",
      "width",
      "height",
    ],
    source: ["srcSet", "media", "type", "sizes"],
    details: ["open"],
    td: ["align", "vAlign", "width", "height", "colSpan", "rowSpan"],
    th: ["align", "vAlign", "width", "height", "colSpan", "rowSpan", "scope"],
    table: [...(defaultSchema.attributes?.table ?? []), "align", "width", "height"],
    tr: ["align", "vAlign"],
    p: ["align"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    h1: ["align"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "align"],
    h3: ["align"],
    h4: ["align"],
    h5: ["align"],
    h6: ["align"],
    "*": Array.from(
      new Set([
        ...(defaultSchema.attributes?.["*"] ?? []),
        "align",
        "title",
        "alt",
        "id",
        "dir",
        "width",
        "height",
        "open",
        "colSpan",
        "rowSpan",
      ])
    ),
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "irc", "ircs", "mailto", "xmpp"],
    src: ["http", "https"],
    cite: ["http", "https"],
    longDesc: ["http", "https"],
  },
};

const REMARK_PLUGINS: React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"] = [remarkGfm];
const REHYPE_PLUGINS: React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"] = [
  rehypeRaw,
  [rehypeSanitize, GITHUB_SANITIZE_SCHEMA],
  rehypeHighlight,
];

const UNSAFE_URI_PROTOCOL_RE = /^\s*(?:javascript|vbscript|data):/i;

function isSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || UNSAFE_URI_PROTOCOL_RE.test(trimmed)) return false;
  const colon = trimmed.indexOf(":");
  const slash = trimmed.indexOf("/");
  const question = trimmed.indexOf("?");
  const hash = trimmed.indexOf("#");
  if (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (question !== -1 && colon > question) ||
    (hash !== -1 && colon > hash)
  ) {
    return true;
  }
  return /^https?:/i.test(trimmed);
}

function resolveRelativeAssetUrl(baseFileUrl: string, rawSrc?: string): string | undefined {
  if (!rawSrc) return rawSrc;
  if (/^(https?:|data:|blob:|\/__local__\/|\/__remote__\/)/i.test(rawSrc)) {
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

function resolveRelativeSrcSet(baseFileUrl: string, rawSrcSet?: string): string | undefined {
  if (!rawSrcSet) return rawSrcSet;
  const entries = rawSrcSet
    .split(/,\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const spaceIdx = entry.search(/\s/);
      const rawUrl = spaceIdx === -1 ? entry : entry.slice(0, spaceIdx);
      const descriptor = spaceIdx === -1 ? "" : entry.slice(spaceIdx).trim();
      if (!isSafeMediaUrl(rawUrl)) {
        return "";
      }
      const resolved = resolveRelativeAssetUrl(baseFileUrl, rawUrl) ?? rawUrl;
      return descriptor ? `${resolved} ${descriptor}` : resolved;
    })
    .filter(Boolean);
  return entries.length > 0 ? entries.join(", ") : undefined;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function CodeBlock({
  node: _node,
  children,
  ...rest
}: React.HTMLAttributes<HTMLPreElement> & { node?: unknown }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const raw = extractText(children).replace(/\n$/, "");
    void writeClipboardText(raw).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }
    });
  };

  return (
    <div className="relative group my-4">
      <button
        type="button"
        onClick={handleCopy}
        title="Copy code"
        className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1 px-2 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
      >
        {copied ? <Check className="w-3 h-3 text-[#34d399]" /> : <Copy className="w-3 h-3" />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <pre {...rest}>{children}</pre>
    </div>
  );
}

function CalloutBlockquote({ children }: { children?: React.ReactNode }) {
  const childArray = React.Children.toArray(children).filter(
    (c) => !(typeof c === "string" && c.trim() === "")
  );

  if (childArray.length > 0 && React.isValidElement<{ children?: React.ReactNode }>(childArray[0])) {
    const firstText = extractText(childArray[0]).trim();
    const match = firstText.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*([\s\S]*)/i);
    if (match) {
      const key = match[1].toUpperCase();
      const style = CALLOUT_STYLES[key];
      const remainderFirstLine = match[2];
      const restChildren = childArray.slice(1);
      return (
        <div
          className={`my-4 rounded-md border border-[var(--border-subtle)] border-l-[3px] ${style.border} ${style.bg} px-4 py-3`}
        >
          <div
            className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide mb-1.5 ${style.text}`}
          >
            {style.icon}
            <span>{style.label}</span>
          </div>
          <div className="text-[13.5px] text-[var(--text-primary)] space-y-1.5">
            {remainderFirstLine && <p className="!my-0">{remainderFirstLine}</p>}
            {restChildren}
          </div>
        </div>
      );
    }
  }

  return <blockquote>{children}</blockquote>;
}

export function MarkdownViewer({
  content,
  fileName,
  host = "",
  filePath = "",
  rootPath = "",
  localUrl,
  viewMode,
  settings,
  isLightTheme,
  jumpToLine,
  jumpToLineNonce,
  initialScrollTop = 0,
  scrollRestoreNonce = 0,
  onScrollChange,
  osName = "",
  hasTargetRexBlock = false,
  targetRexBlock = null,
  availableBlocks = [],
  reviewComments = [],
  onToggleWordWrap,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onSendSelectionToRex,
  onAddReviewComment,
  onChange,
  onSave,
  onChangeViewMode,
  onOpenRelativeLink,
  onOpenExternalLink,
  onNotify,
}: MarkdownViewerProps) {
  const previewArticleRef = useRef<HTMLElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const initialScrollTopRef = useRef(initialScrollTop);
  initialScrollTopRef.current = initialScrollTop;
  const [ctxMenu, setCtxMenu] = useState<MarkdownContextMenuState | null>(null);
  const [pill, setPill] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);

  useLayoutEffect(() => {
    const el = previewScrollRef.current;
    if (!el || viewMode === "source") return;
    const target = initialScrollTopRef.current;
    if (target > 0) {
      el.scrollTop = target;
      window.requestAnimationFrame(() => {
        if (previewScrollRef.current) {
          previewScrollRef.current.scrollTop = target;
        }
      });
    }
  }, [localUrl, scrollRestoreNonce, viewMode]);

  useEffect(() => {
    const article = previewArticleRef.current;
    if ((viewMode === "preview" || viewMode === "split") && article) {
      registerPreviewContainer(article);
      return () => {
        unregisterPreviewContainer(article);
      };
    }
    return undefined;
  }, [viewMode]);

  const components = useMemo(
    () => ({
      pre: CodeBlock,
      blockquote: CalloutBlockquote,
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
            if (href.startsWith("#")) {
              e.preventDefault();
              const targetId = safeDecodeURIComponent(href.slice(1)).trim();
              if (!targetId) return;
              const article = previewArticleRef.current;
              if (!article) return;
              const directMatch =
                document.getElementById(targetId) ??
                document.getElementById(`user-content-${targetId}`);
              if (directMatch && article.contains(directMatch)) {
                directMatch.scrollIntoView({ behavior: "smooth", block: "start" });
                return;
              }
              const targetSlug = targetId.toLowerCase();
              const headings = article.querySelectorAll("h1, h2, h3, h4, h5, h6");
              for (const heading of headings) {
                const slug = (heading.textContent ?? "")
                  .toLowerCase()
                  .trim()
                  .replace(/[^\w\s-]/g, "")
                  .replace(/\s/g, "-");
                if (slug === targetSlug) {
                  heading.scrollIntoView({ behavior: "smooth", block: "start" });
                  return;
                }
              }
              return;
            }
            e.preventDefault();
            if (/^(https?:|mailto:)/i.test(href)) {
              onOpenExternalLink(href);
            } else {
              onOpenRelativeLink(href);
            }
          }}
        >
          {children}
        </a>
      ),
      img: ({
        node: _node,
        src,
        srcSet,
        alt,
        ...props
      }: React.ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }) => (
        <img
          {...props}
          src={resolveRelativeAssetUrl(localUrl, src)}
          srcSet={resolveRelativeSrcSet(localUrl, srcSet)}
          alt={alt ?? ""}
        />
      ),
      source: ({
        node: _node,
        src,
        srcSet,
        ...props
      }: React.SourceHTMLAttributes<HTMLSourceElement> & { node?: unknown }) => (
        <source
          {...props}
          src={resolveRelativeAssetUrl(localUrl, src)}
          srcSet={resolveRelativeSrcSet(localUrl, srcSet)}
        />
      ),
    }),
    [localUrl, onOpenExternalLink, onOpenRelativeLink]
  );

  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];

    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.selectedText,
        onSelect: () => {
          void writeClipboardText(ctxMenu.selectedText);
        },
      },
    ];

    if (ctxMenu.linkHref) {
      items.push({
        type: "item",
        label: "Copy Link Address",
        icon: <Link2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          void writeClipboardText(ctxMenu.linkHref).then((ok) => {
            if (ok) onNotify?.("Copied link address", "info");
          });
        },
      });
    }

    items.push({
      type: "item",
      label: "Select All",
      shortcut: mac ? "⌘A" : "Ctrl+A",
      icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
      onSelect: () => {
        if (previewArticleRef.current) {
          selectAllInContainer(previewArticleRef.current);
        }
      },
    });

    if (onChangeViewMode) {
      items.push(
        { type: "separator" },
        viewMode === "split"
          ? {
              type: "item",
              label: "Preview Only",
              icon: <Eye className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
              onSelect: () => onChangeViewMode("preview"),
            }
          : {
              type: "item",
              label: "Split View",
              icon: <Columns2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
              onSelect: () => onChangeViewMode("split"),
            },
        {
          type: "item",
          label: "Source View",
          icon: <Code2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => onChangeViewMode("source"),
        }
      );
    }

    if (onCopyRelativePath || onCopyAbsolutePath || onSendToRex || onSendSelectionToRex || onAddReviewComment) {
      items.push({ type: "separator" });
      const hasSel = ctxMenu.selectedText.trim().length > 0;
      const selectionAnchor: SelectionAnchor | null =
        hasSel && filePath
          ? (() => {
              const loc = mapMarkdownSelectionToLines(content, ctxMenu.selectedText);
              return {
                host,
                path: filePath,
                rootPath,
                fileName,
                selectedText: ctxMenu.selectedText,
                startLine: loc.startLine,
                endLine: loc.endLine,
                heading: loc.heading,
              };
            })()
          : null;

      if (onAddReviewComment && selectionAnchor) {
        items.push({
          type: "item",
          label: "Add Review Comment on Selection",
          icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
          onSelect: () => onAddReviewComment(selectionAnchor),
        });
      }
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
      if (selectionAnchor && onSendSelectionToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: "Send Selection to Rex",
            onSelectBlock: (block) => onSendSelectionToRex(selectionAnchor, block),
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

    return items;
  }, [
    ctxMenu,
    mac,
    viewMode,
    content,
    host,
    filePath,
    rootPath,
    fileName,
    hasTargetRexBlock,
    targetRexBlock,
    availableBlocks,
    onChangeViewMode,
    onCopyRelativePath,
    onCopyAbsolutePath,
    onSendToRex,
    onSendSelectionToRex,
    onAddReviewComment,
    onNotify,
  ]);

  const handlePreviewMouseUp = () => {
    window.requestAnimationFrame(() => {
      if (!filePath || !onSendSelectionToRex) return;
      const sel = window.getSelection();
      const text = sel?.toString() ?? "";
      if (!sel || sel.isCollapsed || !text.trim() || !previewArticleRef.current) {
        setPill(null);
        return;
      }
      if (!previewArticleRef.current.contains(sel.anchorNode)) {
        setPill(null);
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setPill(null);
        return;
      }
      const loc = mapMarkdownSelectionToLines(content, text);
      setPill({
        x: rect.left + rect.width / 2,
        y: rect.top,
        anchor: {
          host,
          path: filePath,
          rootPath,
          fileName,
          selectedText: text,
          startLine: loc.startLine,
          endLine: loc.endLine,
          heading: loc.heading,
        },
      });
    });
  };

  const handlePreviewContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    markPreviewActive();
    setPill(null);

    const target = e.target instanceof Element ? e.target : null;
    const linkEl = target?.closest("a[href]") as HTMLAnchorElement | null;
    const selectedText = window.getSelection()?.toString() ?? "";

    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      selectedText,
      linkHref: linkEl?.getAttribute("href") || "",
    });
  };

  const previewPane = (
    <div
      ref={previewScrollRef}
      onMouseDown={() => {
        markPreviewActive();
        setPill(null);
      }}
      onMouseUp={handlePreviewMouseUp}
      onScroll={(e) => {
        setPill(null);
        onScrollChange?.(Math.max(0, Math.round(e.currentTarget.scrollTop)));
      }}
      onContextMenu={handlePreviewContextMenu}
      className="h-full overflow-y-auto px-8 py-6 bg-[var(--bg-base)]"
    >
      <article
        ref={previewArticleRef}
        className="loupe-markdown"
        style={{ fontSize: `${settings.markdownFontSize}px` }}
      >
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </article>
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
          width={256}
          entries={menuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );

  if (viewMode === "source") {
    return (
      <CodeEditor
        value={content}
        fileName={fileName}
        host={host}
        filePath={filePath}
        rootPath={rootPath}
        settings={settings}
        isLightTheme={isLightTheme}
        jumpToLine={jumpToLine}
        jumpToLineNonce={jumpToLineNonce}
        osName={osName}
        hasTargetRexBlock={hasTargetRexBlock}
        targetRexBlock={targetRexBlock}
        availableBlocks={availableBlocks}
        reviewComments={reviewComments}
        onToggleWordWrap={onToggleWordWrap}
        onCopyRelativePath={onCopyRelativePath}
        onCopyAbsolutePath={onCopyAbsolutePath}
        onSendToRex={onSendToRex}
        onSendSelectionToRex={onSendSelectionToRex}
        onAddReviewComment={onAddReviewComment}
        onChange={onChange}
        onSave={onSave}
      />
    );
  }

  if (viewMode === "split") {
    return (
      <div className="flex h-full w-full overflow-hidden">
        <div className="w-1/2 h-full border-r border-[var(--border-subtle)] overflow-hidden">
          <CodeEditor
            value={content}
            fileName={fileName}
            host={host}
            filePath={filePath}
            rootPath={rootPath}
            settings={settings}
            isLightTheme={isLightTheme}
            jumpToLine={jumpToLine}
            jumpToLineNonce={jumpToLineNonce}
            osName={osName}
            hasTargetRexBlock={hasTargetRexBlock}
            targetRexBlock={targetRexBlock}
            availableBlocks={availableBlocks}
            reviewComments={reviewComments}
            onToggleWordWrap={onToggleWordWrap}
            onCopyRelativePath={onCopyRelativePath}
            onCopyAbsolutePath={onCopyAbsolutePath}
            onSendToRex={onSendToRex}
            onSendSelectionToRex={onSendSelectionToRex}
            onAddReviewComment={onAddReviewComment}
            onChange={onChange}
            onSave={onSave}
          />
        </div>
        <div className="w-1/2 h-full overflow-hidden">{previewPane}</div>
      </div>
    );
  }

  return previewPane;
}
