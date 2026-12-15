import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { QuickOpenItem } from "../../bindings/loupe-for-rex/models";
import { SearchFiles } from "../../bindings/loupe-for-rex/fileservice";
import { FileIcon } from "../lib/fileIcons";

interface QuickOpenModalProps {
  open: boolean;
  rootPaths: string[];
  showIgnored: boolean;
  onClose: () => void;
  onSelect: (filePath: string, rootPath: string) => void;
}

export function QuickOpenModal({ open, rootPaths, showIgnored, onClose, onSelect }: QuickOpenModalProps) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<QuickOpenItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const rootPathsKey = rootPaths.join("\0");
  const rootPathsRef = useRef(rootPaths);
  rootPathsRef.current = rootPaths;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);

    const delay = query === "" ? 0 : 20;
    const timer = setTimeout(() => {
      SearchFiles(rootPathsRef.current, query, showIgnored, 60)
        .then((res) => {
          if (cancelled) return;
          setItems(res ?? []);
          setSelectedIndex(0);
          setLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          setItems([]);
          setLoading(false);
        });
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, rootPathsKey, showIgnored]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (items.length > 0 ? (i + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => (items.length > 0 ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[selectedIndex]) {
      e.preventDefault();
      const item = items[selectedIndex];
      onSelect(item.path, item.rootPath);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[640px] rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl overflow-hidden">
        <div className="flex items-center gap-3 px-4 h-12 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              rootPaths.length > 0
                ? "Jump to file across active workspaces..."
                : "No workspace folders open yet"
            }
            className="w-full bg-transparent text-[14.5px] text-[var(--text-heading)] placeholder-[var(--text-muted)] outline-none"
          />
          <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[11px] font-mono leading-none text-[var(--text-muted)] shrink-0">
            ESC
          </kbd>
        </div>

        <div className="max-h-[400px] overflow-y-auto py-1">
          {loading && items.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-[var(--text-muted)]">Searching...</div>
          ) : items.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-[var(--text-muted)]">
              {rootPaths.length === 0
                ? "Open a folder or start a Rex session to search files."
                : "No matching files found."}
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === selectedIndex;
              return (
                <button
                  key={`${item.rootPath}:${item.path}`}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    onSelect(item.path, item.rootPath);
                    onClose();
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors cursor-pointer ${
                    selected
                      ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <FileIcon name={item.name} ext={item.ext} />
                    <div className="min-w-0">
                      <div className="text-[14px] truncate">{item.name}</div>
                      <div className="text-xs font-mono text-[var(--text-muted)] truncate">
                        {item.relPath}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-mono text-[var(--text-secondary)] bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded px-2 py-0.5 shrink-0">
                    {item.rootName}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
