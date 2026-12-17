import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Grid2x2,
  Image as ImageIcon,
  Link2,
  MessageSquarePlus,
  RotateCw,
  TextSelect,
} from "lucide-react";
import { ResolveLocalURLToFileURI } from "../../../bindings/loupe-for-rex/fileservice";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { SelectionAnchor, ViewMode } from "../../types";
import { isMacOS } from "../../lib/platform";
import { writeClipboardText } from "../../lib/clipboard";
import { resetPreviewCanvas, syncPreviewCanvas } from "../../lib/previewCanvas";
import {
  dismissAllLoupeMenus,
  markPreviewActive,
  registerPreviewIframe,
  selectAllInIframe,
  unregisterPreviewIframe,
} from "../../lib/editActions";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";
import { CodeEditor, type EditorFileContextProps } from "./CodeEditor";

interface HtmlPreviewProps extends EditorFileContextProps {
  kind: "html" | "svg" | "web";
  host?: string;
  filePath: string;
  fileName: string;
  content: string;
  localUrl: string;
  webUrl?: string;
  hash?: string;
  reloadNonce: number;
  viewMode: ViewMode;
  settings: AppSettings;
  isLightTheme: boolean;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  hidden?: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  initialScroll?: { x: number; y: number };
  scrollRestoreNonce?: number;
  onBack: () => void;
  onForward: () => void;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onReload: () => void;
  onViewSource: () => void;
  onNavigateLink?: (rawUrl: string) => void;
  onHashNavigate?: (hash: string) => void;
  onScrollChange?: (x: number, y: number) => void;
  onOpenInNewTab?: (rawUrl: string) => void;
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
    };

function isInternalAssetPath(pathname: string): boolean {
  return pathname.startsWith("/__local__/") || pathname.startsWith("/__remote__/");
}

