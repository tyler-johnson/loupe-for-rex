import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight } from "lucide-react";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";

export type PopupMenuEntry =
  | { type: "separator" }
  | {
      type: "header";
      id?: string;
      label: string;
      sublabel?: string;
      icon?: React.ReactNode;
      title?: string;
    }
  | {
      type: "item";
      id?: string;
      label: string;
      shortcut?: string;
      icon?: React.ReactNode;
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      monoLabel?: boolean;
      accentLabel?: boolean;
      onSelect?: () => void;
      submenu?: PopupMenuEntry[];
    };

interface MenuPopupProps {
  x: number;
  y: number;
  entries: PopupMenuEntry[];
  width?: number;
  onClose: () => void;
}

export function computeCornerMenuPosition(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  margin = 6
): {
  left: number;
  top: number;
  maxHeight: number;
  needsScroll: boolean;
  flippedX: boolean;
  flippedY: boolean;
} {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxHeight = Math.max(120, vh - margin * 2);
  const needsScroll = menuH > maxHeight;
  const effectiveH = Math.min(menuH, maxHeight);

  let left = x;
  let flippedX = false;
  if (x + menuW + margin > vw) {
    left = x - menuW;
    flippedX = true;
  }
  left = Math.max(margin, Math.min(left, vw - menuW - margin));

  let top = y;
  let flippedY = false;
  if (needsScroll) {
    top = margin;
  } else if (y + effectiveH + margin > vh) {
    top = y - effectiveH;
    flippedY = true;
  }
  top = Math.max(margin, Math.min(top, vh - effectiveH - margin));

  return { left, top, maxHeight, needsScroll, flippedX, flippedY };
}

