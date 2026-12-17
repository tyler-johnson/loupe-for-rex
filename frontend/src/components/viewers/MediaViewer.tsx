import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, ExternalLink, Grid2x2, Maximize2, Minus, Music, Plus } from "lucide-react";
import { formatBytes } from "../../lib/platform";

interface MediaViewerProps {
  kind: "image" | "video" | "audio";
  name: string;
  localUrl: string;
  size: number;
  reloadNonce: number;
  defaultCheckerboard: boolean;
  isRemote?: boolean;
  onOpenExternal?: () => void;
  onDownloadRemote?: () => void;
}

const SPEEDS = [0.5, 1, 1.25, 1.5, 2];

const ZOOM_STEPS = [
  0.05, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16,
];
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];
const VIEWPORT_PADDING = 24;

function stepZoomIn(current: number): number {
  const threshold = current * 1.08;
  for (const step of ZOOM_STEPS) {
    if (step > threshold) return step;
  }
  return MAX_ZOOM;
}

function stepZoomOut(current: number): number {
  const threshold = current / 1.08;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < threshold) return ZOOM_STEPS[i];
  }
  return Math.min(MIN_ZOOM, current);
}

function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function isModalOverlayOpen(): boolean {
  return document.querySelector(".fixed.inset-0.z-50") !== null;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

interface ZoomAnchor {
  natX: number;
  natY: number;
  viewX: number;
  viewY: number;
}

interface PanState {
  pointerId: number;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
}

function ImageViewer({
  name,
  localUrl,
  size,
  reloadNonce,
  defaultCheckerboard,
  isRemote,
  onOpenExternal,
  onDownloadRemote,
}: Omit<MediaViewerProps, "kind">) {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [checkerboard, setCheckerboard] = useState(defaultCheckerboard);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number } | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [ctrlHeld, setCtrlHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const pendingAnchorRef = useRef<ZoomAnchor | null>(null);
  const panStateRef = useRef<PanState | null>(null);
  const pendingPanScrollRef = useRef<{ left: number; top: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const spaceHeldRef = useRef(false);
  const ctrlHeldRef = useRef(false);
  const latestZoomRef = useRef<number | "fit">("fit");

  const updateCtrlHeld = useCallback((next: boolean) => {
    if (ctrlHeldRef.current !== next) {
      ctrlHeldRef.current = next;
      setCtrlHeld(next);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
    };
  }, []);

  const src = localUrl ? `${localUrl}?v=${reloadNonce}` : "";

  useEffect(() => {
    setDimensions(null);
    setZoom("fit");
    latestZoomRef.current = "fit";
    pendingAnchorRef.current = null;
  }, [localUrl]);

  useEffect(() => {
    latestZoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const updateSize = () => {
      setViewportSize({ w: vp.clientWidth, h: vp.clientHeight });
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(vp);
    return () => observer.disconnect();
  }, []);

  const fitZoom =
    dimensions &&
    dimensions.w > 0 &&
    dimensions.h > 0 &&
    viewportSize &&
    viewportSize.w > 0 &&
    viewportSize.h > 0
      ? Math.min(
          1,
          Math.max(1, viewportSize.w - VIEWPORT_PADDING * 2 - 2) / dimensions.w,
          Math.max(1, viewportSize.h - VIEWPORT_PADDING * 2 - 2) / dimensions.h,
        )
      : null;

  const getEffectiveZoom = useCallback((): number => {
    const current = latestZoomRef.current;
    if (current !== "fit") return current;
    const img = imgRef.current;
    if (img && dimensions && dimensions.w > 0 && img.clientWidth > 0) {
      return img.clientWidth / dimensions.w;
    }
    if (fitZoom !== null) return fitZoom;
    return 1;
  }, [dimensions, fitZoom]);

  const zoomTo = useCallback(
    (next: number | "fit", clientPoint?: { x: number; y: number }) => {
      if (next === "fit") {
        pendingAnchorRef.current = null;
        latestZoomRef.current = "fit";
        setZoom("fit");
        return;
      }

      if (latestZoomRef.current !== "fit" && Math.abs(next - latestZoomRef.current) < 1e-6) {
        return;
      }

      const vp = viewportRef.current;
      const img = imgRef.current;
      if (vp && img && dimensions && dimensions.w > 0 && dimensions.h > 0) {
        const vpRect = vp.getBoundingClientRect();
        const imgRect = img.getBoundingClientRect();
        const renderedScale = img.clientWidth > 0 ? img.clientWidth / dimensions.w : getEffectiveZoom();
        if (renderedScale > 0) {
          const viewX = clientPoint ? clientPoint.x - vpRect.left : vp.clientWidth / 2;
          const viewY = clientPoint ? clientPoint.y - vpRect.top : vp.clientHeight / 2;
          const imgContentLeft = imgRect.left + img.clientLeft;
          const imgContentTop = imgRect.top + img.clientTop;
          const natX = (vpRect.left + viewX - imgContentLeft) / renderedScale;
          const natY = (vpRect.top + viewY - imgContentTop) / renderedScale;
          pendingAnchorRef.current = { natX, natY, viewX, viewY };
        }
      }

      latestZoomRef.current = next;
      setZoom(next);
    },
    [dimensions, getEffectiveZoom],
  );

  const zoomIn = useCallback(
    (clientPoint?: { x: number; y: number }) => {
      zoomTo(stepZoomIn(getEffectiveZoom()), clientPoint);
    },
    [getEffectiveZoom, zoomTo],
  );

  const zoomOut = useCallback(
    (clientPoint?: { x: number; y: number }) => {
      zoomTo(stepZoomOut(getEffectiveZoom()), clientPoint);
    },
    [getEffectiveZoom, zoomTo],
  );

  const handlersRef = useRef({ getEffectiveZoom, zoomIn, zoomOut, zoomTo });
  handlersRef.current = { getEffectiveZoom, zoomIn, zoomOut, zoomTo };

  // Restore scroll position around the focal point immediately after zoom changes.
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    const img = imgRef.current;
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (!vp) return;
    if (zoom === "fit") {
      vp.scrollLeft = 0;
      vp.scrollTop = 0;
      return;
    }
    if (!anchor || !img || !dimensions || dimensions.w <= 0) return;
    const vpRect = vp.getBoundingClientRect();
    const imgRect = img.getBoundingClientRect();
    const newScale = img.clientWidth > 0 ? img.clientWidth / dimensions.w : zoom;
    const imgScrollLeft = imgRect.left + img.clientLeft - vpRect.left + vp.scrollLeft;
    const imgScrollTop = imgRect.top + img.clientTop - vpRect.top + vp.scrollTop;
    vp.scrollLeft = imgScrollLeft + anchor.natX * newScale - anchor.viewX;
    vp.scrollTop = imgScrollTop + anchor.natY * newScale - anchor.viewY;
  }, [zoom, dimensions]);

  // Track modifier keys (Space for pan, Ctrl for zoom-out) and image zoom shortcuts.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      updateCtrlHeld(e.ctrlKey);

      if (isModalOverlayOpen() || isTextInputElement(e.target) || isTextInputElement(document.activeElement)) {
        return;
      }

      if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          setSpaceHeld(true);
        }
        return;
      }

      if (e.altKey) return;

      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        handlersRef.current.zoomIn();
      } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        handlersRef.current.zoomOut();
      } else if (e.key === "0" || e.code === "Numpad0") {
        e.preventDefault();
        handlersRef.current.zoomTo("fit");
      } else if (e.key === "1" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        handlersRef.current.zoomTo(1);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      updateCtrlHeld(e.ctrlKey);
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        setSpaceHeld(false);
      }
    };

    const handleBlur = () => {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
      updateCtrlHeld(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [updateCtrlHeld]);

  // Support Ctrl + scroll wheel and trackpad pinch zooming anchored at the cursor.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const point = { x: e.clientX, y: e.clientY };
      if (Math.abs(e.deltaY) < 40) {
        const current = handlersRef.current.getEffectiveZoom();
        const factor = Math.exp(-e.deltaY * 0.01);
        const minAllowed = Math.min(MIN_ZOOM, current);
        const next = Math.min(MAX_ZOOM, Math.max(minAllowed, current * factor));
        handlersRef.current.zoomTo(next, point);
      } else if (e.deltaY < 0) {
        handlersRef.current.zoomIn(point);
      } else if (e.deltaY > 0) {
        handlersRef.current.zoomOut(point);
      }
    };
    vp.addEventListener("wheel", handleWheel, { passive: false });
    return () => vp.removeEventListener("wheel", handleWheel);
  }, []);

  const flushPanScroll = useCallback(() => {
    panRafRef.current = null;
    const pending = pendingPanScrollRef.current;
    const vp = viewportRef.current;
    if (!pending || !vp) return;
    pendingPanScrollRef.current = null;
    vp.scrollLeft = pending.left;
    vp.scrollTop = pending.top;
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const vp = viewportRef.current;
    if (!vp) return;
    updateCtrlHeld(e.ctrlKey);

    // Ignore clicks on native scrollbars so scrollbar dragging works normally.
    const rect = vp.getBoundingClientRect();
    if (e.clientX >= rect.left + vp.clientWidth || e.clientY >= rect.top + vp.clientHeight) {
      return;
    }

    // Space + left-drag or middle-mouse drag pans the viewport.
    if (e.button === 1 || (e.button === 0 && spaceHeldRef.current)) {
      e.preventDefault();
      vp.setPointerCapture(e.pointerId);
      panStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: vp.scrollLeft,
        startScrollTop: vp.scrollTop,
      };
      setIsPanning(true);
      return;
    }

    // Left-click magnifies in, Ctrl + left-click zooms out around cursor.
    if (e.button === 0) {
      e.preventDefault();
      const point = { x: e.clientX, y: e.clientY };
      if (e.ctrlKey) {
        zoomOut(point);
      } else {
        zoomIn(point);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan) {
      updateCtrlHeld(e.ctrlKey);
      return;
    }
    if (pan.pointerId !== e.pointerId) return;
    pendingPanScrollRef.current = {
      left: pan.startScrollLeft - (e.clientX - pan.startX),
      top: pan.startScrollTop - (e.clientY - pan.startY),
    };
    if (panRafRef.current === null) {
      panRafRef.current = requestAnimationFrame(flushPanScroll);
    }
  };

  const endPan = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    flushPanScroll();
    const vp = viewportRef.current;
    if (vp && vp.hasPointerCapture(e.pointerId)) {
      vp.releasePointerCapture(e.pointerId);
    }
    panStateRef.current = null;
    setIsPanning(false);
    updateCtrlHeld(e.ctrlKey);
  };

  const cursorClass = isPanning
    ? "cursor-grabbing"
    : spaceHeld
      ? "cursor-grab"
      : ctrlHeld
        ? "cursor-zoom-out"
        : "cursor-zoom-in";

  const zoomLabel =
    zoom === "fit"
      ? fitZoom !== null
        ? `Fit (${Math.round(fitZoom * 100)}%)`
        : "Fit"
      : `${Math.round(zoom * 100)}%`;

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
      <div className="flex items-center justify-between h-10 px-3.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => zoomOut()}
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Zoom out (-)"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => zoomTo(1)}
            className={`px-2 py-0.5 rounded text-[13px] font-mono cursor-pointer ${
              zoom === 1
                ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
            }`}
            title="Actual size (100%)"
          >
            {zoomLabel}
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => zoomIn()}
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="Zoom in (+)"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => zoomTo("fit")}
            className={`p-1.5 rounded cursor-pointer ${
              zoom === "fit"
                ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
            }`}
            title="Fit to viewport (0)"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <div className="h-4 w-px bg-[var(--border-subtle)] mx-1" />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setCheckerboard((v) => !v)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] cursor-pointer ${
              checkerboard
                ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
            }`}
            title="Toggle checkerboard background"
          >
            <Grid2x2 className="w-4 h-4" />
            <span>Grid</span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs font-mono text-[var(--text-muted)]">
            {dimensions ? `${dimensions.w} × ${dimensions.h}` : ""}
            {dimensions && size > 0 ? "  ·  " : ""}
            {size > 0 ? formatBytes(size) : ""}
          </span>
          {isRemote && onDownloadRemote ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onDownloadRemote}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download</span>
            </button>
          ) : onOpenExternal ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onOpenExternal}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Open</span>
            </button>
          ) : null}
        </div>
      </div>

      <div
        className={`flex-1 min-h-0 relative overflow-hidden ${
          checkerboard ? "checkerboard-bg" : "bg-[var(--bg-base)]"
        }`}
      >
        <div
          ref={viewportRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          onPointerEnter={(e) => updateCtrlHeld(e.ctrlKey)}
          onContextMenu={(e) => {
            if (e.ctrlKey) e.preventDefault();
          }}
          style={{ contain: "layout style paint", willChange: "scroll-position" }}
          className={`w-full h-full overflow-auto relative select-none ${cursorClass}`}
        >
          <div
            className={
              zoom === "fit"
                ? "w-full h-full flex items-center justify-center p-6"
                : "min-w-full min-h-full w-max flex items-center justify-center p-6"
            }
          >
            <img
              ref={imgRef}
              src={src}
              alt={name}
              draggable={false}
              decoding="async"
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setDimensions({ w: img.naturalWidth, h: img.naturalHeight });
                }
              }}
              style={
                zoom === "fit"
                  ? {
                      maxWidth: "100%",
                      maxHeight: "100%",
                      objectFit: "contain",
                      transform: "translateZ(0)",
                    }
                  : dimensions
                    ? {
                        width: `${dimensions.w * zoom}px`,
                        height: `${dimensions.h * zoom}px`,
                        maxWidth: "none",
                        maxHeight: "none",
                        transform: "translateZ(0)",
                      }
                    : { transform: `scale(${zoom}) translateZ(0)` }
              }
              className={`block shrink-0 select-none rounded border border-[var(--border-subtle)] ${
                zoom === "fit" ? "box-border" : "box-content"
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function MediaViewer({
  kind,
  name,
  localUrl,
  size,
  reloadNonce,
  defaultCheckerboard,
  isRemote,
  onOpenExternal,
  onDownloadRemote,
}: MediaViewerProps) {
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const src = localUrl ? `${localUrl}?v=${reloadNonce}` : "";

  useEffect(() => {
    setDimensions(null);
    setDuration(null);
  }, [localUrl]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  if (kind === "image") {
    return (
      <ImageViewer
        name={name}
        localUrl={localUrl}
        size={size}
        reloadNonce={reloadNonce}
        defaultCheckerboard={defaultCheckerboard}
        isRemote={isRemote}
        onOpenExternal={onOpenExternal}
        onDownloadRemote={onDownloadRemote}
      />
    );
  }

  if (kind === "video") {
    return (
      <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
        <div className="flex items-center justify-between h-10 px-3.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0">
          <div className="flex items-center gap-1">
            <span className="text-xs text-[var(--text-muted)] mr-1">Speed</span>
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setPlaybackRate(s)}
                className={`px-2 py-0.5 rounded text-xs font-mono cursor-pointer ${
                  playbackRate === s
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {s}×
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs font-mono text-[var(--text-muted)]">
              {dimensions ? `${dimensions.w} × ${dimensions.h}` : ""}
              {dimensions && duration !== null ? "  ·  " : ""}
              {duration !== null ? formatDuration(duration) : ""}
              {(dimensions || duration !== null) && size > 0 ? "  ·  " : ""}
              {size > 0 ? formatBytes(size) : ""}
            </span>
            {isRemote && onDownloadRemote ? (
              <button
                type="button"
                onClick={onDownloadRemote}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download</span>
              </button>
            ) : onOpenExternal ? (
              <button
                type="button"
                onClick={onOpenExternal}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Open</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center p-6 bg-[var(--bg-base)] overflow-hidden">
          <video
            ref={videoRef}
            key={src}
            src={src}
            controls
            preload="metadata"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              v.playbackRate = playbackRate;
              setDimensions({ w: v.videoWidth, h: v.videoHeight });
              setDuration(v.duration);
            }}
            className="max-w-full max-h-full rounded border border-[var(--border-subtle)] bg-black outline-none"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
      <div className="flex items-center justify-between h-10 px-3.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center gap-1">
          <span className="text-xs text-[var(--text-muted)] mr-1">Speed</span>
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setPlaybackRate(s)}
              className={`px-2 py-0.5 rounded text-xs font-mono cursor-pointer ${
                playbackRate === s
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {s}×
            </button>
          ))}
        </div>
        {isRemote && onDownloadRemote ? (
          <button
            type="button"
            onClick={onDownloadRemote}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Download</span>
          </button>
        ) : onOpenExternal ? (
          <button
            type="button"
            onClick={onOpenExternal}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <ExternalLink className="w-4 h-4" />
            <span>Open</span>
          </button>
        ) : null}
      </div>

      <div className="flex-1 flex items-center justify-center p-8">
        <div className="w-full max-w-md rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-6 flex flex-col items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] flex items-center justify-center text-[#34d399]">
            <Music className="w-5 h-5" />
          </div>
          <div className="text-center space-y-1 max-w-full">
            <div className="text-sm font-medium text-[var(--text-heading)] truncate">{name}</div>
            <div className="text-xs font-mono text-[var(--text-muted)]">
              {duration !== null ? formatDuration(duration) : ""}
              {duration !== null && size > 0 ? "  ·  " : ""}
              {size > 0 ? formatBytes(size) : ""}
            </div>
          </div>
          <audio
            ref={audioRef}
            key={src}
            src={src}
            controls
            preload="metadata"
            onLoadedMetadata={(e) => {
              e.currentTarget.playbackRate = playbackRate;
              setDuration(e.currentTarget.duration);
            }}
            className="w-full"
          />
        </div>
      </div>
    </div>
  );
}
