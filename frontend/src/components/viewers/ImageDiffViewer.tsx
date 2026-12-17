import { useCallback, useEffect, useRef, useState } from "react";
import {
  Columns2,
  Contrast,
  Grid2x2,
  Layers,
  Maximize2,
  Minus,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import type { GitDiffMode } from "../../types";
import { DiffBaseBar } from "./DiffBaseBar";

type ImageDiffLayout = "side-by-side" | "wipe" | "onion" | "difference";

interface ImageDiffViewerProps {
  name: string;
  baseUrl: string;
  workingUrl: string;
  originalExists: boolean;
  modifiedExists: boolean;
  mode: GitDiffMode;
  baseLabel: string;
  activeBaseRef: string;
  availableRefs?: string[];
  compareName?: string;
  oldRelPath?: string;
  reloadNonce: number;
  defaultCheckerboard: boolean;
  loading?: boolean;
  onChangeMode?: (mode: "working" | "staged" | "branch") => void;
  onChangeBaseRef?: (baseRef: string) => void;
  onRefresh?: () => void;
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

function withNonce(rawUrl: string, nonce: number): string {
  if (!rawUrl) return "";
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}v=${nonce}`;
}

export function ImageDiffViewer({
  name,
  baseUrl,
  workingUrl,
  originalExists,
  modifiedExists,
  mode,
  baseLabel,
  activeBaseRef,
  availableRefs = [],
  compareName,
  oldRelPath,
  reloadNonce,
  defaultCheckerboard,
  loading = false,
  onChangeMode,
  onChangeBaseRef,
  onRefresh,
}: ImageDiffViewerProps) {
  const [viewMode, setViewMode] = useState<ImageDiffLayout>("side-by-side");
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [checkerboard, setCheckerboard] = useState(defaultCheckerboard);
  const [wipePercent, setWipePercent] = useState(50);
  const [onionOpacity, setOnionOpacity] = useState(0.5);
  const [beforeDims, setBeforeDims] = useState<{ w: number; h: number } | null>(null);
  const [afterDims, setAfterDims] = useState<{ w: number; h: number } | null>(null);

  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingRef = useRef(false);
  const wipeBoxRef = useRef<HTMLDivElement | null>(null);
  const draggingWipeRef = useRef(false);

  const beforeSrc = originalExists && baseUrl ? withNonce(baseUrl, reloadNonce) : "";
  const afterSrc = modifiedExists && workingUrl ? withNonce(workingUrl, reloadNonce) : "";

  useEffect(() => {
    setBeforeDims(null);
    setAfterDims(null);
  }, [beforeSrc, afterSrc]);

  const syncScroll = useCallback((source: "left" | "right") => {
    if (syncingRef.current) return;
    const from = source === "left" ? leftScrollRef.current : rightScrollRef.current;
    const to = source === "left" ? rightScrollRef.current : leftScrollRef.current;
    if (!from || !to) return;
    syncingRef.current = true;
    to.scrollLeft = from.scrollLeft;
    to.scrollTop = from.scrollTop;
    window.requestAnimationFrame(() => {
      syncingRef.current = false;
    });
  }, []);

  const stepZoom = (dir: -1 | 1) => {
    setZoom((cur) => {
      const val = cur === "fit" ? 1 : cur;
      if (dir > 0) {
        return ZOOM_STEPS.find((s) => s > val + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      }
      for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
        if (ZOOM_STEPS[i] < val - 0.01) return ZOOM_STEPS[i];
      }
      return ZOOM_STEPS[0];
    });
  };

  const updateWipeFromClientX = (clientX: number) => {
    const box = wipeBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setWipePercent(Math.max(0, Math.min(100, pct)));
  };

  const imgStyleFor = (dims: { w: number; h: number } | null): React.CSSProperties => {
    if (zoom === "fit") {
      return { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" };
    }
    if (dims) {
      return {
        width: `${Math.round(dims.w * zoom)}px`,
        height: `${Math.round(dims.h * zoom)}px`,
        maxWidth: "none",
        maxHeight: "none",
      };
    }
    return { transform: `scale(${zoom})` };
  };

  const maxNatW = Math.max(beforeDims?.w ?? 0, afterDims?.w ?? 0);
  const maxNatH = Math.max(beforeDims?.h ?? 0, afterDims?.h ?? 0);
  const overlayStageStyle: React.CSSProperties =
    zoom === "fit"
      ? { maxWidth: "100%", maxHeight: "100%" }
      : maxNatW > 0 && maxNatH > 0
        ? { width: `${Math.round(maxNatW * zoom)}px`, height: `${Math.round(maxNatH * zoom)}px` }
        : {};

  const beforeHeader = `Before · ${compareName || baseLabel}`;
  const afterHeader = mode === "staged" ? "After · Staged" : "After · Working";

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)] overflow-hidden select-none">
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
            {/* Mode selector */}
            <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11.5px]">
              {(
                [
                  { id: "side-by-side", label: "Side-by-Side", icon: Columns2 },
                  { id: "wipe", label: "Wipe", icon: SlidersHorizontal },
                  { id: "onion", label: "Onion-Skin", icon: Layers },
                  { id: "difference", label: "Diff", icon: Contrast },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewMode(id)}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    viewMode === id
                      ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="h-4 w-px bg-[var(--border-subtle)]" />

            {/* Zoom + Grid controls */}
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => stepZoom(-1)}
                title="Zoom out"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Actual size (100%)"
                className="px-1.5 py-0.5 rounded text-xs font-mono text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
              </button>
              <button
                type="button"
                onClick={() => stepZoom(1)}
                title="Zoom in"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom("fit")}
                title="Fit to viewport"
                className={`p-1 rounded cursor-pointer ${
                  zoom === "fit"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCheckerboard((v) => !v)}
                title="Toggle checkerboard grid"
                className={`p-1 rounded cursor-pointer ${
                  checkerboard
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Grid2x2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        }
      />

      {/* Onion-skin opacity slider strip */}
      {viewMode === "onion" && (
        <div className="flex items-center justify-center gap-3 h-8 px-4 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] shrink-0">
          <span className="font-mono text-[#f87171]">Before (0%)</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(onionOpacity * 100)}
            onChange={(e) => setOnionOpacity(Number(e.target.value) / 100)}
            className="w-56 accent-[var(--accent)] cursor-pointer"
          />
          <span className="font-mono text-[#4ade80]">
            After ({Math.round(onionOpacity * 100)}%)
          </span>
        </div>
      )}

      {/* Main comparison canvas */}
      {viewMode === "side-by-side" ? (
        <div className="flex-1 min-h-0 grid grid-cols-2 divide-x divide-[var(--border-subtle)] overflow-hidden">
          {/* Before pane */}
          <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
            <div className="h-7 px-3 flex items-center justify-between bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-[11.5px] font-mono text-[var(--text-secondary)] shrink-0">
              <span className="flex items-center gap-1.5 truncate">
                <span className="w-2 h-2 rounded-full bg-[#f87171] shrink-0" />
                <span className="truncate">{beforeHeader}</span>
              </span>
              {beforeDims && (
                <span className="text-[var(--text-muted)] shrink-0">
                  {beforeDims.w}×{beforeDims.h}
                </span>
              )}
            </div>
            <div
              ref={leftScrollRef}
              onScroll={() => syncScroll("left")}
              className={`flex-1 min-h-0 overflow-auto ${
                checkerboard ? "checkerboard-bg" : "bg-[var(--bg-base)]"
              }`}
            >
              <div
                className={
                  zoom === "fit"
                    ? "w-full h-full flex items-center justify-center p-5"
                    : "min-w-full min-h-full w-max flex items-center justify-center p-5"
                }
              >
                {beforeSrc ? (
                  <img
                    src={beforeSrc}
                    alt={`Before ${name}`}
                    draggable={false}
                    onLoad={(e) =>
                      setBeforeDims({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                    }
                    style={imgStyleFor(beforeDims)}
                    className="block rounded border border-[var(--border-subtle)]"
                  />
                ) : (
                  <div className="px-4 py-3 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                    File did not exist in {compareName || baseLabel}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* After pane */}
          <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
            <div className="h-7 px-3 flex items-center justify-between bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-[11.5px] font-mono text-[var(--text-secondary)] shrink-0">
              <span className="flex items-center gap-1.5 truncate">
                <span className="w-2 h-2 rounded-full bg-[#4ade80] shrink-0" />
                <span className="truncate">{afterHeader}</span>
              </span>
              {afterDims && (
                <span className="text-[var(--text-muted)] shrink-0">
                  {afterDims.w}×{afterDims.h}
                </span>
              )}
            </div>
            <div
              ref={rightScrollRef}
              onScroll={() => syncScroll("right")}
              className={`flex-1 min-h-0 overflow-auto ${
                checkerboard ? "checkerboard-bg" : "bg-[var(--bg-base)]"
              }`}
            >
              <div
                className={
                  zoom === "fit"
                    ? "w-full h-full flex items-center justify-center p-5"
                    : "min-w-full min-h-full w-max flex items-center justify-center p-5"
                }
              >
                {afterSrc ? (
                  <img
                    src={afterSrc}
                    alt={`After ${name}`}
                    draggable={false}
                    onLoad={(e) =>
                      setAfterDims({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                    }
                    style={imgStyleFor(afterDims)}
                    className="block rounded border border-[var(--border-subtle)]"
                  />
                ) : (
                  <div className="px-4 py-3 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                    File deleted in working tree
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Wipe / Onion-Skin / Difference overlaid canvas */
        <div
          className={`flex-1 min-h-0 overflow-auto ${
            viewMode === "difference"
              ? "bg-black"
              : checkerboard
                ? "checkerboard-bg"
                : "bg-[var(--bg-base)]"
          }`}
        >
          <div
            className={
              zoom === "fit"
                ? "w-full h-full flex items-center justify-center p-6"
                : "min-w-full min-h-full w-max flex items-center justify-center p-6"
            }
          >
            {!beforeSrc || !afterSrc ? (
              <div className="px-4 py-3 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                {!beforeSrc
                  ? "New image — switch to Side-by-Side to inspect."
                  : "Deleted image — switch to Side-by-Side to inspect."}
              </div>
            ) : (
              <div
                ref={wipeBoxRef}
                onPointerDown={(e) => {
                  if (viewMode !== "wipe") return;
                  e.preventDefault();
                  draggingWipeRef.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateWipeFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (viewMode !== "wipe" || !draggingWipeRef.current) return;
                  updateWipeFromClientX(e.clientX);
                }}
                onPointerUp={(e) => {
                  if (!draggingWipeRef.current) return;
                  draggingWipeRef.current = false;
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                }}
                style={overlayStageStyle}
                className={`relative inline-block rounded border border-[var(--border-strong)] overflow-hidden ${
                  viewMode === "wipe" ? "cursor-ew-resize" : ""
                }`}
              >
                {/* Base / Before image establishes layout bounds */}
                <img
                  src={beforeSrc}
                  alt={`Before ${name}`}
                  draggable={false}
                  onLoad={(e) =>
                    setBeforeDims({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  style={imgStyleFor(beforeDims)}
                  className="block"
                />

                {/* Overlay / After image */}
                <img
                  src={afterSrc}
                  alt={`After ${name}`}
                  draggable={false}
                  onLoad={(e) =>
                    setAfterDims({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    clipPath:
                      viewMode === "wipe"
                        ? `inset(0 0 0 ${wipePercent}%)`
                        : undefined,
                    opacity: viewMode === "onion" ? onionOpacity : 1,
                    mixBlendMode: viewMode === "difference" ? "difference" : "normal",
                  }}
                />

                {/* Wipe handle & corner labels */}
                {viewMode === "wipe" && (
                  <>
                    <div
                      style={{ left: `${wipePercent}%` }}
                      className="absolute top-0 bottom-0 w-[2px] -ml-[1px] bg-[var(--accent)] shadow-[0_0_8px_rgba(0,0,0,0.65)] pointer-events-none"
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-[var(--bg-panel)] border-2 border-[var(--accent)] shadow-lg flex items-center justify-center text-[var(--accent-text)]">
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </div>
                    </div>
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/65 text-[#fca5a5] text-[11px] font-mono pointer-events-none">
                      Before
                    </span>
                    <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-black/65 text-[#86efac] text-[11px] font-mono pointer-events-none">
                      After
                    </span>
                  </>
                )}

                {viewMode === "difference" && (
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-white/80 text-[11px] font-mono pointer-events-none">
                    Pixel Difference (black = identical)
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