export function MenuPopup({ x, y, entries, width = 248, onClose }: MenuPopupProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    maxHeight?: number;
    needsScroll: boolean;
    ready: boolean;
  }>({
    left: x,
    top: y,
    needsScroll: false,
    ready: false,
  });
  const [openSubKey, setOpenSubKey] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openSubmenu = (key: string) => {
    clearCloseTimer();
    setOpenSubKey(key);
  };

  const scheduleCloseSubmenu = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenSubKey(null);
    }, 150);
  };

  useEffect(() => {
    clearCloseTimer();
    setOpenSubKey(null);
    return clearCloseTimer;
  }, [x, y, entries]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const compute = () => {
      const el = menuRef.current;
      const measuredW = el?.offsetWidth || width;
      const measuredH = el?.scrollHeight || 260;
      const next = computeCornerMenuPosition(x, y, measuredW, measuredH, 6);
      setPos({
        left: next.left,
        top: next.top,
        maxHeight: next.needsScroll ? next.maxHeight : undefined,
        needsScroll: next.needsScroll,
        ready: true,
      });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [x, y, width, entries]);

  const hasAnyIconOrCheck = entries.some(
    (entry) => entry.type === "item" && (entry.icon !== undefined || entry.checked !== undefined)
  );
  const subMenuLeft = pos.left + width + 228 > window.innerWidth;

  const renderItemContent = (
    item: Extract<PopupMenuEntry, { type: "item" }>,
    showIconGutter: boolean
  ) => (
    <>
      <span className="flex items-center gap-2.5 min-w-0">
        {showIconGutter && (
          <span className="w-4 h-4 flex items-center justify-center shrink-0">
            {item.checked ? (
              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              item.icon ?? null
            )}
          </span>
        )}
        <span
          className={`truncate ${
            item.monoLabel ? "font-mono text-xs" : ""
          } ${item.accentLabel ? "text-[var(--accent-text)]" : ""}`}
        >
          {item.label}
        </span>
      </span>
      {item.submenu ? (
        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
      ) : item.shortcut ? (
        <span className="text-[11.5px] font-mono text-[var(--text-muted)] shrink-0">
          {item.shortcut}
        </span>
      ) : null}
    </>
  );

  const buttonClass = (item: Extract<PopupMenuEntry, { type: "item" }>) => {
    if (item.disabled) {
      return "w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded text-left text-[13px] text-[var(--text-muted)] opacity-45 cursor-not-allowed";
    }
    if (item.danger) {
      return "w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded text-left text-[13px] text-[#ef4444] hover:bg-[#ef4444]/15 transition-colors cursor-pointer";
    }
    return "w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer";
  };

  const portalContent = (
    <>
      {/* Full-screen transparent click-shield ABOVE iframes */}
      <div
        className="fixed inset-0 z-40"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />

      <div
        ref={menuRef}
        role="menu"
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          width: `${width}px`,
          maxHeight: pos.maxHeight ? `${pos.maxHeight}px` : undefined,
          overflowY: pos.needsScroll ? "auto" : undefined,
          visibility: pos.ready ? "visible" : "hidden",
        }}
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-50 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
      >
        {entries.map((entry, idx) => {
          if (entry.type === "separator") {
            return (
              <div
                key={`sep-${idx}`}
                className="my-1 border-t border-[var(--border-subtle)]"
              />
            );
          }

          if (entry.type === "header") {
            return (
              <div
                key={entry.id || `hdr-${idx}`}
                title={entry.title}
                className="flex items-start gap-2 px-2.5 py-1.5 text-left select-none"
              >
                {entry.icon && <span className="mt-0.5 shrink-0">{entry.icon}</span>}
                <div className="min-w-0 flex-1">
                  <div className="text-[11.5px] font-medium text-[var(--text-primary)] truncate leading-tight">
                    {entry.label}
                  </div>
                  {entry.sublabel && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                      {entry.sublabel}
                    </div>
                  )}
                </div>
              </div>
            );
          }

          const itemKey = entry.id || `${entry.label}-${idx}`;
          if (entry.submenu && entry.submenu.length > 0) {
            const subOpen = openSubKey === itemKey && !entry.disabled;
            const subHasGutter = entry.submenu.some(
              (sub) => sub.type === "item" && (sub.icon !== undefined || sub.checked !== undefined)
            );
            const subHasHeader = entry.submenu.some((sub) => sub.type === "header");
            return (
              <div
                key={itemKey}
                className="relative"
                onMouseEnter={() => {
                  if (!entry.disabled) openSubmenu(itemKey);
                }}
                onMouseLeave={scheduleCloseSubmenu}
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={entry.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (entry.disabled) return;
                    setOpenSubKey((cur) => (cur === itemKey ? null : itemKey));
                  }}
                  className={buttonClass(entry)}
                >
                  {renderItemContent(entry, hasAnyIconOrCheck)}
                </button>

                {subOpen && (
                  <div
                    onMouseEnter={() => openSubmenu(itemKey)}
                    onMouseLeave={scheduleCloseSubmenu}
                    className={`absolute -top-1.5 z-50 ${
                      subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
                    }`}
                  >
                    <div
                      className={`${
                        subHasHeader ? "w-[224px]" : "w-[196px]"
                      } rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5`}
                    >
                      {entry.submenu.map((sub, subIdx) =>
                        sub.type === "separator" ? (
                          <div
                            key={`sub-sep-${subIdx}`}
                            className="my-1 border-t border-[var(--border-subtle)]"
                          />
                        ) : sub.type === "header" ? (
                          <div
                            key={sub.id || `sub-hdr-${subIdx}`}
                            title={sub.title}
                            className="flex items-start gap-2 px-2.5 py-1.5 text-left select-none"
                          >
                            {sub.icon && <span className="mt-0.5 shrink-0">{sub.icon}</span>}
                            <div className="min-w-0 flex-1">
                              <div className="text-[11.5px] font-medium text-[var(--text-primary)] truncate leading-tight">
                                {sub.label}
                              </div>
                              {sub.sublabel && (
                                <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                                  {sub.sublabel}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <button
                            key={sub.id || `${sub.label}-${subIdx}`}
                            type="button"
                            role="menuitem"
                            disabled={sub.disabled}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              if (sub.disabled) return;
                              onClose();
                              sub.onSelect?.();
                            }}
                            className={buttonClass(sub)}
                          >
                            {renderItemContent(sub, subHasGutter)}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          }

          return (
            <button
              key={itemKey}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (entry.disabled) return;
                onClose();
                entry.onSelect?.();
              }}
              className={buttonClass(entry)}
            >
              {renderItemContent(entry, hasAnyIconOrCheck)}
            </button>
          );
        })}
      </div>
    </>
  );

  return createPortal(portalContent, document.body);
}
