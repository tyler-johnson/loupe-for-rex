import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Window } from "@wailsio/runtime";
import {
  Check,
  ChevronDown,
  Copy,
  Minus,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import type { WorkspaceProfile } from "../../bindings/loupe-for-rex/models";
import { isMacOS, modKeyLabel } from "../lib/platform";
import { DISMISS_MENUS_EVENT } from "../lib/editActions";
import { getWorkspaceColorMeta } from "../lib/workspaces";

type MenuId = "file" | "edit" | "view" | "window";

interface MenuEntry {
  type: "item" | "separator";
  label?: string;
  shortcut?: string;
  command?: string;
  checked?: boolean;
  disabled?: boolean;
}

interface TitleBarProps {
  osName: string;
  fileManagerLabel: string;
  activeTabName: string | null;
  hasActiveTab: boolean;
  hasEditableSourceView: boolean;
  isRemoteActiveTab: boolean;
  canSave: boolean;
  hasTabs: boolean;
  canTogglePreview: boolean;
  hasTargetRexBlock: boolean;
  sidebarOpen: boolean;
  sidebarPosition: "left" | "right";
  showIgnored: boolean;
  wordWrap: boolean;
  updateAvailableVersion?: string;
  hasAgentIntegrationUpdate?: boolean;
  currentWorkspace?: WorkspaceProfile | null;
  workspaceCount?: number;
  mainWindowOpen?: boolean;
  canReopenLastWorkspaceSet?: boolean;
  workspaceSwitcherOpen?: boolean;
  onToggleWorkspaceSwitcher?: (anchor: { left: number; top: number }) => void;
  onCommand: (command: string) => void;
  onOpenQuickOpen: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
}

export function TitleBar({
  osName,
  fileManagerLabel,
  activeTabName,
  hasActiveTab,
  hasEditableSourceView,
  isRemoteActiveTab,
  canSave,
  hasTabs,
  canTogglePreview,
  hasTargetRexBlock,
  sidebarOpen,
  sidebarPosition,
  showIgnored,
  wordWrap,
  updateAvailableVersion,
  hasAgentIntegrationUpdate,
  currentWorkspace = null,
  workspaceCount = 0,
  mainWindowOpen = true,
  canReopenLastWorkspaceSet = false,
  workspaceSwitcherOpen = false,
  onToggleWorkspaceSwitcher,
  onCommand,
  onOpenQuickOpen,
  onToggleSidebar,
  onOpenSettings,
}: TitleBarProps) {
  const [isMaximised, setIsMaximised] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const workspacePillRef = useRef<HTMLButtonElement | null>(null);

  const mac = isMacOS(osName);
  const isWindows = osName === "windows";
  const mod = modKeyLabel(osName);
  const hasSettingsBadge = Boolean(updateAvailableVersion || hasAgentIntegrationUpdate);
  const formattedUpdateVersion = updateAvailableVersion
    ? updateAvailableVersion.startsWith("v")
      ? updateAvailableVersion
      : `v${updateAvailableVersion}`
    : "";
  const settingsTooltip =
    formattedUpdateVersion && hasAgentIntegrationUpdate
      ? `Settings (${mod}+,) — Update available (${formattedUpdateVersion}) & agent integration update`
      : formattedUpdateVersion
        ? `Settings (${mod}+,) — Update available (${formattedUpdateVersion})`
        : hasAgentIntegrationUpdate
          ? `Settings (${mod}+,) — Agent integration update available`
          : `Settings (${mod}+,)`;

  useEffect(() => {
    if (!isWindows) return;
    const syncMax = () => {
      Window.IsMaximised()
        .then((v) => setIsMaximised(!!v))
        .catch(() => {});
    };
    syncMax();
    window.addEventListener("resize", syncMax);
    return () => window.removeEventListener("resize", syncMax);
  }, [isWindows]);

  // Close custom dropdown menu on Escape or clicking outside the app window.
  useEffect(() => {
    if (!openMenu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    const handleDismiss = () => setOpenMenu(null);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener(DISMISS_MENUS_EVENT, handleDismiss);
    };
  }, [openMenu]);

  const handleToggleMaximise = () => {
    Window.ToggleMaximise()
      .then(() => Window.IsMaximised())
      .then((v) => setIsMaximised(!!v))
      .catch(() => {});
  };

  const getMenuEntries = (id: MenuId): MenuEntry[] => {
    switch (id) {
      case "file":
        return [
          { type: "item", label: "Open Folder...", shortcut: `${mod}+O`, command: "file.open-folder" },
          { type: "item", label: "Quick Open File...", shortcut: `${mod}+P`, command: "file.quick-open" },
          { type: "separator" },
          { type: "item", label: "Save", shortcut: `${mod}+S`, command: "file.save", disabled: !canSave },
          { type: "item", label: "Reload Active File", command: "file.reload", disabled: !hasActiveTab },
          { type: "item", label: "Close Tab", shortcut: `${mod}+W`, command: "file.close-tab", disabled: !hasActiveTab },
          { type: "item", label: "Close All Tabs", command: "file.close-all", disabled: !hasTabs },
          { type: "separator" },
          ...(isRemoteActiveTab
            ? [{ type: "item" as const, label: "Download Locally...", command: "file.download-remote", disabled: !hasActiveTab }]
            : [
                { type: "item" as const, label: fileManagerLabel, command: "file.reveal", disabled: !hasActiveTab },
                { type: "item" as const, label: "Open with Default App", command: "file.open-default", disabled: !hasActiveTab },
              ]),
          { type: "separator" },
          { type: "item", label: "Settings...", shortcut: `${mod}+,`, command: "app.settings" },
          { type: "separator" },
          { type: "item", label: "Exit", shortcut: "Alt+F4", command: "app.quit" },
        ];
      case "edit":
        return [
          { type: "item", label: "Undo", shortcut: mac ? "⌘Z" : "Ctrl+Z", command: "edit.undo" },
          { type: "item", label: "Redo", shortcut: mac ? "⌘⇧Z" : "Ctrl+Y", command: "edit.redo" },
          { type: "separator" },
          { type: "item", label: "Cut", shortcut: mac ? "⌘X" : "Ctrl+X", command: "edit.cut" },
          { type: "item", label: "Copy", shortcut: mac ? "⌘C" : "Ctrl+C", command: "edit.copy" },
          { type: "item", label: "Paste", shortcut: mac ? "⌘V" : "Ctrl+V", command: "edit.paste" },
          { type: "separator" },
          { type: "item", label: "Select All", shortcut: mac ? "⌘A" : "Ctrl+A", command: "edit.select-all" },
          { type: "separator" },
          {
            type: "item",
            label: "Find",
            shortcut: mac ? "⌘F" : "Ctrl+F",
            command: "edit.find",
            disabled: !hasEditableSourceView,
          },
          {
            type: "item",
            label: "Find and Replace",
            shortcut: mac ? "⌥⌘F" : "Ctrl+H",
            command: "edit.replace",
            disabled: !hasEditableSourceView,
          },
          { type: "separator" },
          {
            type: "item",
            label: "Toggle Line Comment",
            shortcut: mac ? "⌘/" : "Ctrl+/",
            command: "edit.toggle-comment",
            disabled: !hasEditableSourceView,
          },
          {
            type: "item",
            label: "Word Wrap",
            shortcut: mac ? "⌥Z" : "Alt+Z",
            command: "edit.toggle-word-wrap",
            checked: wordWrap,
          },
          { type: "separator" },
          { type: "item", label: "Copy Relative Path", command: "edit.copy-relative", disabled: !hasActiveTab },
          { type: "item", label: "Copy Absolute Path", command: "edit.copy-absolute", disabled: !hasActiveTab },
          {
            type: "item",
            label: "Send Active File to Rex",
            command: "edit.send-rex",
            disabled: !hasActiveTab || !hasTargetRexBlock,
          },
        ];
      case "view":
        return [
          { type: "item", label: "Show Sidebar", shortcut: `${mod}+B`, command: "view.toggle-sidebar", checked: sidebarOpen },
          {
            type: "item",
            label: sidebarPosition === "left" ? "Move Sidebar to Right" : "Move Sidebar to Left",
            command: "view.toggle-sidebar-position",
          },
          { type: "item", label: "Show Git-Ignored Files", command: "view.toggle-hidden", checked: showIgnored },
          {
            type: "item",
            label: "Toggle Preview / Source",
            shortcut: `${mod}+Shift+V`,
            command: "view.toggle-preview",
            disabled: !canTogglePreview,
          },
          { type: "separator" },
          { type: "item", label: "Refresh Rex Sessions", command: "rex.refresh" },
        ];
      case "window":
        return [
          {
            type: "item",
            label: "Workspace Switcher...",
            shortcut: `${mod}+Shift+W`,
            command: "window.switcher",
          },
          {
            type: "item",
            label: mainWindowOpen ? "Focus Main Window" : "Reopen Main Window",
            shortcut: `${mod}+Shift+M`,
            command: "window.focus-main",
          },
          ...(canReopenLastWorkspaceSet
            ? [
                {
                  type: "item" as const,
                  label: "Reopen Last Workspace Set",
                  command: "window.reopen-last-set",
                },
              ]
            : []),
          { type: "separator" },
          {
            type: "item",
            label: "Workspace Settings...",
            command: "window.customize",
          },
          { type: "item", label: "Close Window", command: "window.close" },
        ];
    }
  };

  const renderMenuButton = (id: MenuId, label: string) => {
    const isOpen = openMenu === id;
    const entries = isOpen ? getMenuEntries(id) : [];

    return (
      <div key={id} className="relative wails-no-drag">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpenMenu((cur) => (cur === id ? null : id))}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== id) {
              setOpenMenu(id);
            }
          }}
          className={`px-2.5 h-7 rounded text-[13px] transition-colors cursor-pointer ${
            isOpen
              ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          {label}
        </button>

        {isOpen && (
          <div
            onMouseDown={(e) => e.preventDefault()}
            className="absolute left-0 top-full mt-1 z-50 w-[268px] max-h-[calc(100vh-48px)] overflow-y-auto rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-1.5 select-none"
          >
            {entries.map((item, idx) =>
              item.type === "separator" ? (
                <div key={`sep-${idx}`} className="my-1 border-t border-[var(--border-subtle)]" />
              ) : (
                <button
                  key={item.label}
                  type="button"
                  disabled={item.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpenMenu(null);
                    if (item.command) onCommand(item.command);
                  }}
                  className={`w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded text-left text-[13px] transition-colors ${
                    item.disabled
                      ? "text-[var(--text-muted)] opacity-45 cursor-not-allowed"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="w-4 h-4 flex items-center justify-center shrink-0">
                      {item.checked ? (
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                      ) : null}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.shortcut && (
                    <span className="text-[11.5px] font-mono text-[var(--text-muted)] shrink-0">
                      {item.shortcut}
                    </span>
                  )}
                </button>
              )
            )}
          </div>
        )}
      </div>
    );
  };

  const handleTitleBarDoubleClick = (e: MouseEvent<HTMLElement>) => {
    if (mac || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(".wails-no-drag, button, a, input, [role='menu'], [role='menuitem']")) {
      return;
    }
    handleToggleMaximise();
  };

  const wsColorMeta = currentWorkspace ? getWorkspaceColorMeta(currentWorkspace.color) : null;
  const quickOpenTitle = currentWorkspace
    ? activeTabName
      ? `${activeTabName} — ${currentWorkspace.name}`
      : currentWorkspace.name
    : activeTabName
      ? `${activeTabName} — Loupe for Rex`
      : "Loupe for Rex";

  const handleClickWorkspacePill = () => {
    setOpenMenu(null);
    if (!onToggleWorkspaceSwitcher) return;
    const rect = workspacePillRef.current?.getBoundingClientRect();
    onToggleWorkspaceSwitcher(
      rect ? { left: Math.round(rect.left), top: Math.round(rect.bottom + 6) } : { left: 12, top: 42 }
    );
  };

  return (
    <>
      {/* Full-screen transparent click shield ABOVE iframes so clicking web browser panes closes top menu */}
      {openMenu && (
        <div
          className="fixed inset-0 z-40"
          onMouseDown={(e) => {
            e.preventDefault();
            setOpenMenu(null);
          }}
        />
      )}

      <header
        onDoubleClick={handleTitleBarDoubleClick}
        className={`wails-drag relative z-50 bg-[var(--bg-shell)] flex items-center justify-between select-none shrink-0 ${
          mac ? "h-[40px] pl-[84px] pr-4" : "h-[38px] pl-2.5 pr-0"
        }`}
      >
        {/* Left: App icon + File / Edit / View / Window menus + Workspace Pill */}
        <div className="flex items-center gap-1 min-w-0 shrink-0">
          <img
            src="/icon.png"
            alt="Loupe for Rex"
            draggable={false}
            className="w-[20px] h-[20px] mr-1.5 shrink-0 pointer-events-none"
          />

          {!mac && (
            <nav className="flex items-center gap-0.5" aria-label="Application menu">
              {renderMenuButton("file", "File")}
              {renderMenuButton("edit", "Edit")}
              {renderMenuButton("view", "View")}
              {renderMenuButton("window", "Window")}
            </nav>
          )}

          {mac && sidebarOpen && (
            <span className="text-[13px] font-medium text-[var(--text-secondary)] mr-2">
              Loupe for Rex
            </span>
          )}

          {/* Fallback workspace pill when sidebar is collapsed so users always know their workspace and can switch */}
          {!sidebarOpen && onToggleWorkspaceSwitcher && (
            <button
              ref={workspacePillRef}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClickWorkspacePill}
              title={
                currentWorkspace
                  ? `Workspace: ${currentWorkspace.name} (${mod}+Shift+W to switch or customize)`
                  : `All Workspaces (${mod}+Shift+W for Workspaces)`
              }
              style={
                currentWorkspace && wsColorMeta && currentWorkspace.color !== "none"
                  ? {
                      backgroundColor: wsColorMeta.soft,
                      borderColor: wsColorMeta.border,
                    }
                  : undefined
              }
              className={`wails-no-drag ml-1 flex items-center gap-1.5 h-[24px] max-w-[180px] px-2 rounded-full border text-[12px] transition-colors cursor-pointer ${
                currentWorkspace
                  ? currentWorkspace.color && currentWorkspace.color !== "none"
                    ? "text-[var(--text-heading)] font-medium hover:brightness-110"
                    : workspaceSwitcherOpen
                      ? "bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-heading)] font-medium"
                      : "bg-[var(--bg-surface)] border-[var(--border-card)] text-[var(--text-heading)] font-medium hover:border-[var(--border-strong)]"
                  : workspaceSwitcherOpen
                    ? "bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-heading)]"
                    : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-strong)]"
              }`}
            >
              {currentWorkspace ? (
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      wsColorMeta && currentWorkspace.color !== "none"
                        ? wsColorMeta.dot
                        : "var(--accent)",
                  }}
                />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]/80 shrink-0" />
              )}
              <span className="truncate">
                {currentWorkspace ? currentWorkspace.name : "All Workspaces"}
              </span>
              {!currentWorkspace && workspaceCount > 0 && (
                <span className="text-[10px] font-mono opacity-75 shrink-0">
                  {workspaceCount}
                </span>
              )}
              <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
            </button>
          )}
        </div>

        {/* Center: VS Code-style Quick Open command pill */}
        <div className="flex-1 flex items-center justify-center px-4 min-w-0">
          <button
            type="button"
            onClick={onOpenQuickOpen}
            title={`Quick Open (${mod}+P)`}
            className="wails-no-drag flex items-center justify-between gap-3 w-full max-w-[440px] h-[28px] px-3 rounded-md bg-[var(--bg-surface)] border border-[var(--border-card)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span className="text-[12.5px] leading-[1.35] truncate">
                {quickOpenTitle}
              </span>
            </span>
            <kbd className="inline-flex items-center justify-center h-[18px] px-1.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] font-mono leading-none text-[var(--text-muted)] shrink-0">
              {mod}+P
            </kbd>
          </button>
        </div>

        {/* Right: Sidebar toggle + Settings + Windows caption buttons */}
        <div className="flex items-center h-full shrink-0">
          <div className="flex items-center gap-0.5 pr-1.5">
            <button
              type="button"
              onClick={onToggleSidebar}
              title={`${sidebarOpen ? "Hide" : "Show"} Sidebar (${mod}+B)`}
              className={`wails-no-drag p-1.5 rounded transition-colors cursor-pointer ${
                sidebarOpen
                  ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {sidebarPosition === "right" ? (
                <PanelRight className="w-4 h-4" />
              ) : (
                <PanelLeft className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              title={settingsTooltip}
              className="wails-no-drag relative p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4" />
              {hasSettingsBadge && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1 right-1 w-[7px] h-[7px] rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-shell)]"
                />
              )}
            </button>
          </div>

          {/* Native-proportioned Windows caption buttons */}
          {isWindows && (
            <div className="flex items-center h-full">
              <button
                type="button"
                onClick={() => void Window.Minimise()}
                title="Minimize"
                aria-label="Minimize"
                className="wails-no-drag w-[46px] h-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximise}
                title={isMaximised ? "Restore Down" : "Maximize"}
                aria-label={isMaximised ? "Restore Down" : "Maximize"}
                className="wails-no-drag w-[46px] h-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                {isMaximised ? (
                  <Copy className="w-3.5 h-3.5 -scale-x-100" />
                ) : (
                  <Square className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void Window.Close()}
                title="Close"
                aria-label="Close"
                className="wails-no-drag w-[46px] h-full flex items-center justify-center text-[var(--text-secondary)] hover:text-white hover:bg-[#c42b1c] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </header>
    </>
  );
}
