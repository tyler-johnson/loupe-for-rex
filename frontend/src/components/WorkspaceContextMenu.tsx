import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Layers, Palette, Server, Trash2, X } from "lucide-react";
import type { RexSession, WorkspaceProfile } from "../../bindings/loupe-for-rex/models";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { computeCornerMenuPosition } from "./MenuPopup";

export type WorkspaceMenuState =
  | {
      kind: "portal";
      x: number;
      y: number;
      workspace: WorkspaceProfile;
      isOpen: boolean;
    }
  | {
      kind: "session";
      x: number;
      y: number;
      session: RexSession;
    };

interface WorkspaceContextMenuProps {
  menu: WorkspaceMenuState | null;
  onClose: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onCloseWorkspaceWindow: (workspaceId: string) => void;
  onCustomizeWorkspace: (workspaceId: string) => void;
  onRemoveWorkspace: (workspaceId: string) => void;
  onCreateSessionWorkspace: (session: RexSession) => void;
  onCreateHostWorkspace: (host: string) => void;
}

export function WorkspaceContextMenu({
  menu,
  onClose,
  onOpenWorkspace,
  onCloseWorkspaceWindow,
  onCustomizeWorkspace,
  onRemoveWorkspace,
  onCreateSessionWorkspace,
  onCreateHostWorkspace,
}: WorkspaceContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: 0,
    top: 0,
    ready: false,
  });

  useEffect(() => {
    if (!menu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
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
  }, [menu, onClose]);

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const w = el?.offsetWidth || 236;
    const h = el?.scrollHeight || 160;
    const next = computeCornerMenuPosition(menu.x, menu.y, w, h, 6);
    setPos({ left: next.left, top: next.top, ready: true });
  }, [menu]);

  if (!menu) return null;

  const itemCls =
    "w-full flex items-center gap-2.5 px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded transition-colors cursor-pointer";

  return (
    <>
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
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          visibility: pos.ready ? "visible" : "hidden",
        }}
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-50 w-[236px] rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
      >
        {menu.kind === "portal" ? (
          <>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onOpenWorkspace(menu.workspace.id);
                onClose();
              }}
            >
              <ArrowUpRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span>{menu.isOpen ? "Focus Workspace Window" : "Open Workspace Window"}</span>
            </button>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onCustomizeWorkspace(menu.workspace.id);
                onClose();
              }}
            >
              <Palette className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span>Workspace Settings…</span>
            </button>
            {menu.isOpen && (
              <button
                type="button"
                className={itemCls}
                onClick={() => {
                  onCloseWorkspaceWindow(menu.workspace.id);
                  onClose();
                }}
              >
                <X className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span>Close Workspace Window</span>
              </button>
            )}
            <div className="my-1 border-t border-[var(--border-subtle)]" />
            <button
              type="button"
              title="Remove workspace and return its folders to Main"
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-left text-[13px] text-[#f87171] hover:bg-[#ef4444]/15 rounded transition-colors cursor-pointer"
              onClick={() => {
                onRemoveWorkspace(menu.workspace.id);
                onClose();
              }}
            >
              <Trash2 className="w-4 h-4 shrink-0" />
              <span>Remove Workspace</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onCreateSessionWorkspace(menu.session);
                onClose();
              }}
            >
              <Layers className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span className="truncate">Open Session in Workspace</span>
            </button>
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                onCreateHostWorkspace(menu.session.host || "");
                onClose();
              }}
            >
              <Server className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              <span className="truncate">
                {menu.session.host
                  ? `Open Host "${menu.session.host}" in Workspace`
                  : "Open Local Host in Workspace"}
              </span>
            </button>
          </>
        )}
      </div>
    </>
  );
}
