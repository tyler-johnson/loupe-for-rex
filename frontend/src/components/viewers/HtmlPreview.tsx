import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Download, ExternalLink, FileCode, Globe, Grid2x2, RotateCw, Server } from "lucide-react";
import {
  ResolveLocalURLToFileURI,
  ResolveNavigationTarget,
} from "../../../bindings/loupe-for-rex/fileservice";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { ViewMode } from "../../types";
import { CodeEditor } from "./CodeEditor";

interface HtmlPreviewProps {
  kind: string;
  host?: string;
  filePath: string;
  fileName: string;
  content: string;
  localUrl: string;
  reloadNonce: number;
  viewMode: ViewMode;
  settings: AppSettings;
  isLightTheme: boolean;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onReload: () => void;
  onOpenExternal: (target?: string) => void;
  onDownloadRemote?: () => void;
}

function toInitialFileURI(filePath: string, host?: string): string {
  const slash = filePath.replace(/\\/g, "/");
  if (host) {
    return `rex://${host}/${slash.replace(/^\/+/, "")}`;
  }
  return slash.startsWith("/") ? `file://${slash}` : `file:///${slash}`;
}

function isInternalAssetPath(pathname: string): boolean {
  return pathname.startsWith("/__local__/") || pathname.startsWith("/__remote__/");
}