function isOpenableInNewTabUrl(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("data:") ||
    lower.startsWith("blob:") ||
    lower.startsWith("about:")
  ) {
    return false;
  }
  if (lower.startsWith("file://") || lower.startsWith("rex://")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return parsed.origin === window.location.origin && isInternalAssetPath(parsed.pathname);
  } catch {
    return false;
  }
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
  rootPath = "",
  fileName,
  content,
  localUrl,
  webUrl,
  hash = "",
  reloadNonce,
  viewMode,
  settings,
  isLightTheme,
  jumpToLine,
  jumpToLineNonce,
  hidden = false,
  canGoBack,
  canGoForward,
  initialScroll,
  scrollRestoreNonce = 0,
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
  onBack,
  onForward,
  onChange,
  onSave,
  onReload,
  onViewSource,
  onNavigateLink,
  onHashNavigate,
  onScrollChange,
  onOpenInNewTab,
  onOpenExternal,
  onDownloadRemote,
  onNotify,
}: HtmlPreviewProps) {
  const [checkerboard, setCheckerboard] = useState(kind === "svg" && settings.imageCheckerboard);
  const [ctxMenu, setCtxMenu] = useState<BrowserContextMenuState | null>(null);
  const [pill, setPill] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);

  const targetBaseUrl = kind === "web" ? webUrl || "" : localUrl;
  const iframeSrc = useMemo(() => {
    if (!targetBaseUrl) return "";
    if (kind === "web") return targetBaseUrl;
    return withCacheBust(targetBaseUrl + (hash || ""), `${reloadNonce}`);
  }, [kind, targetBaseUrl, hash, reloadNonce]);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const detachIframeListenersRef = useRef<(() => void) | null>(null);
  const attachedDocRef = useRef<Document | null>(null);
  const earlyAttachTimerRef = useRef<number | null>(null);
  const onLoadCompleteHookRef = useRef<(() => void) | null>(null);
  const attachToIframeDocumentRef = useRef<(phase: "early" | "load") => boolean>(() => false);
  const isRestoringScrollRef = useRef(false);
  const pendingScrollRestoreRef = useRef<{ x: number; y: number } | null>(null);
  const hiddenRef = useRef(hidden);
  const initialScrollRef = useRef(initialScroll);
  const onNavigateLinkRef = useRef(onNavigateLink);
  const onHashNavigateRef = useRef(onHashNavigate);
  const onScrollChangeRef = useRef(onScrollChange);
  const onOpenInNewTabRef = useRef(onOpenInNewTab);
  const onOpenExternalRef = useRef(onOpenExternal);

  hiddenRef.current = hidden;
  initialScrollRef.current = initialScroll;
  onNavigateLinkRef.current = onNavigateLink;
  onHashNavigateRef.current = onHashNavigate;
  onScrollChangeRef.current = onScrollChange;
  onOpenInNewTabRef.current = onOpenInNewTab;
  onOpenExternalRef.current = onOpenExternal;

  const stopEarlyAttachPoll = useCallback(() => {
    if (earlyAttachTimerRef.current !== null) {
      window.clearInterval(earlyAttachTimerRef.current);
      earlyAttachTimerRef.current = null;
    }
  }, []);

  const detachCurrentIframeListeners = useCallback(() => {
    detachIframeListenersRef.current?.();
    detachIframeListenersRef.current = null;
    onLoadCompleteHookRef.current = null;
    attachedDocRef.current = null;
  }, []);

  const startEarlyAttachPoll = useCallback(
    (previousDoc: Document | null = null) => {
      stopEarlyAttachPoll();
      const startedAt = Date.now();
      const tryAttach = (): boolean => {
        const iframe = iframeRef.current;
        if (!iframe) {
          stopEarlyAttachPoll();
          return true;
        }
        try {
          const doc = iframe.contentDocument;
          if (doc && doc !== previousDoc) {
            if (attachToIframeDocumentRef.current("early")) {
              stopEarlyAttachPoll();
              return true;
            }
          }
        } catch {
          stopEarlyAttachPoll();
          return true;
        }
        if (Date.now() - startedAt > 10000) {
          stopEarlyAttachPoll();
          return true;
        }
        return false;
      };
      if (!tryAttach()) {
        earlyAttachTimerRef.current = window.setInterval(tryAttach, 25);
      }
    },
    [stopEarlyAttachPoll]
  );

  // Register iframe for universal Edit -> Copy / Select All while visible in preview mode.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!hidden && viewMode === "preview" && kind !== "svg" && iframe) {
      registerPreviewIframe(iframe);
      return () => {
        unregisterPreviewIframe(iframe);
      };
    }
    return undefined;
  }, [hidden, viewMode, kind]);

  // Clean up iframe document listeners on unmount or mode switch.
  useEffect(() => {
    if (viewMode === "preview" && kind !== "svg") {
      const saved = initialScrollRef.current;
      if (saved && (saved.x > 0 || saved.y > 0)) {
        pendingScrollRestoreRef.current = { ...saved };
      }
    }
    return () => {
      stopEarlyAttachPoll();
      detachCurrentIframeListeners();
    };
  }, [viewMode, kind, stopEarlyAttachPoll, detachCurrentIframeListeners]);

  // Queue scroll restoration & start early listener attachment whenever iframeSrc or scrollRestoreNonce changes.
  useEffect(() => {
    if (viewMode !== "preview" || kind === "svg" || !iframeSrc) return;
    const saved = initialScrollRef.current;
    pendingScrollRestoreRef.current =
      saved && (saved.x > 0 || saved.y > 0) ? { ...saved } : null;
    startEarlyAttachPoll(attachedDocRef.current);
    return () => {
      stopEarlyAttachPoll();
    };
  }, [iframeSrc, scrollRestoreNonce, viewMode, kind, startEarlyAttachPoll, stopEarlyAttachPoll]);

  // Re-apply scroll immediately when unhiding a kept-alive iframe (e.g. Back from an image).
  const prevHiddenRef = useRef(hidden);
  useLayoutEffect(() => {
    const wasHidden = prevHiddenRef.current;
    prevHiddenRef.current = hidden;
    if (wasHidden && !hidden) {
      const saved = initialScrollRef.current;
      const win = iframeRef.current?.contentWindow;
      if (saved && (saved.x > 0 || saved.y > 0) && win) {
        const apply = () => {
          try {
            win.scrollTo({
              left: saved.x,
              top: saved.y,
              behavior: "instant" as ScrollBehavior,
            });
          } catch {
            try {
              win.scrollTo(saved.x, saved.y);
            } catch {
              // ignore
            }
          }
        };
        apply();
        window.requestAnimationFrame(apply);
      }
    }
  }, [hidden]);

  const attachToIframeDocument = (phase: "early" | "load"): boolean => {
    const iframe = iframeRef.current;
    const win = iframe?.contentWindow;
    if (!iframe || !win) return false;

    try {
      const rawHref = win.location.href;
      if (!rawHref || rawHref === "about:blank") return false;
      const doc = iframe.contentDocument;
      if (!doc) return false;

      if (attachedDocRef.current === doc) {
        if (phase === "load") {
          stopEarlyAttachPoll();
          onLoadCompleteHookRef.current?.();
        }
        return true;
      }

      stopEarlyAttachPoll();
      detachCurrentIframeListeners();
      attachedDocRef.current = doc;

      const scrollToRestore = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      isRestoringScrollRef.current = false;

      let restoreCleanup: (() => void) | null = null;
      const cancelRestore = () => {
        if (!isRestoringScrollRef.current) return;
        isRestoringScrollRef.current = false;
        restoreCleanup?.();
        restoreCleanup = null;
      };

      const recordPageScroll = () => {
        if (isRestoringScrollRef.current || hiddenRef.current) return;
        try {
          const x = win.scrollX ?? doc.documentElement?.scrollLeft ?? doc.body?.scrollLeft ?? 0;
          const y = win.scrollY ?? doc.documentElement?.scrollTop ?? doc.body?.scrollTop ?? 0;
          onScrollChangeRef.current?.(Math.max(0, Math.round(x)), Math.max(0, Math.round(y)));
        } catch {
          // cross-origin
        }
      };

      const onUserScrollIntent = () => {
        cancelRestore();
      };

      const onHashChange = () => {
        cancelRestore();
        try {
          const nextHash = win.location.hash || "";
          onHashNavigateRef.current?.(nextHash);
        } catch {
          // cross-origin
        }
      };

      const onDocMouseDown = () => {
        cancelRestore();
        markPreviewActive();
        setCtxMenu(null);
        setPill(null);
        dismissAllLoupeMenus();
      };

      const onDocMouseUp = () => {
        if (kind === "web" || !filePath) return;
        window.requestAnimationFrame(() => {
          try {
            const sel = win.getSelection();
            const text = sel?.toString() ?? "";
            if (!sel || sel.isCollapsed || !text.trim()) {
              setPill(null);
              return;
            }
            const range = sel.getRangeAt(0);
            const selRect = range.getBoundingClientRect();
            const frameRect = iframeRef.current?.getBoundingClientRect();
            if (!frameRect || (selRect.width === 0 && selRect.height === 0)) {
              setPill(null);
              return;
            }
            setPill({
              x: frameRect.left + selRect.left + selRect.width / 2,
              y: frameRect.top + selRect.top,
              anchor: {
                host: host || "",
                path: filePath,
                rootPath,
                fileName,
                selectedText: text,
              },
            });
          } catch {
            setPill(null);
          }
        });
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

        recordPageScroll();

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

        if (isExternal) {
          e.preventDefault();
          void formatCopyableLink(resolvedHref).then((formatted) => {
            onOpenExternalRef.current(formatted || resolvedHref);
          });
        } else if (wantsNewWindow) {
          e.preventDefault();
          if (onOpenInNewTabRef.current && isOpenableInNewTabUrl(resolvedHref)) {
            onOpenInNewTabRef.current(resolvedHref);
          } else {
            void formatCopyableLink(resolvedHref).then((formatted) => {
              onOpenExternalRef.current(formatted || resolvedHref);
            });
          }
        } else if (
          !linkEl.hasAttribute("download") &&
          onNavigateLinkRef.current &&
          isOpenableInNewTabUrl(resolvedHref)
        ) {
          e.preventDefault();
          onNavigateLinkRef.current(resolvedHref);
        } else {
          startEarlyAttachPoll(doc);
        }
      };

      const onDocAuxClick = (e: MouseEvent) => {
        if (e.defaultPrevented || e.button !== 1) return;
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
        e.preventDefault();
        if (onOpenInNewTabRef.current && isOpenableInNewTabUrl(resolvedHref)) {
          onOpenInNewTabRef.current(resolvedHref);
        } else {
          void formatCopyableLink(resolvedHref).then((formatted) => {
            onOpenExternalRef.current(formatted || resolvedHref);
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
        const imgEl = targetEl?.closest("img[src], img[srcset]") as HTMLImageElement | null;

        setCtxMenu({
          kind: "page",
          x,
          y,
          selectedText,
          linkHref: linkEl?.href || linkEl?.getAttribute("href") || "",
          imgSrc: imgEl?.currentSrc || imgEl?.src || imgEl?.getAttribute("src") || "",
        });
      };

      // Re-sync the canvas whenever the page toggles its own theme or the app theme changes.
      let observedBody = false;
      const syncCanvas = () => {
        if (doc.documentElement) {
          syncPreviewCanvas(iframe, win, doc);
        }
        if (!observedBody && doc.body) {
          observedBody = true;
          themeObserver.observe(doc.body, { attributes: true });
        }
      };
      const onTransitionEnd = (e: TransitionEvent) => {
        if (
          e.propertyName === "background-color" &&
          (e.target === doc.documentElement || e.target === doc.body)
        ) {
          syncCanvas();
        }
      };
      const themeObserver = new MutationObserver(syncCanvas);

      const onPageHide = () => {
        recordPageScroll();
        startEarlyAttachPoll(doc);
      };

      win.addEventListener("hashchange", onHashChange);
      win.addEventListener("scroll", recordPageScroll, { passive: true });
      win.addEventListener("pagehide", onPageHide);
      win.addEventListener("wheel", onUserScrollIntent, { passive: true });
      win.addEventListener("touchstart", onUserScrollIntent, { passive: true });

      syncCanvas();
      themeObserver.observe(document.documentElement, { attributeFilter: ["data-theme"] });
      if (doc.documentElement) {
        themeObserver.observe(doc.documentElement, { attributes: true });
      }
      doc.addEventListener("transitionend", onTransitionEnd);
      doc.addEventListener("click", onDocClick);
      doc.addEventListener("auxclick", onDocAuxClick);
      doc.addEventListener("mousedown", onDocMouseDown);
      doc.addEventListener("mouseup", onDocMouseUp);
      doc.addEventListener("keydown", onUserScrollIntent);
      doc.addEventListener("contextmenu", onDocContextMenu, { capture: true });

      // Restore saved scroll position (e.g. Back, Forward, Reload, or Preview/Source toggle).
      let startPostLoadFinalize: (() => void) | null = null;
      let observeBodyForRestore: (() => void) | null = null;

      if (scrollToRestore && (scrollToRestore.x > 0 || scrollToRestore.y > 0)) {
        isRestoringScrollRef.current = true;
        const applyTargetScroll = () => {
          try {
            win.scrollTo({
              left: scrollToRestore.x,
              top: scrollToRestore.y,
              behavior: "instant" as ScrollBehavior,
            });
          } catch {
            try {
              win.scrollTo(scrollToRestore.x, scrollToRestore.y);
            } catch {
              // ignore
            }
          }
        };
        const isAtTarget = () => {
          try {
            const curX = win.scrollX ?? doc.documentElement?.scrollLeft ?? 0;
            const curY = win.scrollY ?? doc.documentElement?.scrollTop ?? 0;
            return (
              Math.abs(curX - scrollToRestore.x) <= 2 &&
              Math.abs(curY - scrollToRestore.y) <= 2
            );
          } catch {
            return true;
          }
        };

        let raf1 = 0;
        let raf2 = 0;
        let timeoutId: number | null = null;
        let resizeObserver: ResizeObserver | null = null;
        let resizeObservedBody = false;

        const finishRestore = () => {
          isRestoringScrollRef.current = false;
          if (raf1) window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
          if (timeoutId !== null) window.clearTimeout(timeoutId);
          resizeObserver?.disconnect();
          raf1 = 0;
          raf2 = 0;
          timeoutId = null;
          resizeObserver = null;
          restoreCleanup = null;
        };
        restoreCleanup = finishRestore;

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(() => {
            if (!isRestoringScrollRef.current) return;
            applyTargetScroll();
            if ((doc.readyState === "complete" || phase === "load") && isAtTarget()) {
              finishRestore();
            }
          });
          if (doc.documentElement) resizeObserver.observe(doc.documentElement);
          if (doc.body) {
            resizeObservedBody = true;
            resizeObserver.observe(doc.body);
          }
        }

        observeBodyForRestore = () => {
          if (!isRestoringScrollRef.current) return;
          if (resizeObserver && !resizeObservedBody && doc.body) {
            resizeObservedBody = true;
            resizeObserver.observe(doc.body);
          }
          applyTargetScroll();
        };

        startPostLoadFinalize = () => {
          if (!isRestoringScrollRef.current) return;
          observeBodyForRestore?.();
          if (raf1) window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
          raf1 = window.requestAnimationFrame(() => {
            raf1 = 0;
            if (!isRestoringScrollRef.current) return;
            applyTargetScroll();
            raf2 = window.requestAnimationFrame(() => {
              raf2 = 0;
              if (!isRestoringScrollRef.current) return;
              applyTargetScroll();
              if (isAtTarget()) {
                finishRestore();
                return;
              }
              if (timeoutId !== null) window.clearTimeout(timeoutId);
              timeoutId = window.setTimeout(() => {
                if (isRestoringScrollRef.current) {
                  applyTargetScroll();
                  finishRestore();
                }
              }, 1500);
            });
          });
        };

        applyTargetScroll();
        if (phase === "load" || doc.readyState === "complete") {
          startPostLoadFinalize();
        }
      }

      const onDomContentLoaded = () => {
        syncCanvas();
        observeBodyForRestore?.();
      };
      if (doc.readyState === "loading") {
        doc.addEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
      }

      onLoadCompleteHookRef.current = () => {
        syncCanvas();
        startPostLoadFinalize?.();
      };

      detachIframeListenersRef.current = () => {
        cancelRestore();
        themeObserver.disconnect();
        try {
          win.removeEventListener("hashchange", onHashChange);
          win.removeEventListener("scroll", recordPageScroll);
          win.removeEventListener("pagehide", onPageHide);
          win.removeEventListener("wheel", onUserScrollIntent);
          win.removeEventListener("touchstart", onUserScrollIntent);
        } catch {
          // ignore
        }
        try {
          doc.removeEventListener("DOMContentLoaded", onDomContentLoaded);
          doc.removeEventListener("transitionend", onTransitionEnd);
          doc.removeEventListener("click", onDocClick);
          doc.removeEventListener("auxclick", onDocAuxClick);
          doc.removeEventListener("mousedown", onDocMouseDown);
          doc.removeEventListener("mouseup", onDocMouseUp);
          doc.removeEventListener("keydown", onUserScrollIntent);
          doc.removeEventListener("contextmenu", onDocContextMenu, { capture: true });
        } catch {
          // ignore
        }
      };

      return true;
    } catch {
      if (phase === "load") {
        stopEarlyAttachPoll();
        detachCurrentIframeListeners();
        pendingScrollRestoreRef.current = null;
        isRestoringScrollRef.current = false;
        resetPreviewCanvas(iframe);
      }
      return false;
    }
  };

  attachToIframeDocumentRef.current = attachToIframeDocument;

  const handleIframeLoad = () => {
    attachToIframeDocument("load");
  };

  const isWebUrl = kind === "web";
  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];

    if (ctxMenu.kind === "svg") {
      return [
        {
          type: "item",
          label: "Reload",
          icon: <RotateCw className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onReload,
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
              onSelect: () => onOpenExternal(filePath),
            },
        ...(onSendToRex
          ? [
              { type: "separator" as const },
              buildSendToRexPopupEntry({
                availableBlocks,
                targetRexBlock,
                hasTargetRexBlock,
                onSelectBlock: onSendToRex,
              }),
            ]
          : []),
      ];
    }

    const items: PopupMenuEntry[] = [];
    const hasLink = Boolean(ctxMenu.linkHref);
    const hasImg = Boolean(ctxMenu.imgSrc);

    if (hasLink) {
      if (onOpenInNewTab && isOpenableInNewTabUrl(ctxMenu.linkHref)) {
        items.push({
          type: "item",
          label: "Open Link in New Tab",
          icon: <ArrowUpRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => onOpenInNewTab(ctxMenu.linkHref),
        });
      }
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

    if (hasLink && hasImg) {
      items.push({ type: "separator" });
    }

    if (hasImg) {
      if (onOpenInNewTab && isOpenableInNewTabUrl(ctxMenu.imgSrc)) {
        items.push({
          type: "item",
          label: "Open Image in New Tab",
          icon: <ImageIcon className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => onOpenInNewTab(ctxMenu.imgSrc),
        });
      } else if (/^https?:\/\//i.test(ctxMenu.imgSrc)) {
        items.push({
          type: "item",
          label: "Open Image in Default Browser",
          icon: <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => onOpenExternal(ctxMenu.imgSrc),
        });
      }
      items.push({
        type: "item",
        label: "Copy Image Address",
        icon: <Link2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          void formatCopyableLink(ctxMenu.imgSrc).then((formatted) =>
            writeClipboardText(formatted).then((ok) => {
              if (ok) onNotify?.("Copied image address", "info");
            })
          );
        },
      });
    }

    if (hasLink || hasImg) {
      items.push({ type: "separator" });
    }

    items.push(
      {
        type: "item",
        label: "Back",
        icon: <ArrowLeft className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !canGoBack,
        onSelect: onBack,
      },
      {
        type: "item",
        label: "Forward",
        icon: <ArrowRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !canGoForward,
        onSelect: onForward,
      },
      {
        type: "item",
        label: "Reload",
        icon: <RotateCw className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: onReload,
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
      ...(!isWebUrl
        ? [
            {
              type: "item" as const,
              label: "View Source",
              icon: <Code2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
              onSelect: onViewSource,
            },
          ]
        : []),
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
            onSelect: () => onOpenExternal(isWebUrl ? webUrl : filePath),
          },
      ...(!isWebUrl && (onSendToRex || onSendSelectionToRex || onAddReviewComment)
        ? (() => {
            const hasSel = ctxMenu.selectedText.trim().length > 0;
            const anchor: SelectionAnchor = {
              host: host || "",
              path: filePath,
              rootPath,
              fileName,
              selectedText: ctxMenu.selectedText,
            };
            const tail: PopupMenuEntry[] = [{ type: "separator" }];
            if (hasSel && onAddReviewComment) {
              tail.push({
                type: "item",
                label: "Add Review Comment on Selection",
                icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
                onSelect: () => onAddReviewComment(anchor),
              });
            }
            if (hasSel && onSendSelectionToRex) {
              tail.push(
                buildSendToRexPopupEntry({
                  availableBlocks,
                  targetRexBlock,
                  hasTargetRexBlock,
                  label: "Send Selection to Rex",
                  onSelectBlock: (block) => onSendSelectionToRex(anchor, block),
                })
              );
            } else if (onSendToRex) {
              tail.push(
                buildSendToRexPopupEntry({
                  availableBlocks,
                  targetRexBlock,
                  hasTargetRexBlock,
                  onSelectBlock: onSendToRex,
                })
              );
            }
            return tail;
          })()
        : [])
    );

    return items;
  }, [
    ctxMenu,
    mac,
    checkerboard,
    canGoBack,
    canGoForward,
    onBack,
    onForward,
    onReload,
    onViewSource,
    onOpenInNewTab,
    onOpenExternal,
    host,
    rootPath,
    fileName,
    isWebUrl,
    webUrl,
    filePath,
    onDownloadRemote,
    onNotify,
    availableBlocks,
    targetRexBlock,
    hasTargetRexBlock,
    onSendToRex,
    onSendSelectionToRex,
    onAddReviewComment,
  ]);

  if (!hidden && kind !== "web" && viewMode === "source") {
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

  return (
    <div
      className={`h-full w-full relative overflow-hidden ${
        hidden ? "hidden" : ""
      } ${kind !== "svg" ? "bg-[var(--bg-base)]" : checkerboard ? "checkerboard-bg" : "bg-white"}`}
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
            key={`${reloadNonce}`}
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

      {pill && !hidden && onSendSelectionToRex && onAddReviewComment && (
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

      {ctxMenu && !hidden && (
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
