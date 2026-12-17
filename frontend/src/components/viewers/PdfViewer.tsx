import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, Minus, Plus, RotateCw } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { formatBytes } from "../../lib/platform";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  localUrl: string;
  size: number;
  reloadNonce: number;
  defaultRenderer: "pdfjs" | "native";
  isRemote?: boolean;
  onOpenExternal?: () => void;
  onDownloadRemote?: () => void;
}

export function PdfViewer({
  localUrl,
  size,
  reloadNonce,
  defaultRenderer,
  isRemote,
  onOpenExternal,
  onDownloadRemote,
}: PdfViewerProps) {
  const [renderer, setRenderer] = useState<"pdfjs" | "native">(defaultRenderer);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualNonce, setManualNonce] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [renderer, pageNum, numPages, scale, loading]);

  useEffect(() => {
    return () => {
      void docRef.current?.cleanup();
      docRef.current = null;
    };
  }, []);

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
        <div className="flex-1 overflow-auto flex justify-center items-start p-6 bg-[var(--bg-base)]">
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
            <canvas ref={canvasRef} className="rounded shadow-lg border border-[var(--border-subtle)] bg-white" />
          )}
        </div>
      )}
    </div>
  );
}
