import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Globe,
  RotateCw,
  Scissors,
  Server,
  TextSelect,
} from "lucide-react";
import { hasInputSelection, runInputEditAction } from "../lib/editActions";
import { isMacOS } from "../lib/platform";
import { MenuPopup, type PopupMenuEntry } from "./MenuPopup";

interface BrowserBarProps {
  displayUrl: string;
  isWebUrl: boolean;
  isRemoteUrl: boolean;
  isNewTab: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  canReload: boolean;
  canDownloadRemote: boolean;
  osName: string;
  navError: string | null;
  focusNonce?: number;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onNavigateAddress: (rawInput: string) => void;
  onClearNavError: () => void;
  onOpenExternal: () => void;
  onDownloadRemote?: () => void;
}

interface AddressContextMenuState {
  x: number;
  y: number;
  input: HTMLInputElement;
  hasSelection: boolean;
}

export function BrowserBar({
  displayUrl,
  isWebUrl,
  isRemoteUrl,
  isNewTab,
  canGoBack,
  canGoForward,
  canReload,
  canDownloadRemote,
  osName,
  navError,
  focusNonce,
  onBack,
  onForward,
  onReload,
  onNavigateAddress,
  onClearNavError,
  onOpenExternal,
  onDownloadRemote,
}: BrowserBarProps) {
  const [addressInput, setAddressInput] = useState(displayUrl);
  const [addressFocused, setAddressFocused] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<AddressContextMenuState | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastFocusNonceRef = useRef<number | undefined>(undefined);

  const mac = isMacOS(osName);

  useEffect(() => {
    if (!addressFocused) {
      setAddressInput(displayUrl);
    }
  }, [displayUrl, addressFocused]);

  useEffect(() => {
    if (!focusNonce || focusNonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusNonce;
    const el = inputRef.current;
    if (!el) return;
    window.requestAnimationFrame(() => {
      el.focus();
      el.select();
    });
  }, [focusNonce]);

  const addressMenuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];
    const target = ctxMenu.input;
    return [
      {
        type: "item",
        label: "Cut",
        shortcut: mac ? "⌘X" : "Ctrl+X",
        icon: <Scissors className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.hasSelection,
        onSelect: () => {
          void runInputEditAction(target, "edit.cut");
        },
      },
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.hasSelection,
        onSelect: () => {
          void runInputEditAction(target, "edit.copy");
        },
      },
      {
        type: "item",
        label: "Paste",
        shortcut: mac ? "⌘V" : "Ctrl+V",
        icon: <ClipboardPaste className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          void runInputEditAction(target, "edit.paste");
        },
      },
      { type: "separator" },
      {
        type: "item",
        label: "Select All",
        shortcut: mac ? "⌘A" : "Ctrl+A",
        icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          void runInputEditAction(target, "edit.select-all");
        },
      },
    ];
  }, [ctxMenu, mac]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = addressInput.trim();
    if (!raw) {
      setAddressInput(displayUrl);
      return;
    }
    inputRef.current?.blur();
    onNavigateAddress(raw);
  };

  return (
    <div className="shrink-0">
      <div className="flex items-center justify-between h-10 px-2.5 bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] gap-2">
        {/* Browser navigation buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={onBack}
            title={mac ? "Back (⌘[)" : "Back (Alt+←)"}
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={onForward}
            title={mac ? "Forward (⌘])" : "Forward (Alt+→)"}
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canReload}
            onClick={onReload}
            title="Reload"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
          >
            <RotateCw className="w-4 h-4" />
          </button>
        </div>

        {/* Clean address bar */}
        <form onSubmit={handleSubmit} className="flex-1 min-w-0">
          <div
            className={`flex items-center gap-2 h-7 px-2.5 rounded-md bg-[var(--bg-base)] border transition-colors ${
              navError
                ? "border-[#ef4444]"
                : addressFocused
                  ? "border-[var(--accent)]"
                  : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
            }`}
          >
            {isWebUrl || isNewTab ? (
              <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : isRemoteUrl ? (
              <Server className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : (
              <FileCode className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            )}
            <input
              ref={inputRef}
              type="text"
              value={addressFocused ? addressInput : displayUrl}
              placeholder="Enter a file path, file://, rex://, or https:// URL"
              onFocus={(e) => {
                setAddressFocused(true);
                setAddressInput(displayUrl);
                e.currentTarget.select();
              }}
              onBlur={() => {
                setAddressFocused(false);
                setAddressInput(displayUrl);
                if (navError) onClearNavError();
              }}
              onChange={(e) => {
                setAddressInput(e.target.value);
                if (navError) onClearNavError();
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setAddressInput(displayUrl);
                  if (navError) onClearNavError();
                  e.currentTarget.blur();
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtxMenu({
                  x: e.clientX,
                  y: e.clientY,
                  input: e.currentTarget,
                  hasSelection: hasInputSelection(e.currentTarget),
                });
              }}
              title={navError || displayUrl || "Enter a file path or URL"}
              className="w-full bg-transparent font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none truncate"
            />
          </div>
        </form>

        {/* Open in default app/browser (or Download Locally for remote files) */}
        {!isNewTab &&
          (canDownloadRemote && onDownloadRemote ? (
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
              onClick={onOpenExternal}
              title={isWebUrl ? "Open in Default Browser" : "Open in Default App"}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
            >
              <ExternalLink className="w-4 h-4" />
              <span className="hidden sm:inline">Open</span>
            </button>
          ))}
      </div>

      {navError && (
        <div className="px-3.5 py-1 bg-[#2c161b] border-b border-[#5c2631] text-xs text-[#fca5a5]">
          {navError}
        </div>
      )}

      {ctxMenu && (
        <MenuPopup
          x={ctxMenu.x}
          y={ctxMenu.y}
          width={220}
          entries={addressMenuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
