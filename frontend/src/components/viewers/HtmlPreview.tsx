import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ClipboardPaste,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Globe,
  Grid2x2,
  Image as ImageIcon,
  Link2,
  RotateCw,
  Scissors,
  Server,
  TextSelect,
} from "lucide-react";
import {
  ResolveLocalURLToFileURI,
  ResolveNavigationTarget,
} from "../../../bindings/loupe-for-rex/fileservice";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { ViewMode } from "../../types";
import { isMacOS } from "../../lib/platform";
import { writeClipboardText } from "../../lib/clipboard";
import { resetPreviewCanvas, syncPreviewCanvas } from "../../lib/previewCanvas";
import {
  dismissAllLoupeMenus,
  hasInputSelection,
  markPreviewActive,
  registerPreviewIframe,
  runInputEditAction,
  selectAllInIframe,
  unregisterPreviewIframe,
} from "../../lib/editActions";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { CodeEditor, type EditorFileContextProps } from "./CodeEditor";

interface HtmlPreviewProps extends EditorFileContextProps {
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
  onViewSource: () => void;
  onOpenExternal: (target?: string) => void;
  onDownloadRemote?: () => void;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

type BrowserContextMenuState =
  | {
      kind: "page";
      x: number;
      y: number;
      selectedText: string;
      linkHref: string;
      imgSrc: string;
    }
  | {
      kind: "svg";
      x: number;
      y: number;
    }
  | {
      kind: "address";
      x: number;
      y: number;
      input: HTMLInputElement;
      hasSelection: boolean;
    };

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

async function formatCopyableLink(rawHref: string): Promise<string> {
  if (!rawHref) return "";
  try {
    const parsed = new URL(rawHref, window.location.origin);
    if (parsed.origin === window.location.origin && isInternalAssetPath(parsed.pathname)) {
      const cleaned = stripCacheBust(parsed.pathname + parsed.search + parsed.hash);
      const pretty = await ResolveLocalURLToFileURI(cleaned);
      if (pretty) return pretty;
    }
  } catch {
    // keep original href
  }
  return rawHref;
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
  osName = "",
  hasTargetRexBlock = false,
  targetRexBlock = null,
  onToggleWordWrap,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onChange,
  onSave,
  onReload,
  onViewSource,
  onOpenExternal,
  onDownloadRemote,
  onNotify,
}: HtmlPreviewProps) {
  const [checkerboard, setCheckerboard] = useState(kind === "svg" && settings.imageCheckerboard);
  const [frameKey, setFrameKey] = useState(0);
  const [ctxMenu, setCtxMenu] = useState<BrowserContextMenuState | null>(null);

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
  const detachIframeListenersRef = useRef<(() => void) | null>(null);
  const historyRef = useRef(history);
  const historyIndexRef = useRef(historyIndex);
  const pendingNavUrlRef = useRef<string | null>(null);

  historyRef.current = history;
  historyIndexRef.current = historyIndex;

  // Register iframe for universal Edit -> Copy / Select All while in preview mode.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (viewMode === "preview" && kind !== "svg" && iframe) {
      registerPreviewIframe(iframe);
      return () => {
        unregisterPreviewIframe(iframe);
      };
    }
    return undefined;
  }, [viewMode, kind]);

  // Clean up any attached iframe document listeners on unmount or mode switch.
  useEffect(() => {
    return () => {
      detachIframeListenersRef.current?.();
      detachIframeListenersRef.current = null;
    };
  }, [viewMode]);

  const updateDisplayForInternalUrl = useCallback(async (internalUrl: string) => {
    if (!internalUrl) return;
    if (/^https?:\/\//i.test(internalUrl)) {
      setDisplayUrl(internalUrl);
      setAddressInput(internalUrl);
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

  const handleBack = useCallback(() => {
    if (!canGoBack) return;
    const nextIdx = historyIndex - 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    pendingNavUrlRef.current = target;
    setIframeSrc(withCacheBust(target, `${reloadNonce}-${Date.now()}`));
    void updateDisplayForInternalUrl(target);
  }, [canGoBack, history, historyIndex, reloadNonce, updateDisplayForInternalUrl]);

  const handleForward = useCallback(() => {
    if (!canGoForward) return;
    const nextIdx = historyIndex + 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    pendingNavUrlRef.current = target;
    setIframeSrc(withCacheBust(target, `${reloadNonce}-${Date.now()}`));
    void updateDisplayForInternalUrl(target);
  }, [canGoForward, history, historyIndex, reloadNonce, updateDisplayForInternalUrl]);

  const handleReload = useCallback(() => {
    setNavError(null);
    setFrameKey((k) => k + 1);
    onReload();
  }, [onReload]);

  const handleIframeLoad = () => {
    detachIframeListenersRef.current?.();
    detachIframeListenersRef.current = null;

    const iframe = iframeRef.current;
    const win = iframe?.contentWindow;
    if (!iframe || !win) return;

    try {
      const rawHref = win.location.href;
      if (!rawHref || rawHref === "about:blank") return;
      const normalized = stripCacheBust(rawHref);
      const doc = iframe.contentDocument;

      const onHashChange = () => {
        try {
          const hashHref = stripCacheBust(win.location.href);
          const cur = historyRef.current[historyIndexRef.current];
          if (hashHref && hashHref !== cur) {
            const nextHist = [
              ...historyRef.current.slice(0, historyIndexRef.current + 1),
              hashHref,
            ];
            setHistory(nextHist);
            setHistoryIndex(nextHist.length - 1);
            void updateDisplayForInternalUrl(hashHref);
          }
        } catch {
          // cross-origin
        }
      };

      const onDocMouseDown = () => {
        markPreviewActive();
        setCtxMenu(null);
        dismissAllLoupeMenus();
      };

      const onDocClick = (e: MouseEvent) => {
        if (e.defaultPrevented || e.button !== 0) return;
        const targetNode = e.target as Node | null;
        const targetEl =
          targetNode && targetNode.nodeType === Node.ELEMENT_NODE
            ? (targetNode as Element)
            : targetNode?.parentElement ?? null;
        const linkEl = targetEl?.closest("a[href]") as HTMLAnchorElement | null;
        if (!linkEl) return;

        const rawAttr = (linkEl.getAttribute("href") || "").trim();
        if (!rawAttr || rawAttr.startsWith("#") || rawAttr.toLowerCase().startsWith("javascript:")) {
          return;
        }

        const resolvedHref = linkEl.href || rawAttr;
        let isExternal = false;
        try {
          const parsed = new URL(resolvedHref, window.location.origin);
          if (parsed.protocol === "mailto:") {
            isExternal = true;
          } else if (
            (parsed.protocol === "http:" || parsed.protocol === "https:") &&
            parsed.origin !== window.location.origin
          ) {
            isExternal = true;
          }
        } catch {
          // ignore invalid URL
        }

        const wantsNewWindow =
          linkEl.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey;

        if (isExternal || wantsNewWindow) {
          e.preventDefault();
          void formatCopyableLink(resolvedHref).then((formatted) => {
            onOpenExternal(formatted || resolvedHref);
          });
        }
      };

      const onDocContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        markPreviewActive();
        dismissAllLoupeMenus();

        const rect = iframeRef.current?.getBoundingClientRect();
        const x = (rect?.left ?? 0) + e.clientX;
        const y = (rect?.top ?? 0) + e.clientY;

        let selectedText = "";
        try {
          selectedText = win.getSelection()?.toString() ?? "";
        } catch {
          selectedText = "";
        }

        const targetNode = e.target as Node | null;
        const targetEl =
          targetNode && targetNode.nodeType === Node.ELEMENT_NODE
            ? (targetNode as Element)
            : targetNode?.parentElement ?? null;

        const linkEl = targetEl?.closest("a[href]") as HTMLAnchorElement | null;
        const imgEl = targetEl?.closest("img[src]") as HTMLImageElement | null;

        setCtxMenu({
          kind: "page",
          x,
          y,
          selectedText,
          linkHref: linkEl?.href || linkEl?.getAttribute("href") || "",
          imgSrc: imgEl?.src || imgEl?.getAttribute("src") || "",
        });
      };

      // Re-sync the canvas whenever the page toggles its own theme or the app theme changes.
      const syncCanvas = () => {
        if (doc) syncPreviewCanvas(iframe, win, doc);
      };
      const onTransitionEnd = (e: TransitionEvent) => {
        if (
          e.propertyName === "background-color" &&
          (e.target === doc?.documentElement || e.target === doc?.body)
        ) {
          syncCanvas();
        }
      };
      const themeObserver = new MutationObserver(syncCanvas);

      win.addEventListener("hashchange", onHashChange);
      if (doc) {
        syncCanvas();
        themeObserver.observe(document.documentElement, { attributeFilter: ["data-theme"] });
        themeObserver.observe(doc.documentElement, { attributes: true });
        if (doc.body) themeObserver.observe(doc.body, { attributes: true });
        doc.addEventListener("transitionend", onTransitionEnd);
        doc.addEventListener("click", onDocClick);
        doc.addEventListener("mousedown", onDocMouseDown);
        doc.addEventListener("contextmenu", onDocContextMenu);
      }

      detachIframeListenersRef.current = () => {
        themeObserver.disconnect();
        try {
          win.removeEventListener("hashchange", onHashChange);
        } catch {
          // ignore
        }
        try {
          doc?.removeEventListener("transitionend", onTransitionEnd);
          doc?.removeEventListener("click", onDocClick);
          doc?.removeEventListener("mousedown", onDocMouseDown);
          doc?.removeEventListener("contextmenu", onDocContextMenu);
        } catch {
          // ignore
        }
      };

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
      // Cross-origin page loaded inside iframe; keep the URL we navigated to and fall back to browser menu.
      pendingNavUrlRef.current = null;
      resetPreviewCanvas(iframe);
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

  const handleOpenInDefaultBrowser = useCallback(() => {
    if (/^https?:\/\//i.test(displayUrl)) {
      onOpenExternal(displayUrl);
    } else if (displayUrl.startsWith("file://")) {
      const current = history[historyIndex] ?? localUrl;
      if (current === localUrl) {
        onOpenExternal(filePath);
      } else {
        onOpenExternal(displayUrl);
      }
    } else {
      onOpenExternal(filePath);
    }
  }, [displayUrl, filePath, history, historyIndex, localUrl, onOpenExternal]);

  const isWebUrl = /^https?:\/\//i.test(displayUrl);
  const isRemoteUrl = /^rex:\/\//i.test(displayUrl);
  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];

    if (ctxMenu.kind === "address") {
      const targetInput = ctxMenu.input;
      const inputReadOnly = targetInput.readOnly || targetInput.disabled;
      return [
        {
          type: "item",
          label: "Cut",
          shortcut: mac ? "⌘X" : "Ctrl+X",
          icon: <Scissors className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: !ctxMenu.hasSelection || inputReadOnly,
          onSelect: () => void runInputEditAction(targetInput, "edit.cut"),
        },
        {
          type: "item",
          label: "Copy",
          shortcut: mac ? "⌘C" : "Ctrl+C",
          icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: !ctxMenu.hasSelection,
          onSelect: () => void runInputEditAction(targetInput, "edit.copy"),
        },
        {
          type: "item",
          label: "Paste",
          shortcut: mac ? "⌘V" : "Ctrl+V",
          icon: <ClipboardPaste className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: inputReadOnly,
          onSelect: () => void runInputEditAction(targetInput, "edit.paste"),
        },
        { type: "separator" },
        {
          type: "item",
          label: "Select All",
          shortcut: mac ? "⌘A" : "Ctrl+A",
          icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => void runInputEditAction(targetInput, "edit.select-all"),
        },
      ];
    }

    if (ctxMenu.kind === "svg") {
      return [
        {
          type: "item",
          label: "Reload",
          icon: <RotateCw className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: handleReload,
        },
        {
          type: "item",
          label: "Checkerboard Grid",
          icon: <Grid2x2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          checked: checkerboard,
          onSelect: () => setCheckerboard((v) => !v),
        },
        { type: "separator" },
        {
          type: "item",
          label: "View Source",
          icon: <Code2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onViewSource,
        },
        host && onDownloadRemote
          ? {
              type: "item",
              label: "Download Locally...",
              icon: <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
              onSelect: onDownloadRemote,
            }
          : {
              type: "item",
              label: "Open in Default Browser",
              icon: <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
              onSelect: handleOpenInDefaultBrowser,
            },
      ];
    }

    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Back",
        icon: <ArrowLeft className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !canGoBack,
        onSelect: handleBack,
      },
      {
        type: "item",
        label: "Forward",
        icon: <ArrowRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !canGoForward,
        onSelect: handleForward,
      },
      {
        type: "item",
        label: "Reload",
        icon: <RotateCw className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: handleReload,
      },
      { type: "separator" },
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
      items.push(
        {
          type: "item",
          label: "Open Link in Default Browser",
          icon: <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => {
            void formatCopyableLink(ctxMenu.linkHref).then((formatted) => {
              onOpenExternal(formatted || ctxMenu.linkHref);
            });
          },
        },
        {
          type: "item",
          label: "Copy Link Address",
          icon: <Link2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => {
            void formatCopyableLink(ctxMenu.linkHref).then((formatted) =>
              writeClipboardText(formatted).then((ok) => {
                if (ok) onNotify?.("Copied link address", "info");
              })
            );
          },
        }
      );
    }

    if (ctxMenu.imgSrc && ctxMenu.imgSrc !== ctxMenu.linkHref) {
      items.push({
        type: "item",
        label: "Copy Image Address",
        icon: <ImageIcon className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          void formatCopyableLink(ctxMenu.imgSrc).then((formatted) =>
            writeClipboardText(formatted).then((ok) => {
              if (ok) onNotify?.("Copied image address", "info");
            })
          );
        },
      });
    }

    items.push(
      {
        type: "item",
        label: "Select All",
        shortcut: mac ? "⌘A" : "Ctrl+A",
        icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          if (iframeRef.current) {
            selectAllInIframe(iframeRef.current);
          }
        },
      },
      { type: "separator" },
      {
        type: "item",
        label: "View Source",
        icon: <Code2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: onViewSource,
      },
      host && !isWebUrl && onDownloadRemote
        ? {
            type: "item",
            label: "Download Locally...",
            icon: <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
            onSelect: onDownloadRemote,
          }
        : {
            type: "item",
            label: "Open in Default Browser",
            icon: <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
            onSelect: handleOpenInDefaultBrowser,
          }
    );

    return items;
  }, [
    ctxMenu,
    mac,
    checkerboard,
    canGoBack,
    canGoForward,
    handleBack,
    handleForward,
    handleReload,
    onViewSource,
    host,
    isWebUrl,
    onDownloadRemote,
    handleOpenInDefaultBrowser,
    onNotify,
  ]);

  if (viewMode === "source") {
    return (
      <CodeEditor
        value={content}
        fileName={fileName}
        settings={settings}
        isLightTheme={isLightTheme}
        jumpToLine={jumpToLine}
        jumpToLineNonce={jumpToLineNonce}
        osName={osName}
        hasTargetRexBlock={hasTargetRexBlock}
        targetRexBlock={targetRexBlock}
        onToggleWordWrap={onToggleWordWrap}
        onCopyRelativePath={onCopyRelativePath}
        onCopyAbsolutePath={onCopyAbsolutePath}
        onSendToRex={onSendToRex}
        onChange={onChange}
        onSave={onSave}
      />
    );
  }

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
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtxMenu({
                  kind: "address",
                  x: e.clientX,
                  y: e.clientY,
                  input: e.currentTarget,
                  hasSelection: hasInputSelection(e.currentTarget),
                });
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

      <div
        className={`flex-1 relative overflow-hidden ${
          kind !== "svg" ? "bg-[var(--bg-base)]" : checkerboard ? "checkerboard-bg" : "bg-white"
        }`}
      >
        {kind === "svg" ? (
          <div
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setCtxMenu({ kind: "svg", x: e.clientX, y: e.clientY });
            }}
            className="w-full h-full flex items-center justify-center p-6 overflow-auto"
          >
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
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
            className="html-preview-frame w-full h-full border-0 bg-[var(--bg-base)]"
          />
        )}
      </div>

      {ctxMenu && (
        <MenuPopup
          x={ctxMenu.x}
          y={ctxMenu.y}
          width={248}
          entries={menuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
