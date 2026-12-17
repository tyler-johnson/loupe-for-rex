import { useRef, useState } from "react";
import {
  ArrowLeftRight,
  Code2,
  Columns2,
  Grid2x2,
  SlidersHorizontal,
} from "lucide-react";
import type { GitDiffMode } from "../../types";
import { DiffBaseBar } from "./DiffBaseBar";

type HtmlDiffLayout = "side-by-side" | "wipe" | "toggle";

interface HtmlDiffViewerProps {
  kind: "html" | "svg";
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
  onSwitchToSourceDiff?: () => void;
}

function withNonce(rawUrl: string, nonce: number): string {
  if (!rawUrl) return "";
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}v=${nonce}`;
}

export function HtmlDiffViewer({
  kind,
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
  onSwitchToSourceDiff,
}: HtmlDiffViewerProps) {
  const [layout, setLayout] = useState<HtmlDiffLayout>("side-by-side");
  const [activeToggleSide, setActiveToggleSide] = useState<"before" | "after">("after");
  const [wipePercent, setWipePercent] = useState(50);
  const [draggingWipe, setDraggingWipe] = useState(false);
  const [checkerboard, setCheckerboard] = useState(kind === "svg" && defaultCheckerboard);
  const wipeContainerRef = useRef<HTMLDivElement | null>(null);

  const beforeSrc = originalExists && baseUrl ? withNonce(baseUrl, reloadNonce) : "";
  const afterSrc = modifiedExists && workingUrl ? withNonce(workingUrl, reloadNonce) : "";

  const updateWipe = (clientX: number) => {
    const box = wipeContainerRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setWipePercent(Math.max(2, Math.min(98, pct)));
  };

  const renderSurface = (src: string, label: string, missingMsg: string) => {
    if (!src) {
      return (
        <div className="w-full h-full flex items-center justify-center p-6 bg-[var(--bg-base)]">
          <div className="px-4 py-3 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
            {missingMsg}
          </div>
        </div>
      );
    }
    if (kind === "svg") {
      return (
        <div
          className={`w-full h-full flex items-center justify-center p-6 overflow-auto ${
            checkerboard ? "checkerboard-bg" : "bg-white"
          }`}
        >
          <img src={src} alt={label} className="max-w-full max-h-full object-contain" />
        </div>
      );
    }
    return (
      <iframe
        src={src}
        title={label}
        sandbox="allow-scripts allow-same-origin allow-forms"
        className="w-full h-full border-0 bg-white"
      />
    );
  };

  const beforeHeader = `Before · ${compareName || baseLabel}`;
  const afterHeader = mode === "staged" ? "After · Staged" : "After · Working";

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
            <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11.5px]">
              {(
                [
                  { id: "side-by-side", label: "Side-by-Side", icon: Columns2 },
                  { id: "wipe", label: "Wipe", icon: SlidersHorizontal },
                  { id: "toggle", label: "A / B", icon: ArrowLeftRight },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLayout(id)}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    layout === id
                      ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {layout === "toggle" && (
              <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setActiveToggleSide("before")}
                  className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                    activeToggleSide === "before"
                      ? "bg-[#ef4444]/20 text-[#f87171] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                  }`}
                >
                  Before
                </button>
                <button
                  type="button"
                  onClick={() => setActiveToggleSide("after")}
                  className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                    activeToggleSide === "after"
                      ? "bg-[#22c55e]/20 text-[#4ade80] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                  }`}
                >
                  After
                </button>
              </div>
            )}

            {kind === "svg" && (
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
            )}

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

      {layout === "side-by-side" ? (
        <div className="flex-1 min-h-0 grid grid-cols-2 divide-x divide-[var(--border-subtle)] overflow-hidden">
          <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
            <div className="h-7 px-3 flex items-center gap-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-[11.5px] font-mono text-[var(--text-secondary)] shrink-0 select-none">
              <span className="w-2 h-2 rounded-full bg-[#f87171] shrink-0" />
              <span className="truncate">{beforeHeader}</span>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              {renderSurface(
                beforeSrc,
                `Before ${name}`,
                `File did not exist in ${compareName || baseLabel}`
              )}
            </div>
          </div>

          <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
            <div className="h-7 px-3 flex items-center gap-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-[11.5px] font-mono text-[var(--text-secondary)] shrink-0 select-none">
              <span className="w-2 h-2 rounded-full bg-[#4ade80] shrink-0" />
              <span className="truncate">{afterHeader}</span>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              {renderSurface(afterSrc, `After ${name}`, "File deleted in working tree")}
            </div>
          </div>
        </div>
      ) : layout === "wipe" ? (
        <div ref={wipeContainerRef} className="flex-1 min-h-0 relative overflow-hidden">
          {/* Bottom layer: Before */}
          <div className="absolute inset-0">
            {renderSurface(
              beforeSrc,
              `Before ${name}`,
              `File did not exist in ${compareName || baseLabel}`
            )}
          </div>

          {/* Top layer: After clipped to the right of wipePercent */}
          <div
            style={{ clipPath: `inset(0 0 0 ${wipePercent}%)` }}
            className="absolute inset-0"
          >
            {renderSurface(afterSrc, `After ${name}`, "File deleted in working tree")}
          </div>

          {/* Transparent shield during drag so iframes never swallow pointer events */}
          {draggingWipe && (
            <div
              onPointerMove={(e) => updateWipe(e.clientX)}
              onPointerUp={() => setDraggingWipe(false)}
              className="fixed inset-0 z-40 cursor-ew-resize"
            />
          )}

          {/* Draggable divider bar */}
          <div
            style={{ left: `${wipePercent}%` }}
            onPointerDown={(e) => {
              e.preventDefault();
              setDraggingWipe(true);
              updateWipe(e.clientX);
            }}
            className="absolute top-0 bottom-0 w-4 -ml-2 z-30 cursor-ew-resize flex items-center justify-center group"
          >
            <div className="w-[2px] h-full bg-[var(--accent)] shadow-[0_0_8px_rgba(0,0,0,0.55)]" />
            <div className="absolute top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-[var(--bg-panel)] border-2 border-[var(--accent)] shadow-lg flex items-center justify-center text-[var(--accent-text)] group-hover:scale-105 transition-transform">
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </div>
          </div>

          <span className="absolute top-2.5 left-3 z-20 px-2 py-0.5 rounded bg-black/70 text-[#fca5a5] text-[11px] font-mono pointer-events-none">
            {beforeHeader}
          </span>
          <span className="absolute top-2.5 right-3 z-20 px-2 py-0.5 rounded bg-black/70 text-[#86efac] text-[11px] font-mono pointer-events-none">
            {afterHeader}
          </span>
        </div>
      ) : (
        /* Instant A / B toggle keeping both frames mounted so switching has zero reload flash */
        <div className="flex-1 min-h-0 relative overflow-hidden">
          <div
            className={`absolute inset-0 ${
              activeToggleSide === "before" ? "z-10 visible" : "z-0 invisible pointer-events-none"
            }`}
          >
            {renderSurface(
              beforeSrc,
              `Before ${name}`,
              `File did not exist in ${compareName || baseLabel}`
            )}
          </div>
          <div
            className={`absolute inset-0 ${
              activeToggleSide === "after" ? "z-10 visible" : "z-0 invisible pointer-events-none"
            }`}
          >
            {renderSurface(afterSrc, `After ${name}`, "File deleted in working tree")}
          </div>
        </div>
      )}
    </div>
  );
}