function stripCacheBust(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, window.location.origin);
    if (u.origin === window.location.origin && isInternalAssetPath(u.pathname)) {
      u.searchParams.delete("v");
      const qs = u.searchParams.toString();
      return u.pathname + (qs ? `?${qs}` : "") + u.hash;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

function withCacheBust(internalUrl: string, nonce: string): string {
  if (!isInternalAssetPath(internalUrl)) {
    return internalUrl;
  }
  const hashIdx = internalUrl.indexOf("#");
  const base = hashIdx >= 0 ? internalUrl.slice(0, hashIdx) : internalUrl;
  const hash = hashIdx >= 0 ? internalUrl.slice(hashIdx) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}v=${nonce}${hash}`;
}

export function HtmlPreview({
  kind,
  host,
  filePath,
  fileName,
  content,
  localUrl,
  reloadNonce,
  viewMode,
  settings,
  isLightTheme,
  jumpToLine,
  jumpToLineNonce,
  onChange,
  onSave,
  onReload,
  onOpenExternal,
  onDownloadRemote,
}: HtmlPreviewProps) {
  const [checkerboard, setCheckerboard] = useState(kind === "svg" && settings.imageCheckerboard);
  const [frameKey, setFrameKey] = useState(0);

  // Browser navigation history stack (stores internal loadable URLs: `/__local__/...` or `https://...`).
  const [history, setHistory] = useState<string[]>(() => (localUrl ? [localUrl] : []));
  const [historyIndex, setHistoryIndex] = useState(0);
  const [iframeSrc, setIframeSrc] = useState<string>(() =>
    localUrl ? withCacheBust(localUrl, `${reloadNonce}-0`) : ""
  );

  // User-facing clean address bar (`file:///C:/...`, `rex://host/...`, or `https://...`).
  const [displayUrl, setDisplayUrl] = useState<string>(() => toInitialFileURI(filePath, host));
  const [addressInput, setAddressInput] = useState<string>(() => toInitialFileURI(filePath, host));
  const [addressFocused, setAddressFocused] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const historyRef = useRef(history);
  const historyIndexRef = useRef(historyIndex);
  const pendingNavUrlRef = useRef<string | null>(null);

  historyRef.current = history;
  historyIndexRef.current = historyIndex;

  const updateDisplayForInternalUrl = useCallback(async (internalUrl: string) => {
    if (!internalUrl) return;
    if (/^https?:\/\//i.test(internalUrl)) {
      setDisplayUrl(internalUrl);
      setAddressInput((prev) => (prev ? internalUrl : internalUrl));
      return;
    }
    try {
      const pretty = await ResolveLocalURLToFileURI(internalUrl);
      if (pretty) {
        setDisplayUrl(pretty);
        setAddressInput(pretty);
      }
    } catch {
      // Keep previous displayUrl on failure.
    }
  }, []);

  // Reset history if the tab's root localUrl changes.
  useEffect(() => {
    if (!localUrl) return;
    setHistory([localUrl]);
    setHistoryIndex(0);
    pendingNavUrlRef.current = localUrl;
    setIframeSrc(withCacheBust(localUrl, `${reloadNonce}-${frameKey}`));
    void updateDisplayForInternalUrl(localUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localUrl]);

  // Auto-reload current page when file on disk changes (reloadNonce bumps).
  useEffect(() => {
    const current = historyRef.current[historyIndexRef.current] ?? localUrl;
    if (!current) return;
    pendingNavUrlRef.current = current;
    setIframeSrc(withCacheBust(current, `${reloadNonce}-${frameKey}`));
  }, [reloadNonce, frameKey, localUrl]);

  const navigateTo = useCallback(
    (targetInternalUrl: string, pushHistory = true) => {
      const normalized = stripCacheBust(targetInternalUrl);
      setNavError(null);

      if (pushHistory) {
        const curIdx = historyIndexRef.current;
        const curHist = historyRef.current;
        if (curHist[curIdx] !== normalized) {
          const nextHist = [...curHist.slice(0, curIdx + 1), normalized];
          setHistory(nextHist);
          setHistoryIndex(nextHist.length - 1);
        }
      }

      pendingNavUrlRef.current = normalized;
      setIframeSrc(withCacheBust(normalized, `${reloadNonce}-${Date.now()}`));
      void updateDisplayForInternalUrl(normalized);
    },
    [reloadNonce, updateDisplayForInternalUrl]
  );

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;

  const handleBack = () => {
    if (!canGoBack) return;
    const nextIdx = historyIndex - 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    pendingNavUrlRef.current = target;
    setIframeSrc(withCacheBust(target, `${reloadNonce}-${Date.now()}`));
    void updateDisplayForInternalUrl(target);
  };

  const handleForward = () => {
    if (!canGoForward) return;
    const nextIdx = historyIndex + 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    pendingNavUrlRef.current = target;
    setIframeSrc(withCacheBust(target, `${reloadNonce}-${Date.now()}`));
    void updateDisplayForInternalUrl(target);
  };

  const handleReload = () => {
    setNavError(null);
    setFrameKey((k) => k + 1);
    onReload();
  };

  const handleIframeLoad = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;

    try {
      const rawHref = win.location.href;
      if (!rawHref || rawHref === "about:blank") return;
      const normalized = stripCacheBust(rawHref);

      // Attach hashchange listener for same-origin in-page anchor navigation.
      win.addEventListener("hashchange", () => {
        try {
          const hashHref = stripCacheBust(win.location.href);
          const cur = historyRef.current[historyIndexRef.current];
          if (hashHref && hashHref !== cur) {
            const nextHist = [...historyRef.current.slice(0, historyIndexRef.current + 1), hashHref];
            setHistory(nextHist);
            setHistoryIndex(nextHist.length - 1);
            void updateDisplayForInternalUrl(hashHref);
          }
        } catch {
          // cross-origin
        }
      });

      // If this load was initiated programmatically (back/forward/reload/address bar), don't re-push.
      if (pendingNavUrlRef.current === normalized) {
        pendingNavUrlRef.current = null;
        void updateDisplayForInternalUrl(normalized);
        return;
      }
      pendingNavUrlRef.current = null;

      // User clicked a link inside the page! Push onto history stack.
      const curIdx = historyIndexRef.current;
      const curHist = historyRef.current;
      if (curHist[curIdx] !== normalized) {
        const nextHist = [...curHist.slice(0, curIdx + 1), normalized];
        setHistory(nextHist);
        setHistoryIndex(nextHist.length - 1);
      }
      void updateDisplayForInternalUrl(normalized);
    } catch {
      // Cross-origin page loaded inside iframe; keep the URL we navigated to.
      pendingNavUrlRef.current = null;
    }
  };

  const handleAddressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = addressInput.trim();
    if (!raw) {
      setAddressInput(displayUrl);
      return;
    }
    try {
      const resolved = await ResolveNavigationTarget(raw);
      if (resolved) {
        navigateTo(resolved, true);
      }
    } catch (err) {
      setNavError(err instanceof Error ? err.message : "Unable to open address");
    }
  };

  const handleOpenInDefaultBrowser = () => {
    if (/^https?:\/\//i.test(displayUrl)) {
      onOpenExternal(displayUrl);
    } else if (displayUrl.startsWith("file://")) {
      // Strip file:// URI back to OS path if navigated, else fall back to original file.
      const current = history[historyIndex] ?? localUrl;
      if (current === localUrl) {
        onOpenExternal(filePath);
      } else {
        onOpenExternal(displayUrl);
      }
    } else {
      onOpenExternal(filePath);
    }
  };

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

  const isWebUrl = /^https?:\/\//i.test(displayUrl);
  const isRemoteUrl = /^rex:\/\//i.test(displayUrl);

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
      <div className="flex items-center justify-between h-10 px-2.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0 gap-2">
        {/* Browser navigation buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          {kind !== "svg" && (
            <>
              <button
                type="button"
                disabled={!canGoBack}
                onClick={handleBack}
                title="Back"
                className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!canGoForward}
                onClick={handleForward}
                title="Forward"
                className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleReload}
            title="Reload"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
          </button>

          {kind === "svg" && (
            <button
              type="button"
              onClick={() => setCheckerboard((v) => !v)}
              title="Toggle checkerboard background"
              className={`flex items-center gap-1.5 px-2.5 py-1 ml-1 rounded text-[13px] transition-colors cursor-pointer ${
                checkerboard
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Grid2x2 className="w-4 h-4" />
              <span>Grid</span>
            </button>
          )}
        </div>

        {/* Clean file:/// or https:// address bar */}
        <form onSubmit={(e) => void handleAddressSubmit(e)} className="flex-1 min-w-0">
          <div
            className={`flex items-center gap-2 h-7 px-2.5 rounded bg-[var(--bg-base)] border transition-colors ${
              navError
                ? "border-[#dc2626]"
                : addressFocused
                  ? "border-[var(--accent)]"
                  : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
            }`}
          >
            {isWebUrl ? (
              <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : isRemoteUrl ? (
              <Server className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : (
              <FileCode className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            )}
            <input
              type="text"
              value={addressFocused ? addressInput : displayUrl}
              onFocus={(e) => {
                setAddressFocused(true);
                setAddressInput(displayUrl);
                e.currentTarget.select();
              }}
              onBlur={() => {
                setAddressFocused(false);
                setAddressInput(displayUrl);
                setNavError(null);
              }}
              onChange={(e) => {
                setAddressInput(e.target.value);
                if (navError) setNavError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setAddressInput(displayUrl);
                  setNavError(null);
                  e.currentTarget.blur();
                }
              }}
              readOnly={kind === "svg"}
              title={navError || displayUrl}
              className="w-full bg-transparent font-mono text-xs text-[var(--text-primary)] outline-none truncate"
            />
          </div>
        </form>

        {/* Open in system default browser (or Download Locally for remote files) */}
        {host && !isWebUrl && onDownloadRemote ? (
          <button
            type="button"
            onClick={onDownloadRemote}
            title="Download Locally..."
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Download</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleOpenInDefaultBrowser}
            title="Open in Default Browser"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
          >
            <ExternalLink className="w-4 h-4" />
            <span className="hidden sm:inline">Open</span>
          </button>
        )}
      </div>

      {navError && (
        <div className="px-3.5 py-1 bg-[#2c161b] border-b border-[#5c2631] text-xs text-[#fca5a5] shrink-0">
          {navError}
        </div>
      )}

      <div className={`flex-1 relative overflow-hidden ${kind === "svg" && checkerboard ? "checkerboard-bg" : "bg-white"}`}>
        {kind === "svg" ? (
          <div className="w-full h-full flex items-center justify-center p-6 overflow-auto">
            <img
              key={`${reloadNonce}-${frameKey}`}
              src={iframeSrc}
              alt="SVG preview"
              className="max-w-full max-h-full object-contain"
            />
          </div>
        ) : (
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            onLoad={handleIframeLoad}
            title="HTML Preview"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            className="w-full h-full border-0 bg-white"
          />
        )}
      </div>
    </div>
  );
}
