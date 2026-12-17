import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Events } from "@wailsio/runtime";
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Layers,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { UpdateProgress } from "../../bindings/events";
import type {
  AgentIntegrationStatus,
  AgentSnippets,
  AppSettings,
  RexHost,
  UpdateInfo,
  UpdateProgressEvent,
  UpdateWorkspaceRequest,
  WorkspaceProfile,
} from "../../bindings/loupe-for-rex/models";
import {
  GetSnippets,
  GetStatus,
  InstallClaudeSessionHook,
  InstallSkill,
  RemoveClaudeSessionHook,
  RemoveSkill,
} from "../../bindings/loupe-for-rex/agentintegrationservice";
import {
  CheckForUpdates,
  DownloadAndInstallUpdate,
  GetCurrentVersion,
  GetLatestUpdateInfo,
  OpenReleasePage,
} from "../../bindings/loupe-for-rex/updateservice";
import { OpenWithDefaultApp } from "../../bindings/loupe-for-rex/fileservice";
import { writeClipboardText } from "../lib/clipboard";
import { formatBytes } from "../lib/platform";
import {
  colorSchemeLabel,
  DARK_THEMES,
  LIGHT_THEMES,
  themeLabelById,
  type ThemeMeta,
} from "../lib/themes";
import {
  getWorkspaceColorMeta,
  scopeSummaryLabel,
  WORKSPACE_COLORS,
  workspaceScopeDisplayKind,
} from "../lib/workspaces";

export type SettingsCategory =
  | "workspace"
  | "editor"
  | "appearance"
  | "viewers"
  | "rex"
  | "updates";

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsCategory;
  settings: AppSettings;
  rexHosts: RexHost[];
  updateInfo: UpdateInfo | null;
  onUpdateInfoChange: (next: UpdateInfo | null) => void;
  hasAgentIntegrationUpdate?: boolean;
  agentSyncNonce?: number;
  onAgentStatusChanged?: (status: AgentIntegrationStatus) => void;
  workspace?: WorkspaceProfile | null;
  onUpdateWorkspace?: (req: UpdateWorkspaceRequest) => void;
  onRemoveWorkspace?: (workspaceId: string) => void;
  onClose: () => void;
  onUpdate: (patch: Partial<AppSettings>) => void;
  onToggleRemoteHost: (hostLabel: string, enabled: boolean) => void;
  onReset: () => void;
}

type Category = SettingsCategory;

