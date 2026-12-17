import { Check, ChevronRight, Send } from "lucide-react";
import { targetBlockKey, type TargetRexBlock } from "../types";
import { AgentIcon } from "./AgentIcon";
import type { PopupMenuEntry } from "./MenuPopup";

export interface SendToRexPaneOption {
  key: string;
  block: TargetRexBlock;
  paneTitle: string;
  sessionLabel: string;
  host: string;
  isSelected: boolean;
  tooltip: string;
}

export function buildSendToRexPaneOptions(
  availableBlocks: TargetRexBlock[],
  targetRexBlock: TargetRexBlock | null | undefined
): SendToRexPaneOption[] {
  const effectiveKey = targetRexBlock ? targetBlockKey(targetRexBlock) : "";
  return availableBlocks.map((block) => {
    const key = targetBlockKey(block);
    const paneTitle = block.title || block.blockLabel;
    const sessionLabel = block.sessionLabel || block.sessionId.slice(0, 12);
    const sessionDisplay = block.host ? `${block.host} / ${sessionLabel}` : sessionLabel;
    const tooltip = `${paneTitle} · ${sessionDisplay}${block.cwd ? `\n${block.cwd}` : ""}`;
    return {
      key,
      block,
      paneTitle,
      sessionLabel,
      host: block.host,
      isSelected: Boolean(effectiveKey && key === effectiveKey),
      tooltip,
    };
  });
}

interface BuildSendToRexPopupEntryParams {
  availableBlocks: TargetRexBlock[];
  targetRexBlock?: TargetRexBlock | null;
  hasTargetRexBlock?: boolean;
  label?: string;
  onSelectBlock: (targetBlock: TargetRexBlock) => void;
}

export function buildSendToRexPopupEntry({
  availableBlocks,
  targetRexBlock = null,
  hasTargetRexBlock,
  label = "Send to Rex",
  onSelectBlock,
}: BuildSendToRexPopupEntryParams): PopupMenuEntry {
  const options = buildSendToRexPaneOptions(availableBlocks, targetRexBlock);
  const canSend = (hasTargetRexBlock ?? options.length > 0) && options.length > 0;

  if (!canSend) {
    return {
      type: "item",
      id: "send-to-rex",
      label,
      icon: <Send className="w-3.5 h-3.5 text-[var(--accent)]" />,
      disabled: true,
    };
  }

  if (options.length === 1) {
    const only = options[0];
    return {
      type: "item",
      id: "send-to-rex",
      label,
      rightLabel: only.paneTitle,
      title: `${label} (${only.tooltip})`,
      icon: <Send className="w-3.5 h-3.5 text-[var(--accent)]" />,
      onSelect: () => onSelectBlock(only.block),
    };
  }

  return {
    type: "item",
    id: "send-to-rex",
    label,
    icon: <Send className="w-3.5 h-3.5 text-[var(--accent)]" />,
    submenu: options.map((opt) => ({
      type: "item" as const,
      id: `send-to-rex::${opt.key}`,
      label: opt.paneTitle,
      sublabel: opt.sessionLabel && opt.sessionLabel !== opt.paneTitle ? opt.sessionLabel : undefined,
      badge: opt.host || undefined,
      title: opt.tooltip,
      icon: <AgentIcon app={opt.block.app} className="w-3.5 h-3.5 shrink-0" />,
      selected: opt.isSelected,
      onSelect: () => onSelectBlock(opt.block),
    })),
  };
}

interface SendToRexSubmenuProps {
  availableBlocks: TargetRexBlock[];
  targetRexBlock?: TargetRexBlock | null;
  hasTargetRexBlock: boolean;
  isOpen: boolean;
  subMenuLeft: boolean;
  forceSubmenu?: boolean;
  itemClassName: string;
  activeItemClassName: string;
  disabledClassName: string;
  onOpenSubmenu: () => void;
  onScheduleClose: () => void;
  onToggleSubmenu: () => void;
  onSelectBlock: (targetBlock: TargetRexBlock) => void;
}

export function SendToRexSubmenu({
  availableBlocks,
  targetRexBlock = null,
  hasTargetRexBlock,
  isOpen,
  subMenuLeft,
  forceSubmenu = false,
  itemClassName,
  activeItemClassName,
  disabledClassName,
  onOpenSubmenu,
  onScheduleClose,
  onToggleSubmenu,
  onSelectBlock,
}: SendToRexSubmenuProps) {
  const options = buildSendToRexPaneOptions(availableBlocks, targetRexBlock);
  const canSend = hasTargetRexBlock && options.length > 0;

  if (!canSend) {
    return (
      <button type="button" disabled className={disabledClassName}>
        <span className="flex items-center gap-2.5 min-w-0">
          <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="truncate">Send to Rex</span>
        </span>
      </button>
    );
  }

  if (options.length === 1 && !forceSubmenu) {
    const only = options[0];
    return (
      <button
        type="button"
        title={`Send to ${only.tooltip}`}
        onClick={() => onSelectBlock(only.block)}
        className={itemClassName}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="truncate">Send to Rex</span>
        </span>
        <span className="max-w-[96px] truncate text-[11px] text-[var(--text-muted)] shrink-0">
          {only.paneTitle}
        </span>
      </button>
    );
  }

  return (
    <div
      className="relative"
      onMouseEnter={onOpenSubmenu}
      onMouseLeave={onScheduleClose}
    >
      <button
        type="button"
        onClick={onToggleSubmenu}
        className={isOpen ? activeItemClassName : itemClassName}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Send className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="truncate">Send to Rex</span>
        </span>
        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
      </button>

      {isOpen && (
        <div
          onMouseEnter={onOpenSubmenu}
          onMouseLeave={onScheduleClose}
          className={`absolute -top-1.5 z-50 ${
            subMenuLeft ? "right-full pr-1.5" : "left-full pl-1.5"
          }`}
        >
          <div className="w-[244px] max-h-[280px] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 space-y-0.5">
            {options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                title={opt.tooltip}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left rounded transition-colors cursor-pointer ${
                  opt.isSelected
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
                onClick={() => onSelectBlock(opt.block)}
              >
                <AgentIcon app={opt.block.app} className="w-3.5 h-3.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] truncate leading-tight flex items-center gap-1.5">
                    <span className="truncate">{opt.paneTitle}</span>
                    {opt.host && (
                      <span className="text-[10px] font-mono px-1 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0">
                        {opt.host}
                      </span>
                    )}
                  </div>
                  {opt.sessionLabel && opt.sessionLabel !== opt.paneTitle && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5 font-normal">
                      {opt.sessionLabel}
                    </div>
                  )}
                </div>
                {opt.isSelected && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
