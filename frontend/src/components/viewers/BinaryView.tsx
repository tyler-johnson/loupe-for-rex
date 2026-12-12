import { Download, ExternalLink, FileWarning, FolderOpen } from "lucide-react";
import { formatBytes } from "../../lib/platform";

interface BinaryViewProps {
  name: string;
  path: string;
  size: number;
  isTooLarge: boolean;
  isRemote?: boolean;
  fileManagerLabel: string;
  onReveal: () => void;
  onOpenDefault: () => void;
  onDownloadRemote?: () => void;
}

export function BinaryView({
  name,
  path,
  size,
  isTooLarge,
  isRemote,
  fileManagerLabel,
  onReveal,
  onOpenDefault,
  onDownloadRemote,
}: BinaryViewProps) {
  return (
    <div className="flex items-center justify-center h-full w-full bg-[var(--bg-base)] p-8">
      <div className="max-w-md w-full rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-6 text-center space-y-4">
        <div className="mx-auto w-11 h-11 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] flex items-center justify-center text-[var(--text-secondary)]">
          <FileWarning className="w-5 h-5" />
        </div>

        <div className="space-y-1.5">
          <div className="text-[15px] font-medium text-[var(--text-heading)] break-all">{name}</div>
          <div className="text-[13.5px] text-[var(--text-secondary)]">
            {isTooLarge
              ? `File is too large for inline text editing (${formatBytes(size)}).`
              : `Binary file (${formatBytes(size)}) cannot be displayed as text.`}
          </div>
          <div className="text-xs font-mono text-[var(--text-muted)] break-all pt-1">{path}</div>
        </div>

        <div className="flex items-center justify-center gap-2.5 pt-2">
          {isRemote ? (
            <button
              type="button"
              onClick={onDownloadRemote}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded bg-[var(--accent)] text-[13px] text-white hover:brightness-110 transition-all cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download Locally...</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onReveal}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
                <span>{fileManagerLabel}</span>
              </button>
              <button
                type="button"
                onClick={onOpenDefault}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded bg-[var(--accent)] text-[13px] text-white hover:brightness-110 transition-all cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Open with Default App</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
