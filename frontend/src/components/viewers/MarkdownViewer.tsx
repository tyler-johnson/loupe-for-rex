import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { AlertTriangle, Check, Copy, Flame, Info, Lightbulb, ShieldAlert } from "lucide-react";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { ViewMode } from "../../types";
import { CodeEditor } from "./CodeEditor";

interface MarkdownViewerProps {
  content: string;
  fileName: string;
  localUrl: string;
  viewMode: ViewMode;
  settings: AppSettings;
  isLightTheme: boolean;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onOpenRelativeLink: (href: string) => void;
  onOpenExternalLink: (href: string) => void;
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

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function CodeBlock({ children, ...rest }: React.HTMLAttributes<HTMLPreElement>) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const raw = extractText(children).replace(/\n$/, "");
    navigator.clipboard.writeText(raw).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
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
        <div className={`my-4 rounded-md border border-[var(--border-subtle)] border-l-[3px] ${style.border} ${style.bg} px-4 py-3`}>
          <div className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide mb-1.5 ${style.text}`}>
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
  localUrl,
  viewMode,
  settings,
  isLightTheme,
  jumpToLine,
  jumpToLineNonce,
  onChange,
  onSave,
  onOpenRelativeLink,
  onOpenExternalLink,
}: MarkdownViewerProps) {
  const components = useMemo(
    () => ({
      pre: CodeBlock,
      blockquote: CalloutBlockquote,
      a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
        <a
          {...props}
          href={href}
          onClick={(e) => {
            if (!href) return;
            if (href.startsWith("#")) {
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
      img: ({ src, alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => (
        <img {...props} src={resolveRelativeAssetUrl(localUrl, src)} alt={alt || ""} />
      ),
    }),
    [localUrl, onOpenExternalLink, onOpenRelativeLink]
  );

  const previewPane = (
    <div className="h-full overflow-y-auto px-8 py-6 bg-[var(--bg-base)]">
      <article className="loupe-markdown" style={{ fontSize: `${settings.markdownFontSize}px` }}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
          {content}
        </ReactMarkdown>
      </article>
    </div>
  );

  if (viewMode === "source") {
    return (
      <CodeEditor
        value={content}
        fileName={fileName}
        settings={settings}
        isLightTheme={isLightTheme}
        jumpToLine={jumpToLine}
        jumpToLineNonce={jumpToLineNonce}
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
            settings={settings}
            isLightTheme={isLightTheme}
            jumpToLine={jumpToLine}
            jumpToLineNonce={jumpToLineNonce}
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
