import { useEffect, useRef, useState } from "react";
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
  onOpenExternal: () => void;
  onDownloadRemote?: () => void;
}

const SPEEDS = [0.5, 1, 1.25, 1.5, 2];

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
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
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [checkerboard, setCheckerboard] = useState(defaultCheckerboard);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const src = localUrl ? `${localUrl}?v=${reloadNonce}` : "";

  useEffect(() => {
    setDimensions(null);
    setDuration(null);
    setZoom("fit");
  }, [localUrl]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  if (kind === "image") {
    return (
      <div className="flex flex-col h-full w-full bg-[var(--bg-base)]">
        <div className="flex items-center justify-between h-10 px-3.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setZoom((z) => (z === "fit" ? 0.75 : Math.max(0.1, Number((z - 0.25).toFixed(2)))))}
              className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Zoom out"
            >
              <Minus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              className={`px-2 py-0.5 rounded text-[13px] font-mono cursor-pointer ${
                zoom === 1
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => (z === "fit" ? 1.25 : Math.min(8, Number((z + 0.25).toFixed(2)))))}
              className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Zoom in"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom("fit")}
              className={`p-1.5 rounded cursor-pointer ${
                zoom === "fit"
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
              title="Fit to viewport"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
            <div className="h-4 w-px bg-[var(--border-subtle)] mx-1" />
            <button
              type="button"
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
              {dimensions ? `${dimensions.w} × ${dimensions.h}  ·  ` : ""}
              {formatBytes(size)}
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
            ) : (
              <button
                type="button"
                onClick={onOpenExternal}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Open</span>
              </button>
            )}
          </div>
        </div>

        <div
          className={`flex-1 overflow-auto flex items-center justify-center p-6 ${
            checkerboard ? "checkerboard-bg" : "bg-[var(--bg-base)]"
          }`}
        >
          <img
            src={src}
            alt={name}
            onLoad={(e) => {
              const img = e.currentTarget;
              setDimensions({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            style={
              zoom === "fit"
                ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }
                : dimensions
                  ? { width: `${dimensions.w * zoom}px`, height: `${dimensions.h * zoom}px`, maxWidth: "none" }
                  : { transform: `scale(${zoom})` }
            }
            className="select-none rounded border border-[var(--border-subtle)]"
          />
        </div>
      </div>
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
              {dimensions || duration !== null ? "  ·  " : ""}
              {formatBytes(size)}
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
            ) : (
              <button
                type="button"
                onClick={onOpenExternal}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Open</span>
              </button>
            )}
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
        ) : (
          <button
            type="button"
            onClick={onOpenExternal}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <ExternalLink className="w-4 h-4" />
            <span>Open</span>
          </button>
        )}
      </div>

      <div className="flex-1 flex items-center justify-center p-8">
        <div className="w-full max-w-md rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-6 flex flex-col items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] flex items-center justify-center text-[#34d399]">
            <Music className="w-5 h-5" />
          </div>
          <div className="text-center space-y-1 max-w-full">
            <div className="text-sm font-medium text-[var(--text-heading)] truncate">{name}</div>
            <div className="text-xs font-mono text-[var(--text-muted)]">
              {duration !== null ? `${formatDuration(duration)}  ·  ` : ""}
              {formatBytes(size)}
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