function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 border-b border-[var(--border-subtle)] last:border-b-0">
      <div className="space-y-0.5">
        <div className="text-[13.5px] font-medium text-[var(--text-heading)]">{label}</div>
        <div className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`inline-flex items-center w-[40px] h-[22px] p-[3px] rounded-full transition-colors shrink-0 mt-0.5 cursor-pointer ${
          checked ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]"
        }`}
      >
        <span
          className={`block w-4 h-4 rounded-full bg-white shadow-sm transition-transform duration-150 ${
            checked ? "translate-x-[18px]" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  description,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
  description: string;
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 border-b border-[var(--border-subtle)] last:border-b-0">
      <div className="space-y-0.5">
        <div className="text-[13.5px] font-medium text-[var(--text-heading)]">{label}</div>
        <div className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">{description}</div>
      </div>
      <div className="flex items-center rounded-md bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 shrink-0">
        {options.map((opt) => (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
              value === opt.value
                ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const RELEASE_NOTES_REMARK_PLUGINS = [remarkGfm];

export function SettingsModal({
  open,
  initialTab,
  settings,
  rexHosts,
  updateInfo,
  onUpdateInfoChange,
  hasAgentIntegrationUpdate,
  agentSyncNonce = 0,
  onAgentStatusChanged,
  workspace = null,
  onUpdateWorkspace,
  onRemoveWorkspace,
  onClose,
  onUpdate,
  onToggleRemoteHost,
  onReset,
}: SettingsModalProps) {
  const [category, setCategory] = useState<Category>(initialTab ?? "editor");
  const [draftWorkspaceName, setDraftWorkspaceName] = useState(workspace?.name ?? "");
  const releaseNotesComponents = useMemo<Components>(
    () => ({
      a: ({ href, children, ...props }) => (
        <a
          {...props}
          href={href}
          onClick={(e) => {
            e.preventDefault();
            if (href && /^https?:\/\//i.test(href)) {
              void OpenWithDefaultApp(href);
            }
          }}
        >
          {children}
        </a>
      ),
      table: ({ children, ...props }) => (
        <div className="overflow-x-auto">
          <table {...props}>{children}</table>
        </div>
      ),
    }),
    []
  );
  const [excludedInput, setExcludedInput] = useState("");
  const [agentStatus, setAgentStatus] = useState<AgentIntegrationStatus | null>(null);
  const [agentSnippets, setAgentSnippets] = useState<AgentSnippets | null>(null);
  const [agentBusy, setAgentBusy] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState<"prompt" | "hook" | "skill" | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [currentVersion, setCurrentVersion] = useState<string>("");
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [updateActionError, setUpdateActionError] = useState<string | null>(null);

  useEffect(() => {
    if (open && initialTab) {
      setCategory(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setDraftWorkspaceName(workspace?.name ?? "");
  }, [workspace?.id, workspace?.name]);

  useEffect(() => {
    if (!open) {
      setExcludedInput("");
      setAgentError(null);
      setCopiedSnippet(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || category !== "rex") return;
    let cancelled = false;
    setAgentError(null);
    Promise.all([GetStatus(), GetSnippets()])
      .then(([status, snippets]) => {
        if (cancelled) return;
        setAgentStatus(status);
        setAgentSnippets(snippets);
        if (status) {
          onAgentStatusChanged?.(status);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setAgentError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, category, agentSyncNonce, onAgentStatusChanged]);

  useEffect(() => {
    if (!open || category !== "updates") return;
    let cancelled = false;
    setUpdateActionError(null);
    Promise.all([GetCurrentVersion(), GetLatestUpdateInfo()])
      .then(([ver, latest]) => {
        if (cancelled) return;
        setCurrentVersion(ver || "dev");
        if (latest) {
          onUpdateInfoChange(latest);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, category, onUpdateInfoChange]);

  useEffect(() => {
    if (!open) return;
    const off = Events.On(UpdateProgress, (ev) => {
      const data = ev.data as UpdateProgressEvent;
      if (!data) return;
      setUpdateProgress(data);
      if (data.stage === "error") {
        setInstallingUpdate(false);
        if (data.message) setUpdateActionError(data.message);
      } else if (data.stage === "ready") {
        setInstallingUpdate(false);
      }
    });
    return () => off();
  }, [open]);

  if (!open) return null;

  const handleCheckForUpdates = async () => {
    setCheckingUpdates(true);
    setUpdateActionError(null);
    setUpdateProgress(null);
    try {
      const info = await CheckForUpdates(true);
      onUpdateInfoChange(info);
      if (info.currentVersion) {
        setCurrentVersion(info.currentVersion);
      }
    } catch (err) {
      setUpdateActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    setUpdateActionError(null);
    setUpdateProgress({
      stage: "downloading",
      downloaded: 0,
      total: updateInfo?.assetSize ?? 0,
      percent: 0,
      message: "Starting update...",
    });
    try {
      await DownloadAndInstallUpdate();
    } catch (err) {
      setUpdateActionError(err instanceof Error ? err.message : String(err));
      setInstallingUpdate(false);
    }
  };

  const handleOpenReleases = async () => {
    setUpdateActionError(null);
    try {
      await OpenReleasePage();
    } catch (err) {
      setUpdateActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAgentAction = async (
    actionKey: string,
    fn: () => Promise<AgentIntegrationStatus>,
  ) => {
    setAgentBusy(actionKey);
    setAgentError(null);
    try {
      const next = await fn();
      setAgentStatus(next);
      if (next) {
        onAgentStatusChanged?.(next);
      }
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setAgentBusy(null);
    }
  };

  const handleCopySnippet = async (key: "prompt" | "hook" | "skill", text: string) => {
    if (!text) return;
    const ok = await writeClipboardText(text);
    if (!ok) return;
    setCopiedSnippet(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedSnippet(null);
    }, 1800);
  };

  const excludedFiles = settings.excludedFiles ?? [];

  const handleAddExcluded = () => {
    const trimmed = excludedInput.trim();
    if (!trimmed) return;
    const exists = excludedFiles.some((p) => p.toLowerCase() === trimmed.toLowerCase());
    if (!exists) {
      onUpdate({ excludedFiles: [...excludedFiles, trimmed] });
    }
    setExcludedInput("");
  };

  const handleRemoveExcluded = (pattern: string) => {
    onUpdate({ excludedFiles: excludedFiles.filter((p) => p !== pattern) });
  };

  const navItem = (id: Category, label: string, icon: React.ReactNode, badge?: boolean) => (
    <button
      type="button"
      onClick={() => setCategory(id)}
      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-[13.5px] transition-colors cursor-pointer text-left ${
        category === id
          ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)]"
      }`}
    >
      <span className="flex items-center gap-2.5 min-w-0">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      {badge && <span className="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0" />}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[820px] h-[600px] max-h-[88vh] rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-12 px-5 flex items-center justify-between border-b border-[var(--border-subtle)] shrink-0">
          <div className="text-[15px] font-semibold text-[var(--text-heading)]">Settings</div>
          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Category Sidebar */}
          <aside className="w-[200px] shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] p-3 flex flex-col justify-between">
            <div className="space-y-1">
              {navItem(
                "workspace",
                "Workspace",
                workspace && workspace.color && workspace.color !== "none" ? (
                  <svg
                    className="w-4 h-4 shrink-0"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                  >
                    <circle
                      cx="8"
                      cy="8"
                      r="5"
                      fill={getWorkspaceColorMeta(workspace.color).dot}
                    />
                  </svg>
                ) : (
                  <Layers className="w-4 h-4 text-[var(--accent)] shrink-0" />
                ),
              )}
              <div className="my-2 border-t border-[var(--border-subtle)]" />
              {navItem("editor", "Source Editor", <Code2 className="w-4 h-4 text-[var(--accent)]" />)}
              {navItem("appearance", "Appearance", <Monitor className="w-4 h-4 text-[#a78bfa]" />)}
              {navItem("viewers", "Viewers & Preview", <Eye className="w-4 h-4 text-[#34d399]" />)}
              {navItem(
                "rex",
                "Rex Integration",
                <Terminal className="w-4 h-4 text-[#f59e0b]" />,
                agentStatus
                  ? Boolean(
                      agentStatus.agentsSkillOutdated ||
                        agentStatus.claudeSkillOutdated ||
                        agentStatus.claudeHookOutdated,
                    )
                  : Boolean(hasAgentIntegrationUpdate),
              )}
              {navItem(
                "updates",
                "Updates",
                <Download className="w-4 h-4 text-[#38bdf8]" />,
                Boolean(updateInfo?.updateAvailable),
              )}
            </div>

            <button
              type="button"
              onClick={onReset}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Defaults</span>
            </button>
          </aside>

          {/* Right Settings List */}
          <div className="flex-1 overflow-y-auto px-6 py-4">
            {category === "workspace" && (() => {
              const renderThemeGrid = (
                list: ThemeMeta[],
                selectedId: string,
                onSelect: (themeId: string) => void
              ) => (
                <div className="grid grid-cols-3 gap-2">
                  {list.map((t) => {
                    const active = selectedId === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onSelect(t.id)}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex items-center -space-x-1 shrink-0">
                            <span
                              className="w-3.5 h-3.5 rounded-full border border-black/25"
                              style={{ backgroundColor: t.swatches[0] }}
                            />
                            <span
                              className="w-3.5 h-3.5 rounded-full border border-black/25"
                              style={{ backgroundColor: t.swatches[1] }}
                            />
                            <span
                              className="w-3.5 h-3.5 rounded-full border border-black/25"
                              style={{ backgroundColor: t.swatches[2] }}
                            />
                          </span>
                          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                            {t.label}
                          </span>
                        </div>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              );

              if (!workspace || !onUpdateWorkspace) {
                return (
                  <div>
                    <div className="pb-3 border-b border-[var(--border-subtle)] space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] font-semibold text-[var(--text-heading)]">
                          Main Window
                        </span>
                        <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                          Default Workspace
                        </span>
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        Applies to the Main window and serves as the default for workspaces set to Inherit.
                      </div>
                    </div>

                    <Segmented
                      value={settings.colorScheme || "system"}
                      options={[
                        { value: "system", label: "System" },
                        { value: "light", label: "Light" },
                        { value: "dark", label: "Dark" },
                      ]}
                      onChange={(v) => onUpdate({ colorScheme: v })}
                      label="Color Scheme"
                      description="Automatically switch between your Light and Dark themes as your OS appearance changes, or lock to one."
                    />

                    <div className="py-3 border-b border-[var(--border-subtle)] space-y-3">
                      <div className="space-y-0.5">
                        <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                          Light Theme
                        </div>
                        <div className="text-[12.5px] text-[var(--text-secondary)]">
                          Palette used whenever the active color scheme is Light.
                        </div>
                      </div>
                      {renderThemeGrid(LIGHT_THEMES, settings.lightTheme || "light", (id) =>
                        onUpdate({ lightTheme: id })
                      )}
                    </div>

                    <div className="py-3 space-y-3">
                      <div className="space-y-0.5">
                        <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                          Dark Theme
                        </div>
                        <div className="text-[12.5px] text-[var(--text-secondary)]">
                          Palette used whenever the active color scheme is Dark.
                        </div>
                      </div>
                      {renderThemeGrid(DARK_THEMES, settings.darkTheme || "dark", (id) =>
                        onUpdate({ darkTheme: id })
                      )}
                    </div>
                  </div>
                );
              }

              const patchWorkspace = (patch: Partial<UpdateWorkspaceRequest>) => {
                onUpdateWorkspace({
                  id: workspace.id,
                  name: draftWorkspaceName.trim() || workspace.name,
                  color: workspace.color,
                  colorScheme: workspace.colorScheme || "",
                  darkTheme: workspace.darkTheme || "",
                  lightTheme: workspace.lightTheme || "",
                  ...patch,
                });
              };

              return (
                <div>
                  {/* Workspace header / scope info */}
                  <div className="pb-3 border-b border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold text-[var(--text-heading)]">
                        {workspace.name}
                      </span>
                      <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                        {workspaceScopeDisplayKind(workspace.scope)}
                      </span>
                    </div>
                    <div
                      className="text-xs font-mono text-[var(--text-muted)] truncate"
                      title={scopeSummaryLabel(workspace.scope)}
                    >
                      {scopeSummaryLabel(workspace.scope)}
                    </div>
                  </div>

                  {/* Display Name */}
                  <div className="py-3 border-b border-[var(--border-subtle)] space-y-2">
                    <div className="space-y-0.5">
                      <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                        Display Name
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        Shown in the workspace switcher, Main portal button, and OS window title.
                      </div>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = draftWorkspaceName.trim();
                        if (trimmed && trimmed !== workspace.name) {
                          patchWorkspace({ name: trimmed });
                        }
                      }}
                      className="flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={draftWorkspaceName}
                        onChange={(e) => setDraftWorkspaceName(e.target.value)}
                        onBlur={() => {
                          const trimmed = draftWorkspaceName.trim();
                          if (trimmed && trimmed !== workspace.name) {
                            patchWorkspace({ name: trimmed });
                          }
                        }}
                        placeholder="Workspace name"
                        className="flex-1 px-3 py-1.5 rounded-md bg-[var(--bg-base)] border border-[var(--border-strong)] text-[13px] text-[var(--text-heading)] outline-none focus:border-[var(--accent)]"
                      />
                      {draftWorkspaceName.trim() !== workspace.name &&
                        draftWorkspaceName.trim() !== "" && (
                          <button
                            type="submit"
                            className="px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:brightness-110 cursor-pointer shrink-0"
                          >
                            Save
                          </button>
                        )}
                    </form>
                  </div>

                  {/* Accent Color */}
                  <div className="py-3 border-b border-[var(--border-subtle)] space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                        Accent Color
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        Tints the workspace badge and portal dot so this window is easy to spot at a glance.
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {WORKSPACE_COLORS.map((c) => {
                        const selected = (workspace.color || "none") === c.id;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            title={c.label}
                            onClick={() => patchWorkspace({ color: c.id })}
                            className={`w-7 h-7 aspect-square shrink-0 p-0 rounded-full flex items-center justify-center border transition-all cursor-pointer ${
                              selected
                                ? "border-[var(--text-heading)] ring-2 ring-[var(--accent)]/40 scale-105"
                                : "border-[var(--border-strong)] hover:scale-105"
                            }`}
                            style={{
                              backgroundColor: c.id === "none" ? "var(--bg-elevated)" : c.dot,
                            }}
                          >
                            {c.id === "none" ? (
                              <span className="text-[11px] font-mono text-[var(--text-muted)]">∅</span>
                            ) : selected ? (
                              <Check className="w-3.5 h-3.5 text-white drop-shadow" />
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Color Scheme Override */}
                  <Segmented
                    value={workspace.colorScheme || ""}
                    options={[
                      { value: "", label: "Inherit" },
                      { value: "system", label: "System" },
                      { value: "light", label: "Light" },
                      { value: "dark", label: "Dark" },
                    ]}
                    onChange={(v) => patchWorkspace({ colorScheme: v })}
                    label="Color Scheme"
                    description={`Inherit Main (${colorSchemeLabel(settings.colorScheme || "system")}), follow OS light/dark schedule, or lock this workspace.`}
                  />

                  {/* Light Theme Override */}
                  <div className="py-3 border-b border-[var(--border-subtle)] space-y-3">
                    <div className="space-y-0.5">
                      <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                        Light Theme
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        Palette used when this workspace is in Light mode.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => patchWorkspace({ lightTheme: "" })}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
                        !workspace.lightTheme
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-heading)] font-medium"
                          : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <span>
                        Inherit Main light theme ({themeLabelById(settings.lightTheme || "light")})
                      </span>
                      {!workspace.lightTheme && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                    </button>
                    {renderThemeGrid(LIGHT_THEMES, workspace.lightTheme || "", (id) =>
                      patchWorkspace({ lightTheme: id })
                    )}
                  </div>

                  {/* Dark Theme Override */}
                  <div className="py-3 border-b border-[var(--border-subtle)] space-y-3">
                    <div className="space-y-0.5">
                      <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                        Dark Theme
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        Palette used when this workspace is in Dark mode.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => patchWorkspace({ darkTheme: "" })}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
                        !workspace.darkTheme
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-heading)] font-medium"
                          : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <span>
                        Inherit Main dark theme ({themeLabelById(settings.darkTheme || "dark")})
                      </span>
                      {!workspace.darkTheme && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                    </button>
                    {renderThemeGrid(DARK_THEMES, workspace.darkTheme || "", (id) =>
                      patchWorkspace({ darkTheme: id })
                    )}
                  </div>

                  {/* Remove Workspace */}
                  {onRemoveWorkspace && (
                    <div className="py-3 flex items-center justify-between gap-4">
                      <div className="space-y-0.5">
                        <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                          Remove Workspace
                        </div>
                        <div className="text-[12.5px] text-[var(--text-secondary)]">
                          Deletes this workspace profile and restores its folder or session to the Main window.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const id = workspace.id;
                          onClose();
                          onRemoveWorkspace(id);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#ef4444]/40 bg-[#ef4444]/10 text-xs font-medium text-[#f87171] hover:bg-[#ef4444]/20 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Return to Main</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            {category === "editor" && (
              <div>
                <Toggle
                  checked={settings.wordWrap}
                  onChange={(v) => onUpdate({ wordWrap: v })}
                  label="Word Wrap"
                  description="Wrap long lines inside the CodeMirror source editor instead of scrolling horizontally (Alt+Z)."
                />

                <div className="flex items-start justify-between gap-6 py-3 border-b border-[var(--border-subtle)]">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-heading)]">Editor Font Size</div>
                    <div className="text-[12.5px] text-[var(--text-secondary)]">Font size in pixels for the source editor.</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="range"
                      min={11}
                      max={24}
                      value={settings.editorFontSize}
                      onChange={(e) => onUpdate({ editorFontSize: Number(e.target.value) })}
                      className="w-28 accent-[var(--accent)] cursor-pointer"
                    />
                    <span className="w-11 text-right font-mono text-xs text-[var(--text-primary)]">
                      {settings.editorFontSize}px
                    </span>
                  </div>
                </div>

                <Segmented
                  value={settings.tabSize}
                  options={[
                    { value: 2, label: "2" },
                    { value: 4, label: "4" },
                    { value: 8, label: "8" },
                  ]}
                  onChange={(v) => onUpdate({ tabSize: v })}
                  label="Tab Size"
                  description="Number of spaces rendered per tab stop."
                />

                <Toggle
                  checked={settings.insertSpaces}
                  onChange={(v) => onUpdate({ insertSpaces: v })}
                  label="Insert Spaces"
                  description="Insert spaces when pressing Tab instead of literal tab characters."
                />

                <Toggle
                  checked={settings.showLineNumbers}
                  onChange={(v) => onUpdate({ showLineNumbers: v })}
                  label="Line Numbers"
                  description="Display line numbers in the editor gutter."
                />

                <Toggle
                  checked={settings.highlightActiveLine}
                  onChange={(v) => onUpdate({ highlightActiveLine: v })}
                  label="Highlight Active Line"
                  description="Subtly highlight the line currently containing the cursor."
                />

                <Toggle
                  checked={settings.autoCloseBrackets}
                  onChange={(v) => onUpdate({ autoCloseBrackets: v })}
                  label="Auto-Close Brackets & Quotes"
                  description="Automatically insert matching closing brackets and quotation marks."
                />

                <Toggle
                  checked={settings.showFoldGutter}
                  onChange={(v) => onUpdate({ showFoldGutter: v })}
                  label="Code Folding Gutter"
                  description="Show collapse/expand fold controls next to line numbers."
                />

                <div className="py-3 space-y-2">
                  <div className="text-[13.5px] font-medium text-[var(--text-heading)]">Editor Font Family</div>
                  <input
                    type="text"
                    value={settings.editorFontFamily}
                    onChange={(e) => onUpdate({ editorFontFamily: e.target.value })}
                    className="w-full px-3 py-1.5 rounded bg-[var(--bg-base)] border border-[var(--border-strong)] font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            )}

            {category === "appearance" && (
              <div>
                <Segmented
                  value={settings.sidebarPosition}
                  options={[
                    { value: "left", label: "Left" },
                    { value: "right", label: "Right" },
                  ]}
                  onChange={(v) => onUpdate({ sidebarPosition: v })}
                  label="File Browser Position"
                  description="Dock the file explorer sidebar on the left or right side of the window."
                />

                <Segmented
                  value={settings.uiScale < 96 ? 92 : settings.uiScale > 105 ? 110 : 100}
                  options={[
                    { value: 92, label: "Small" },
                    { value: 100, label: "Medium" },
                    { value: 110, label: "Large" },
                  ]}
                  onChange={(v) => onUpdate({ uiScale: v })}
                  label="Interface Size"
                  description="Adjusts overall UI size on top of your OS display scaling."
                />

                <Toggle
                  checked={!settings.showHiddenByDefault}
                  onChange={(hide) => onUpdate({ showHiddenByDefault: !hide })}
                  label="Hide Git-Ignored Files"
                  description="Hide files and folders matched by .gitignore from the file tree and Quick Open (shown grayed out when off)."
                />

                <Toggle
                  checked={settings.hideDotfiles}
                  onChange={(v) => onUpdate({ hideDotfiles: v })}
                  label="Hide Dotfiles"
                  description="Hide files and folders starting with a dot (e.g. .env, .github, .gitignore) from the file tree and Quick Open, independent of .gitignore."
                />

                <Toggle
                  checked={settings.groupBySession}
                  onChange={(v) => onUpdate({ groupBySession: v })}
                  label="Group Folders by Rex Session"
                  description="Show separate folder trees under each Rex session header instead of merging duplicate workspaces."
                />

                <Toggle
                  checked={settings.restoreWorkspaceWindows}
                  onChange={(v) => onUpdate({ restoreWorkspaceWindows: v })}
                  label="Restore Workspace Windows on Startup"
                  description="Reopen all workspace windows and their remembered positions that were open when Loupe for Rex was last quit."
                />

                {/* Excluded System Files */}
                <div className="py-3 space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-heading)]">
                      Excluded System Files
                    </div>
                    <div className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                      Always hidden from the file tree and Quick Open, even when Show Git-Ignored Files is
                      enabled. Supports exact names and globs (e.g.{" "}
                      <code className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] font-mono text-[11.5px] text-[var(--text-heading)]">
                        *.pyc
                      </code>
                      ).
                    </div>
                  </div>

                  {excludedFiles.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {excludedFiles.map((pattern) => (
                        <span
                          key={pattern}
                          className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-md bg-[var(--bg-base)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-primary)]"
                        >
                          <span>{pattern}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveExcluded(pattern)}
                            title={`Remove ${pattern}`}
                            aria-label={`Remove ${pattern}`}
                            className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs italic text-[var(--text-muted)]">
                      No excluded patterns configured.
                    </div>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAddExcluded();
                    }}
                    className="flex items-center gap-2 pt-0.5"
                  >
                    <input
                      type="text"
                      value={excludedInput}
                      onChange={(e) => setExcludedInput(e.target.value)}
                      placeholder="e.g. .git, *.pyc, Thumbs.db"
                      className="flex-1 px-3 py-1.5 rounded-md bg-[var(--bg-base)] border border-[var(--border-strong)] font-mono text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={excludedInput.trim() === ""}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </form>
                </div>
              </div>
            )}

            {category === "viewers" && (
              <div>
                <div className="flex items-start justify-between gap-6 py-3 border-b border-[var(--border-subtle)]">
                  <div className="space-y-0.5">
                    <div className="text-[13.5px] font-medium text-[var(--text-heading)]">Markdown Font Size</div>
                    <div className="text-[12.5px] text-[var(--text-secondary)]">Base body font size for rendered Markdown documents.</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="range"
                      min={12}
                      max={22}
                      value={settings.markdownFontSize}
                      onChange={(e) => onUpdate({ markdownFontSize: Number(e.target.value) })}
                      className="w-28 accent-[var(--accent)] cursor-pointer"
                    />
                    <span className="w-11 text-right font-mono text-xs text-[var(--text-primary)]">
                      {settings.markdownFontSize}px
                    </span>
                  </div>
                </div>

                <Segmented
                  value={settings.defaultMarkdownView}
                  options={[
                    { value: "preview", label: "Preview" },
                    { value: "split", label: "Split" },
                    { value: "source", label: "Source" },
                  ]}
                  onChange={(v) => onUpdate({ defaultMarkdownView: v })}
                  label="Default Markdown Mode"
                  description="Initial view mode when opening .md and .mdx files."
                />

                <Segmented
                  value={settings.defaultHtmlView}
                  options={[
                    { value: "preview", label: "Preview" },
                    { value: "source", label: "Source" },
                  ]}
                  onChange={(v) => onUpdate({ defaultHtmlView: v })}
                  label="Default HTML / SVG Mode"
                  description="Initial view mode when opening .html, .htm, and .svg files."
                />

                <Segmented
                  value={settings.defaultPdfRenderer}
                  options={[
                    { value: "pdfjs", label: "PDF.js" },
                    { value: "native", label: "Native" },
                  ]}
                  onChange={(v) => onUpdate({ defaultPdfRenderer: v })}
                  label="Default PDF Renderer"
                  description="Choose bundled PDF.js canvas rendering or the platform WebView PDF plugin."
                />

                <Toggle
                  checked={settings.imageCheckerboard}
                  onChange={(v) => onUpdate({ imageCheckerboard: v })}
                  label="Image Transparency Grid"
                  description="Show a checkerboard background behind transparent images and SVGs by default."
                />

                <Toggle
                  checked={settings.autoReloadCleanFiles}
                  onChange={(v) => onUpdate({ autoReloadCleanFiles: v })}
                  label="Auto-Reload Changed Files"
                  description="Automatically reload open tabs when files change on disk (unless you have unsaved edits)."
                />
              </div>
            )}

            {category === "rex" && (
              <div>
                <Segmented
                  value={settings.defaultRexPathFormat}
                  options={[
                    { value: "at", label: "@relative" },
                    { value: "relative", label: "relative" },
                    { value: "absolute", label: "absolute" },
                  ]}
                  onChange={(v) => onUpdate({ defaultRexPathFormat: v })}
                  label="Default Send-to-Rex Format"
                  description="Path format used by the quick @file button in the status bar and Edit menu."
                />

                <Toggle
                  checked={settings.appendTrailingSpaceOnSend}
                  onChange={(v) => onUpdate({ appendTrailingSpaceOnSend: v })}
                  label="Append Trailing Space on Send"
                  description="Add a space after the inserted path so you can immediately type instructions in Rex."
                />

                {/* Remote Rex Hosts */}
                <div className="pt-4 mt-1 border-t border-[var(--border-subtle)] space-y-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-heading)]">
                      <Server className="w-4 h-4 text-[var(--accent)]" />
                      <span>Remote Rex Hosts</span>
                    </div>
                    <div className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                      Remote machines configured in Rex appear automatically. Toggle a host off to hide its sessions and disconnect.
                    </div>
                  </div>

                  {rexHosts.length === 0 ? (
                    <div className="px-3.5 py-3 rounded-lg bg-[var(--bg-base)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] leading-relaxed">
                      No remote hosts configured in Rex yet. Run{" "}
                      <code className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] font-mono text-[var(--text-heading)]">
                        rex hosts add
                      </code>{" "}
                      in your terminal to add a remote machine.
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] divide-y divide-[var(--border-subtle)]">
                      {rexHosts.map((host) => {
                        const isHostConnecting = host.enabled && host.connecting && !host.connected;
                        const statusColor = !host.enabled
                          ? "bg-[var(--text-muted)]"
                          : host.connected
                            ? "bg-[#34d399]"
                            : isHostConnecting
                              ? "bg-[var(--accent)] animate-pulse"
                              : "bg-[#f59e0b]";
                        const statusLabel = !host.enabled
                          ? "Hidden"
                          : host.connected
                            ? "Connected"
                            : isHostConnecting
                              ? "Connecting..."
                              : "Offline";
                        const primaryEndpoint = host.endpoints?.[0] ?? "";

                        return (
                          <div
                            key={host.id || host.label}
                            className="flex items-center justify-between gap-4 px-3.5 py-3"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span className="text-[13.5px] font-medium text-[var(--text-heading)] truncate">
                                  {host.label}
                                </span>
                                <span
                                  title={isHostConnecting ? "Connecting..." : host.error || statusLabel}
                                  className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded border text-[11px] shrink-0 ${
                                    isHostConnecting
                                      ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]"
                                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                  }`}
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full ${statusColor}`} />
                                  <span>{statusLabel}</span>
                                </span>
                              </div>
                              {primaryEndpoint && (
                                <div className="text-xs font-mono text-[var(--text-muted)] truncate" title={primaryEndpoint}>
                                  {primaryEndpoint}
                                </div>
                              )}
                              {host.enabled && !host.connected && !host.connecting && host.error && (
                                <div className="text-[11.5px] text-[#f59e0b] truncate" title={host.error}>
                                  {host.error}
                                </div>
                              )}
                            </div>

                            <button
                              type="button"
                              role="switch"
                              aria-checked={host.enabled}
                              aria-label={`Toggle remote host ${host.label}`}
                              onClick={() => onToggleRemoteHost(host.label, !host.enabled)}
                              className={`inline-flex items-center w-[40px] h-[22px] p-[3px] rounded-full transition-colors shrink-0 cursor-pointer ${
                                host.enabled ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]"
                              }`}
                            >
                              <span
                                className={`block w-4 h-4 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                                  host.enabled ? "translate-x-[18px]" : "translate-x-0"
                                }`}
                              />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* AI Agent Integration */}
                <div className="pt-4 mt-4 border-t border-[var(--border-subtle)] space-y-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-heading)]">
                      <Sparkles className="w-4 h-4 text-[var(--accent)]" />
                      <span>AI Agent Integration</span>
                    </div>
                    <div className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                      Teach AI coding agents in Rex to print clickable{" "}
                      <code className="px-1 py-0.5 rounded bg-[var(--bg-elevated)] font-mono text-[11.5px] text-[var(--text-heading)]">
                        loupe://
                      </code>{" "}
                      links and open generated files directly via the OS deep-link handler.
                    </div>
                  </div>

                  {agentError && (
                    <div className="px-3 py-2 rounded-md border border-[#f59e0b]/40 bg-[#f59e0b]/10 text-xs text-[#f59e0b]">
                      {agentError}
                    </div>
                  )}

                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-1">
                    <Toggle
                      checked={Boolean(settings.useWebLinkRedirect)}
                      onChange={(v) => onUpdate({ useWebLinkRedirect: v })}
                      label="Cross-Machine & Universal HTTPS Links"
                      description="Automatically route loupe:// opens to whichever Rex device owns the pane (or an explicit &client=<device>) via https://tyler-johnson.github.io/loupe-for-rex/open/#..., while keeping local opens direct with no browser tab. Parameters stay in the # fragment and are never sent to GitHub. Turn off for strictly local-only loupe:// opens."
                    />
                  </div>

                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] divide-y divide-[var(--border-subtle)]">
                    {[
                      {
                        key: "agents",
                        title: "Agent Skill",
                        pathLabel: "~/.agents/skills/loupe",
                        fullPath: agentStatus?.agentsSkillPath ?? "",
                        description: "Codex, OpenCode, Pi, Antigravity, Gemini CLI, Copilot CLI, & other agents",
                        installed: Boolean(agentStatus?.agentsSkillInstalled),
                        outdated: Boolean(agentStatus?.agentsSkillOutdated),
                        onInstall: () => handleAgentAction("agents:install", () => InstallSkill("agents")),
                        onRemove: () => handleAgentAction("agents:remove", () => RemoveSkill("agents")),
                      },
                      {
                        key: "claude",
                        title: "Claude Code Skill",
                        pathLabel: "~/.claude/skills/loupe",
                        fullPath: agentStatus?.claudeSkillPath ?? "",
                        description: "Claude Code",
                        installed: Boolean(agentStatus?.claudeSkillInstalled),
                        outdated: Boolean(agentStatus?.claudeSkillOutdated),
                        onInstall: () => handleAgentAction("claude:install", () => InstallSkill("claude")),
                        onRemove: () => handleAgentAction("claude:remove", () => RemoveSkill("claude")),
                      },
                      {
                        key: "claude-hook",
                        title: "Claude Code SessionStart Hook",
                        pathLabel: "~/.claude/settings.json",
                        fullPath: agentStatus?.claudeSettingsPath ?? "",
                        description:
                          "Injects a tiny loupe:// context reminder automatically when running inside Rex ($REX_BLOCK set)",
                        installed: Boolean(agentStatus?.claudeHookInstalled),
                        outdated: Boolean(agentStatus?.claudeHookOutdated),
                        onInstall: () =>
                          handleAgentAction("claude-hook:install", () => InstallClaudeSessionHook()),
                        onRemove: () =>
                          handleAgentAction("claude-hook:remove", () => RemoveClaudeSessionHook()),
                      },
                    ].map((item) => {
                      const isInstalling = agentBusy === `${item.key}:install`;
                      const isRemoving = agentBusy === `${item.key}:remove`;
                      const anyBusy = agentBusy !== null;
                      const showUpdateAvailable = item.installed && item.outdated;
                      return (
                        <div
                          key={item.key}
                          className="flex items-center justify-between gap-4 px-3.5 py-3"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center flex-wrap gap-2">
                              <span className="text-[13px] font-medium text-[var(--text-heading)]">
                                {item.title}
                              </span>
                              <code
                                title={item.fullPath || item.pathLabel}
                                className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)]"
                              >
                                {item.pathLabel}
                              </code>
                              <span
                                className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded border text-[11px] shrink-0 ${
                                  showUpdateAvailable
                                    ? "bg-[#f59e0b]/10 border-[#f59e0b]/35 text-[#f59e0b]"
                                    : item.installed
                                      ? "bg-[#34d399]/10 border-[#34d399]/30 text-[#10b981]"
                                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    showUpdateAvailable
                                      ? "bg-[#f59e0b]"
                                      : item.installed
                                        ? "bg-[#34d399]"
                                        : "bg-[var(--text-muted)]"
                                  }`}
                                />
                                <span>
                                  {showUpdateAvailable
                                    ? "Update Available"
                                    : item.installed
                                      ? "Installed"
                                      : "Not installed"}
                                </span>
                              </span>
                            </div>
                            <div className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                              {item.description}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {showUpdateAvailable && (
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={item.onInstall}
                                className="px-3 py-1.5 rounded-md text-xs font-medium bg-[#f59e0b] text-[#111827] hover:brightness-105 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                {isInstalling ? "Updating..." : "Update"}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={anyBusy}
                              onClick={item.installed ? item.onRemove : item.onInstall}
                              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                item.installed
                                  ? "bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                  : "bg-[var(--accent)] text-white hover:opacity-90"
                              }`}
                            >
                              {item.installed
                                ? isRemoving
                                  ? "Removing..."
                                  : "Remove"
                                : isInstalling
                                  ? "Installing..."
                                  : "Install"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Manual Snippets */}
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      Manual Snippets
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!agentSnippets?.sessionContextPrompt}
                        onClick={() =>
                          handleCopySnippet("prompt", agentSnippets?.sessionContextPrompt ?? "")
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {copiedSnippet === "prompt" ? (
                          <Check className="w-3 h-3 text-[#34d399]" />
                        ) : (
                          <Copy className="w-3 h-3 text-[var(--text-secondary)]" />
                        )}
                        <span>
                          {copiedSnippet === "prompt"
                            ? "Copied!"
                            : "Copy AGENTS.md / CLAUDE.md snippet"}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={!agentSnippets?.claudeHookJson}
                        onClick={() =>
                          handleCopySnippet("hook", agentSnippets?.claudeHookJson ?? "")
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {copiedSnippet === "hook" ? (
                          <Check className="w-3 h-3 text-[#34d399]" />
                        ) : (
                          <Copy className="w-3 h-3 text-[var(--text-secondary)]" />
                        )}
                        <span>
                          {copiedSnippet === "hook"
                            ? "Copied!"
                            : "Copy SessionStart hook JSON"}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={!agentSnippets?.skillMarkdown}
                        onClick={() =>
                          handleCopySnippet("skill", agentSnippets?.skillMarkdown ?? "")
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {copiedSnippet === "skill" ? (
                          <Check className="w-3 h-3 text-[#34d399]" />
                        ) : (
                          <Copy className="w-3 h-3 text-[var(--text-secondary)]" />
                        )}
                        <span>
                          {copiedSnippet === "skill" ? "Copied!" : "Copy SKILL.md"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {category === "updates" && (() => {
              const displayVersion = currentVersion || updateInfo?.currentVersion || "dev";
              const formattedVersion =
                displayVersion === "dev"
                  ? "dev"
                  : displayVersion.startsWith("v")
                    ? displayVersion
                    : `v${displayVersion}`;
              const latestLabel = updateInfo?.latestVersion
                ? updateInfo.latestVersion.startsWith("v")
                  ? updateInfo.latestVersion
                  : `v${updateInfo.latestVersion}`
                : "";
              const publishedDate = updateInfo?.publishedAt
                ? (() => {
                    const d = new Date(updateInfo.publishedAt);
                    return Number.isNaN(d.getTime())
                      ? updateInfo.publishedAt
                      : d.toLocaleDateString(undefined, {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                        });
                  })()
                : "";
              const isManualLinkOnly =
                updateInfo?.installKind === "manual" &&
                !(updateInfo.assetName || "").toLowerCase().endsWith(".dmg");
              const showReleaseCard = Boolean(
                updateInfo &&
                  !updateInfo.error &&
                  updateInfo.latestVersion &&
                  (updateInfo.updateAvailable || updateInfo.isDevBuild),
              );

              return (
                <div className="space-y-4">
                  {/* Version & Check Card */}
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex items-center flex-wrap gap-2">
                          <span className="text-[14.5px] font-semibold text-[var(--text-heading)]">
                            Loupe for Rex
                          </span>
                          <code className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[11.5px] text-[var(--text-primary)]">
                            {formattedVersion}
                          </code>
                          {updateInfo && !updateInfo.error && (
                            <span
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] ${
                                updateInfo.updateAvailable
                                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]"
                                  : updateInfo.isDevBuild
                                    ? "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                    : "bg-[#34d399]/10 border-[#34d399]/30 text-[#10b981]"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  updateInfo.updateAvailable
                                    ? "bg-[var(--accent)]"
                                    : updateInfo.isDevBuild
                                      ? "bg-[var(--text-muted)]"
                                      : "bg-[#34d399]"
                                }`}
                              />
                              <span>
                                {updateInfo.updateAvailable
                                  ? `${latestLabel} available`
                                  : updateInfo.isDevBuild
                                    ? "Development build"
                                    : "Up to date"}
                              </span>
                            </span>
                          )}
                        </div>
                        <div className="text-[12.5px] text-[var(--text-secondary)]">
                          Downloads are verified with SHA-256 checksums directly from GitHub Releases.
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={checkingUpdates || installingUpdate}
                        onClick={() => void handleCheckForUpdates()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? "animate-spin" : ""}`} />
                        <span>{checkingUpdates ? "Checking..." : "Check for Updates"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleOpenReleases()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                        <span>View Releases on GitHub</span>
                      </button>
                    </div>

                    {(updateInfo?.error || updateActionError) && (
                      <div className="px-3 py-2 rounded-md border border-[#f59e0b]/40 bg-[#f59e0b]/10 text-xs text-[#f59e0b]">
                        {updateActionError || updateInfo?.error}
                      </div>
                    )}
                  </div>

                  {/* Release Preview & Installer Card */}
                  {showReleaseCard && updateInfo && (
                    <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-base)] p-4 space-y-3">
                      <div className="flex items-start justify-between gap-4">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center flex-wrap gap-2">
                            <span className="text-[13.5px] font-semibold text-[var(--text-heading)]">
                              {updateInfo.updateAvailable
                                ? `Version ${latestLabel} Available`
                                : `Latest Release: ${latestLabel}`}
                            </span>
                            {publishedDate && (
                              <span className="text-[11.5px] text-[var(--text-muted)]">
                                Released {publishedDate}
                              </span>
                            )}
                          </div>
                          {updateInfo.assetName && (
                            <div className="text-[11.5px] font-mono text-[var(--text-secondary)] truncate">
                              {updateInfo.assetName}
                              {updateInfo.assetSize > 0 ? ` (${formatBytes(updateInfo.assetSize)})` : ""}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={installingUpdate || checkingUpdates}
                          onClick={() => void handleInstallUpdate()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity shrink-0 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {installingUpdate
                              ? "Installing..."
                              : isManualLinkOnly
                                ? "Download from GitHub"
                                : "Download & Install Update"}
                          </span>
                        </button>
                      </div>

                      {updateProgress && updateProgress.stage !== "error" && (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                            <span>{updateProgress.message || "Updating..."}</span>
                            <span className="font-mono">
                              {updateProgress.stage === "downloading" && updateProgress.total > 0
                                ? `${formatBytes(updateProgress.downloaded)} / ${formatBytes(updateProgress.total)} (${updateProgress.percent}%)`
                                : `${updateProgress.percent}%`}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                              style={{ width: `${Math.max(4, Math.min(100, updateProgress.percent))}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {updateInfo.releaseNotes && (
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                            Release Notes
                          </div>
                          <div className="max-h-64 overflow-y-auto rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3.5 select-text">
                            <div className="loupe-markdown loupe-markdown-compact">
                              <ReactMarkdown
                                remarkPlugins={RELEASE_NOTES_REMARK_PLUGINS}
                                components={releaseNotesComponents}
                              >
                                {updateInfo.releaseNotes}
                              </ReactMarkdown>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Automatic Check Preference */}
                  <div className="pt-1 border-t border-[var(--border-subtle)]">
                    <Toggle
                      checked={settings.checkForUpdates}
                      onChange={(v) => onUpdate({ checkForUpdates: v })}
                      label="Automatic Update Checks (Daily)"
                      description="Quietly check GitHub Releases on startup and once a day. Updates are never downloaded or installed automatically."
                    />
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
}
