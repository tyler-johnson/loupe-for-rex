import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  MessageSquarePlus,
  Minus,
  Plus,
  RotateCw,
} from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { SelectionAnchor, TargetRexBlock } from "../../types";
import { formatBytes, isMacOS } from "../../lib/platform";
import { writeClipboardText } from "../../lib/clipboard";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  host?: string;
  filePath?: string;
  rootPath?: string;
  fileName?: string;
  localUrl: string;
  size: number;
  reloadNonce: number;
  defaultRenderer: "pdfjs" | "native";
  isRemote?: boolean;
  osName?: string;
  hasTargetRexBlock?: boolean;
  targetRexBlock?: TargetRexBlock | null;
  availableBlocks?: TargetRexBlock[];
  onOpenExternal?: () => void;
  onDownloadRemote?: () => void;
  onSendToRex?: (targetBlock: TargetRexBlock) => void;
  onSendSelectionToRex?: (anchor: SelectionAnchor, targetBlock: TargetRexBlock) => void;
  onAddReviewComment?: (anchor: SelectionAnchor) => void;
}

export function PdfViewer({
  host = "",
  filePath = "",
  rootPath = "",
  fileName = "",
  localUrl,
  size,
  reloadNonce,
  defaultRenderer,
  isRemote,
  osName = "",
  hasTargetRexBlock = false,
  targetRexBlock = null,
  availableBlocks = [],
  onOpenExternal,
  onDownloadRemote,
  onSendToRex,
  onSendSelectionToRex,
  onAddReviewComment,
}: PdfViewerProps) {
  const [renderer, setRenderer] = useState<"pdfjs" | "native">(defaultRenderer);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualNonce, setManualNonce] = useState(0);
  const [pill, setPill] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    selectedText: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const srcUrl = localUrl ? `${localUrl}?v=${reloadNonce}-${manualNonce}` : "";

  useEffect(() => {
    if (renderer !== "pdfjs" || !srcUrl) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const loadingTask = pdfjsLib.getDocument({ url: srcUrl });
    loadingTask.promise
      .then((pdf) => {
        if (cancelled) {
          void pdf.cleanup();
          return;
        }
        void docRef.current?.cleanup();
        docRef.current = pdf;
        setNumPages(pdf.numPages);
        setPageNum((prev) => (prev > pdf.numPages ? 1 : Math.max(1, prev)));
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to render PDF");
        setLoading(false);
      });

    return () => {
      cancelled = true;
      loadingTask.destroy();
    };
  }, [srcUrl, renderer]);

  useEffect(() => {
    if (renderer !== "pdfjs") return;
    const pdf = docRef.current;
    const canvas = canvasRef.current;
    if (!pdf || !canvas || pageNum < 1 || pageNum > numPages) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let textLayerTask: { cancel?: () => void } | null = null;
    setPill(null);

    pdf.getPage(pageNum).then((page) => {
      if (cancelled) return;
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      renderTask = page.render({ canvasContext: ctx, viewport, canvas });
      renderTask.promise.catch(() => {
        // Ignore cancellation errors on rapid page/zoom changes.
      });

      // Render selectable text layer on top of canvas for Send Selection to Rex & Review Comments.
      const layerEl = textLayerRef.current;
      if (layerEl) {
        layerEl.innerHTML = "";
        layerEl.style.width = `${Math.floor(viewport.width)}px`;
        layerEl.style.height = `${Math.floor(viewport.height)}px`;
        layerEl.style.setProperty("--scale-factor", String(viewport.scale));

        page
          .getTextContent()
          .then((textContent) => {
            if (cancelled || !textLayerRef.current) return;
            const TextLayerCtor = (pdfjsLib as unknown as {
              TextLayer?: new (params: {
                textContentSource: unknown;
                container: HTMLElement;
                viewport: unknown;
              }) => { render: () => Promise<void>; cancel?: () => void };
            }).TextLayer;
            if (TextLayerCtor) {
              const tl = new TextLayerCtor({
                textContentSource: textContent,
                container: textLayerRef.current,
                viewport,
              });
              textLayerTask = tl;
              void tl.render().catch(() => {});
            }
          })
          .catch(() => {});
      }
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerTask?.cancel?.();
    };
  }, [renderer, pageNum, numPages, scale, loading]);

  useEffect(() => {
    return () => {
      void docRef.current?.cleanup();
      docRef.current = null;
    };
  }, []);

  const handleMouseUp = () => {
    window.requestAnimationFrame(() => {
      if (!filePath || !onSendSelectionToRex) return;
      const sel = window.getSelection();
      const text = sel?.toString() ?? "";
      if (!sel || sel.isCollapsed || !text.trim() || !textLayerRef.current) {
        setPill(null);
        return;
      }
      if (!textLayerRef.current.contains(sel.anchorNode)) {
        setPill(null);
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setPill(null);
        return;
      }
      setPill({
        x: rect.left + rect.width / 2,
        y: rect.top,
        anchor: {
          host,
          path: filePath,
          rootPath,
          fileName: fileName || filePath.split(/[\\/]/).pop() || "document.pdf",
          selectedText: text,
          page: pageNum,
        },
      });
    });
  };

  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];
    const hasSel = ctxMenu.selectedText.trim().length > 0;
    const anchor: SelectionAnchor = {
      host,
      path: filePath,
      rootPath,
      fileName: fileName || filePath.split(/[\\/]/).pop() || "document.pdf",
      selectedText: ctxMenu.selectedText,
      page: pageNum,
    };

    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !hasSel,
        onSelect: () => {
          void writeClipboardText(ctxMenu.selectedText);
        },
      },
    ];

    if (onAddReviewComment && filePath) {
      items.push({
        type: "item",
        label: hasSel
          ? `Add Review Comment (p.${pageNum})`
          : `Add Review Comment on Page ${pageNum}`,
        icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
        onSelect: () => onAddReviewComment(anchor),
      });
    }

    if ((onSendSelectionToRex || onSendToRex) && filePath) {
      items.push({ type: "separator" });
      if (hasSel && onSendSelectionToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: `Send Selection (p.${pageNum}) to Rex`,
            onSelectBlock: (block) => onSendSelectionToRex(anchor, block),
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
    host,
    filePath,
    rootPath,
    fileName,
    pageNum,
    availableBlocks,
    targetRexBlock,
    hasTargetRexBlock,
    onAddReviewComment,
    onSendSelectionToRex,
    onSendToRex,
  ]);

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
      <div className="flex items-center justify-between h-10 px-3.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0 gap-2">
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setRenderer("pdfjs")}
              className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${
                renderer === "pdfjs"
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
              }`}
            >
              PDF.js
            </button>
            <button
              type="button"
              onClick={() => setRenderer("native")}
              className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${
                renderer === "native"
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
              }`}
            >
              Native
            </button>
          </div>

          {renderer === "pdfjs" && numPages > 0 && (
            <>
              <div className="h-4 w-px bg-[var(--border-subtle)]" />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={pageNum <= 1}
                  onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                  className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                  title="Previous page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[13px] font-mono text-[var(--text-primary)] px-1">
                  {pageNum} / {numPages}
                </span>
                <button
                  type="button"
                  disabled={pageNum >= numPages}
                  onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
                  className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                  title="Next page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="h-4 w-px bg-[var(--border-subtle)]" />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.2).toFixed(2))))}
                  className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="Zoom out"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setScale(1.25)}
                  className="px-2 py-0.5 rounded text-[13px] font-mono text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  {Math.round(scale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.min(3.5, Number((s + 0.2).toFixed(2))))}
                  className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="Zoom in"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {size > 0 && (
            <span className="text-xs font-mono text-[var(--text-muted)]">{formatBytes(size)}</span>
          )}
          <button
            type="button"
            onClick={() => setManualNonce((n) => n + 1)}
            title="Reload PDF"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
          </button>
          {isRemote && onDownloadRemote ? (
            <button
              type="button"
              onClick={onDownloadRemote}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download Locally</span>
            </button>
          ) : onOpenExternal ? (
            <button
              type="button"
              onClick={onOpenExternal}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Open in Default App</span>
            </button>
          ) : null}
        </div>
      </div>

      {renderer === "native" ? (
        <iframe src={srcUrl} title="PDF Preview" className="flex-1 w-full h-full border-0 bg-[var(--bg-surface)]" />
      ) : (
        <div
          onMouseDown={() => setPill(null)}
          onMouseUp={handleMouseUp}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setPill(null);
            setCtxMenu({
              x: e.clientX,
              y: e.clientY,
              selectedText: window.getSelection()?.toString() ?? "",
            });
          }}
          className="flex-1 overflow-auto flex justify-center items-start p-6 bg-[var(--bg-base)]"
        >
          {loading ? (
            <div className="mt-16 text-sm text-[var(--text-muted)]">Rendering PDF...</div>
          ) : error ? (
            <div className="mt-16 text-center space-y-3">
              <p className="text-sm text-[#ef4444]">{error}</p>
              <button
                type="button"
                onClick={() => setRenderer("native")}
                className="px-3.5 py-1.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Try Native Renderer
              </button>
            </div>
          ) : (
            <div className="relative inline-block rounded shadow-lg border border-[var(--border-subtle)] bg-white overflow-hidden">
              <canvas ref={canvasRef} className="block" />
              <div ref={textLayerRef} className="loupe-pdf-text-layer" />
            </div>
          )}
        </div>
      )}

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
