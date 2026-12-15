import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Application, Events, Window } from "@wailsio/runtime";
import { AlertCircle, FolderPlus, RefreshCw, Search, Settings } from "lucide-react";
import {
  FsDirChanged,
  FsFileChanged,
  RexStateChanged,
  UiAppCommand,
  UiOpenTarget,
  UpdateAvailable,
} from "../bindings/events";
import type {
  AgentIntegrationStatus,
  AppCommandEvent,
  AppSettings,
  DemoPresetState,
  DirChangedEvent,
  ExpandedDirEntry,
  ExplorerTreeState,
  FileChangedEvent,
  FileEntry,
  ManualRoot,
  OpenTargetRequest,
  RexState,
  UpdateInfo,
} from "../bindings/loupe-for-rex/models";
import { ConsumePendingOpenTargets } from "../bindings/loupe-for-rex/deeplinkservice";
import {
  AddManualRoot,
  CreateFile,
  CreateFolder,
  DeletePath,
  DownloadRemoteFile,
  FormatPathForRex,
  GetExplorerTreeState,
  GetManualRoots,
  ListDir,
  ListDirRemote,
  OpenWithDefaultApp,
  PickAndAddFolder,
  ReadFile,
  ReadFileRemote,
  RemoveManualRoot,
  RenamePath,
  ResolveRelativePath,
  ResolveRemoteRelativePath,
  RevealInFileManager,
  SaveExplorerTreeState,
  UnwatchFile,
  WriteFile,
  WriteFileRemote,
} from "../bindings/loupe-for-rex/fileservice";
import {
  GetDemoPreset,
  GetState,
  OpenInRex,
  Refresh,
  SendToBlock,
  SetHiddenRemoteHosts,
} from "../bindings/loupe-for-rex/rexservice";
import {
  GetSettings,
  ResetSettings,
  SaveSettings,
} from "../bindings/loupe-for-rex/settingsservice";
import {
  GetStatus as GetAgentIntegrationStatus,
  SyncInstalled as SyncAgentIntegration,
} from "../bindings/loupe-for-rex/agentintegrationservice";
import { GetLatestUpdateInfo } from "../bindings/loupe-for-rex/updateservice";
import {
  ConsumeWindowInitTab,
  OpenTabInNewWindow,
} from "../bindings/loupe-for-rex/windowservice";
import {
  targetBlockKey,
  type ContextMenuState,
  type PromptDialogState,
  type TabContextMenuState,
  type TabItem,
  type TargetRexBlock,
  type ToastMessage,
  type ViewMode,
} from "./types";
import {
  defaultViewModeForKind,
  isEditableKind,
  isMacOS,
  isModEvent,
  modKeyLabel,
  normalizePathKey,
  PINNED_TREE_SCOPE,
  scopedPathKey,
  sessionTreeScope,
  treeNodeKey,
} from "./lib/platform";
import { writeClipboardText } from "./lib/clipboard";
import { executeEditAction, initEditTargetTracking } from "./lib/editActions";
import { isLightTheme, resolveEffectiveTheme } from "./lib/themes";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { StatusBar } from "./components/StatusBar";
import { ContextMenu } from "./components/ContextMenu";
import { TabContextMenu } from "./components/TabContextMenu";
import { QuickOpenModal } from "./components/QuickOpenModal";
import { PromptModal } from "./components/PromptModal";
import { SettingsModal, type SettingsCategory } from "./components/SettingsModal";
import { CodeEditor } from "./components/viewers/CodeEditor";
import { MarkdownViewer } from "./components/viewers/MarkdownViewer";
import { HtmlPreview } from "./components/viewers/HtmlPreview";
import { PdfViewer } from "./components/viewers/PdfViewer";
import { MediaViewer } from "./components/viewers/MediaViewer";
import { BinaryView } from "./components/viewers/BinaryView";

const INITIAL_REX_STATE: RexState = {
  connecting: true,
  connected: false,
  rexFound: false,
  rexPath: "",
  error: "",
  sessions: [],
  hosts: [],
  os: typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "darwin" : "windows",
  fileManagerLabel:
    typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)
      ? "Reveal in Finder"
      : "Reveal in Explorer",
};

const DEFAULT_SETTINGS: AppSettings = {
  wordWrap: true,
  editorFontSize: 14,
  tabSize: 2,
  insertSpaces: true,
  showLineNumbers: true,
  highlightActiveLine: true,
  autoCloseBrackets: true,
  showFoldGutter: true,
  editorFontFamily:
    '"JetBrains Mono", "Cascadia Code", "SF Mono", Menlo, Consolas, ui-monospace, monospace',
  theme: "dark",
  sidebarPosition: "left",
  sidebarOpen: true,
  sidebarWidth: 290,
  pinnedCollapsed: false,
  pinnedHeight: 190,
  uiScale: 100,
  showHiddenByDefault: false,
  hideDotfiles: false,
  groupBySession: false,
  excludedFiles: [".git", ".DS_Store", "Thumbs.db", "desktop.ini"],
  markdownFontSize: 15,
  defaultMarkdownView: "preview",
  defaultHtmlView: "preview",
  defaultPdfRenderer: "pdfjs",
  imageCheckerboard: true,
  autoReloadCleanFiles: true,
  defaultRexPathFormat: "at",
  appendTrailingSpaceOnSend: true,
  hiddenRemoteHosts: [],
  useWebLinkRedirect: true,
  checkForUpdates: true,
};

function normalizeForDirContains(p: string, host: string, osName: string): string {
  const trimmed = p.trim();
  if (!trimmed) return "";
  const slashed = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!slashed) return "/";
  const isWin = host ? /^[a-zA-Z]:\//.test(slashed) || /^[a-zA-Z]:$/.test(slashed) : osName === "windows";
  return isWin ? slashed.toLowerCase() : slashed;
}

function pathWithinDir(dirPath: string, candidatePath: string, host: string, osName: string): boolean {
  const normDir = normalizeForDirContains(dirPath, host, osName);
  const normCandidate = normalizeForDirContains(candidatePath, host, osName);
  if (!normDir || !normCandidate) return false;
  if (normCandidate === normDir) return true;
  if (normDir === "/") return normCandidate.startsWith("/");
  return normCandidate.startsWith(normDir + "/");
}

export default function App() {
  const windowId = useMemo(
    () =>
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("windowId")?.trim() || ""
        : "",
    []
  );

  const [rexState, setRexState] = useState<RexState>(INITIAL_REX_STATE);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : true
  );
  const [manualRoots, setManualRoots] = useState<ManualRoot[]>([]);
  const [showIgnored, setShowIgnored] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(290);
  const [isResizing, setIsResizing] = useState(false);
  const latestSidebarWidthRef = useRef(sidebarWidth);
  latestSidebarWidthRef.current = sidebarWidth;

  const [dirCache, setDirCache] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [collapsedSessions, setCollapsedSessions] = useState<Record<string, boolean>>({});
  const [savedTreeStateRaw, setSavedTreeStateRaw] = useState<ExplorerTreeState | null | undefined>(
    undefined
  );
  const [treeStateLoaded, setTreeStateLoaded] = useState(false);
  const [hasSavedTreeState, setHasSavedTreeState] = useState(false);
  const expandedDirMetaRef = useRef<
    Record<string, { scope: string; host: string; path: string; sessionId: string; blockId: string }>
  >({});
  const treeStateHydratedRef = useRef(false);
  const treeSaveTimerRef = useRef<number | null>(null);
  const pendingRestoreLoadsRef = useRef<Set<string>>(new Set());

  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const [targetBlockMode, setTargetBlockMode] = useState<"auto" | "manual">("auto");
  const [manualBlockKey, setManualBlockKey] = useState<string>("");
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsCategory | undefined>(
    undefined
  );
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [hasAgentIntegrationUpdate, setHasAgentIntegrationUpdate] = useState(false);
  const [agentSyncNonce, setAgentSyncNonce] = useState(0);
  const [demoPreset, setDemoPreset] = useState<DemoPresetState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);
  const [promptDialog, setPromptDialog] = useState<PromptDialogState | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const recentSavesRef = useRef<Record<string, number>>({});
  const savingTabIdsRef = useRef<Set<string>>(new Set());
  const showIgnoredRef = useRef(showIgnored);
  const osNameRef = useRef(rexState.os);
  const rexStateRef = useRef(rexState);
  const dirCacheRef = useRef(dirCache);
  const expandedDirsRef = useRef(expandedDirs);
  const collapsedSessionsRef = useRef(collapsedSessions);
  const demoPresetRef = useRef(demoPreset);
  const tabsRef = useRef(tabs);
  const settingsRef = useRef(settings);

  showIgnoredRef.current = showIgnored;
  osNameRef.current = rexState.os;
  rexStateRef.current = rexState;
  dirCacheRef.current = dirCache;
  expandedDirsRef.current = expandedDirs;
  collapsedSessionsRef.current = collapsedSessions;
  demoPresetRef.current = demoPreset;
  tabsRef.current = tabs;
  settingsRef.current = settings;

  // Watch OS color scheme changes for `theme === "system"`.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  // Track last focused input / CodeMirror editor so custom menus preserve edit targets.
  useEffect(() => initEditTargetTracking(), []);

  const effectiveTheme = useMemo(
    () => resolveEffectiveTheme(settings.theme, systemPrefersDark),
    [settings.theme, systemPrefersDark]
  );
  const lightMode = useMemo(() => isLightTheme(effectiveTheme), [effectiveTheme]);

  // Apply data-theme attribute on <html> cleanly whenever theme changes.
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.classList.toggle("dark", !lightMode);
  }, [effectiveTheme, lightMode]);

  const pushToast = useCallback((text: string, tone: ToastMessage["tone"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
  }, []);

  const loadDirectory = useCallback(
    async (
      host: string,
      dirPath: string,
      ignoredOverride?: boolean,
      sessionId = "",
      blockId = ""
    ): Promise<FileEntry[]> => {
      const useIgnored = ignoredOverride ?? showIgnoredRef.current;
      const key = scopedPathKey(host, dirPath, osNameRef.current);
      try {
        const entries =
          (host
            ? await ListDirRemote(host, sessionId, blockId, dirPath, useIgnored)
            : await ListDir(dirPath, useIgnored)) ?? [];
        setDirCache((prev) => ({ ...prev, [key]: entries }));
        return entries;
      } catch {
        setDirCache((prev) => ({ ...prev, [key]: [] }));
        return [];
      }
    },
    []
  );

  const reloadExpandedDirs = useCallback(
    (ignoredOverride?: boolean) => {
      const seenPaths = new Set<string>();
      for (const [key, isOpen] of Object.entries(expandedDirsRef.current)) {
        if (!isOpen) continue;
        const meta = expandedDirMetaRef.current[key];
        if (!meta) continue;
        const pathKey = scopedPathKey(meta.host, meta.path, osNameRef.current);
        if (seenPaths.has(pathKey)) continue;
        seenPaths.add(pathKey);
        void loadDirectory(meta.host, meta.path, ignoredOverride, meta.sessionId, meta.blockId);
      }
    },
    [loadDirectory]
  );

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      const treeFilterChanged =
        patch.excludedFiles !== undefined || patch.hideDotfiles !== undefined;
      const webRedirectChanged = patch.useWebLinkRedirect !== undefined;
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        void SaveSettings(next)
          .then((saved) => {
            if (saved) setSettings(saved);
            if (treeFilterChanged) {
              reloadExpandedDirs();
            }
            if (webRedirectChanged) {
              void SyncAgentIntegration()
                .then((st) => {
                  setHasAgentIntegrationUpdate(
                    Boolean(
                      st && (st.agentsSkillOutdated || st.claudeSkillOutdated || st.claudeHookOutdated)
                    )
                  );
                  setAgentSyncNonce((n) => n + 1);
                })
                .catch(() => {
                  setAgentSyncNonce((n) => n + 1);
                });
            }
          })
          .catch(() => {});
        return next;
      });
    },
    [reloadExpandedDirs]
  );

  const handleResetSettings = useCallback(() => {
    void ResetSettings()
      .then((def) => {
        if (def) {
          setSettings(def);
          setSidebarOpen(def.sidebarOpen);
          setSidebarWidth(def.sidebarWidth);
          reloadExpandedDirs();
          void SetHiddenRemoteHosts(def.hiddenRemoteHosts ?? [])
            .then((st) => {
              if (st) setRexState(st);
            })
            .catch(() => {});
          pushToast("Settings reset to defaults", "info");
        }
      })
      .catch(() => {});
  }, [pushToast, reloadExpandedDirs]);

  const handleToggleRemoteHost = useCallback(
    (hostLabel: string, enabled: boolean) => {
      const current = settingsRef.current.hiddenRemoteHosts ?? [];
      const nextHidden = enabled
        ? current.filter((h) => h !== hostLabel)
        : Array.from(new Set([...current, hostLabel]));
      updateSettings({ hiddenRemoteHosts: nextHidden });
      void SetHiddenRemoteHosts(nextHidden)
        .then((st) => {
          if (st) setRexState(st);
          pushToast(
            enabled ? `Showing remote host ${hostLabel}` : `Hidden remote host ${hostLabel}`,
            "info"
          );
        })
        .catch((err) => {
          pushToast(err instanceof Error ? err.message : String(err), "error");
        });
    },
    [pushToast, updateSettings]
  );

  const toggleSidebarOpen = useCallback(() => {
    setSidebarOpen((prev) => {
      const next = !prev;
      updateSettings({ sidebarOpen: next });
      return next;
    });
  }, [updateSettings]);

  // Apply native WebView zoom whenever uiScale changes (92 = Small, 100 = Medium, 110 = Large).
  useEffect(() => {
    const scale = settings.uiScale || 100;
    const snapped = scale < 96 ? 92 : scale > 105 ? 110 : 100;
    void Window.SetZoom(snapped / 100).catch(() => {});
  }, [settings.uiScale]);

  const toggleWordWrap = useCallback(() => {
    const next = !settingsRef.current.wordWrap;
    updateSettings({ wordWrap: next });
    pushToast(`Word Wrap: ${next ? "On" : "Off"}`, "info");
  }, [pushToast, updateSettings]);

  // Derive flattened list of all terminal blocks across all Rex sessions (local + remote).
  const availableBlocks = useMemo<TargetRexBlock[]>(() => {
    const list: TargetRexBlock[] = [];
    for (const sess of rexState.sessions ?? []) {
      const sessHost = sess.host || "";
      for (const b of sess.blocks ?? []) {
        if (b.creatorName !== "com.superlogical.terminal") continue;
        list.push({
          host: b.host || sessHost,
          sessionId: sess.sessionId,
          sessionLabel: sess.label || sess.sessionId.slice(0, 10),
          blockId: b.blockId,
          blockLabel: b.label || "terminal",
          title: b.title || b.label || b.processName || "Terminal",
          app: b.app || "",
          processName: b.processName || "",
          cwd: b.cwd || "",
          focused: b.focused || b.blockId === sess.focusedBlockId,
        });
      }
    }
    return list;
  }, [rexState.sessions]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );

  // Smart Auto target resolution: follows active file's host/session/cwd and Rex focus.
  const autoTargetBlock = useMemo<TargetRexBlock | null>(() => {
    if (availableBlocks.length === 0) return null;

    if (activeTab) {
      const sameHostBlocks = availableBlocks.filter((b) => b.host === activeTab.host);
      if (sameHostBlocks.length > 0) {
        const directCwdBlocks = sameHostBlocks.filter(
          (b) =>
            pathWithinDir(b.cwd, activeTab.path, activeTab.host, rexState.os) ||
            (activeTab.rootPath &&
              pathWithinDir(b.cwd, activeTab.rootPath, activeTab.host, rexState.os))
        );
        if (directCwdBlocks.length > 0) {
          const focusedDirect = directCwdBlocks.find((b) => b.focused);
          if (focusedDirect) return focusedDirect;
          const directSessionIds = new Set(directCwdBlocks.map((b) => b.sessionId));
          const focusedInDirectSession = sameHostBlocks.find(
            (b) => b.focused && directSessionIds.has(b.sessionId)
          );
          if (focusedInDirectSession) return focusedInDirectSession;
          return directCwdBlocks[0];
        }

        const matchingSessionIds = new Set<string>();
        for (const sess of rexState.sessions ?? []) {
          if ((sess.host || "") !== activeTab.host) continue;
          const matchesRoot = (sess.roots ?? []).some(
            (r) =>
              pathWithinDir(r.path, activeTab.path, activeTab.host, rexState.os) ||
              (activeTab.rootPath &&
                pathWithinDir(r.path, activeTab.rootPath, activeTab.host, rexState.os))
          );
          if (matchesRoot) {
            matchingSessionIds.add(sess.sessionId);
          }
        }
        if (matchingSessionIds.size > 0) {
          const sessBlocks = sameHostBlocks.filter((b) => matchingSessionIds.has(b.sessionId));
          if (sessBlocks.length > 0) {
            return sessBlocks.find((b) => b.focused) ?? sessBlocks[0];
          }
        }
      }
    }

    if (!activeTab || !activeTab.host) {
      const localFocused = availableBlocks.find((b) => !b.host && b.focused);
      if (localFocused) return localFocused;
    } else {
      const sameHostFocused = availableBlocks.find(
        (b) => b.host === activeTab.host && b.focused
      );
      if (sameHostFocused) return sameHostFocused;
    }
    return availableBlocks.find((b) => b.focused) ?? availableBlocks[0];
  }, [availableBlocks, activeTab, rexState.sessions, rexState.os]);

  const manualTargetBlock = useMemo<TargetRexBlock | null>(() => {
    if (targetBlockMode !== "manual" || !manualBlockKey) return null;
    return availableBlocks.find((b) => targetBlockKey(b) === manualBlockKey) ?? null;
  }, [availableBlocks, targetBlockMode, manualBlockKey]);

  const effectiveTargetBlock = manualTargetBlock ?? autoTargetBlock;

  // If a manually pinned pane closes, fall back cleanly to Auto mode.
  useEffect(() => {
    if (targetBlockMode === "manual" && manualBlockKey) {
      const stillExists = availableBlocks.some((b) => targetBlockKey(b) === manualBlockKey);
      if (!stillExists) {
        setTargetBlockMode("auto");
        setManualBlockKey("");
      }
    }
  }, [availableBlocks, targetBlockMode, manualBlockKey]);

  // Local roots only for QuickOpenModal and local file creation matching (remote roots are skipped cleanly).
  const allRootPaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    const add = (p: string) => {
      const key = normalizePathKey(p, rexState.os);
      if (!seen.has(key)) {
        seen.add(key);
        paths.push(p);
      }
    };
    for (const s of rexState.sessions ?? []) {
      if (s.host) continue;
      for (const r of s.roots ?? []) {
        if (r.host) continue;
        add(r.path);
      }
    }
    for (const m of manualRoots) {
      add(m.path);
    }
    return paths;
  }, [rexState.sessions, rexState.os, manualRoots]);

  const applyAgentIntegrationStatus = useCallback((st: AgentIntegrationStatus | null | undefined) => {
    setHasAgentIntegrationUpdate(
      Boolean(st && (st.agentsSkillOutdated || st.claudeSkillOutdated || st.claudeHookOutdated))
    );
  }, []);

  const refreshAgentIntegrationStatus = useCallback(() => {
    void GetAgentIntegrationStatus()
      .then((st) => applyAgentIntegrationStatus(st))
      .catch(() => {});
  }, [applyAgentIntegrationStatus]);

  useEffect(() => {
    GetSettings()
      .then((s) => {
        if (s) {
          setSettings(s);
          setShowIgnored(s.showHiddenByDefault);
          setSidebarOpen(s.sidebarOpen);
          setSidebarWidth(s.sidebarWidth);
        }
      })
      .catch(() => {});

    GetState()
      .then((st) => {
        if (st) setRexState(st);
      })
      .catch(() => {});

    GetManualRoots()
      .then((roots) => {
        setManualRoots(roots ?? []);
      })
      .catch(() => {});

    GetExplorerTreeState()
      .then((st) => {
        setSavedTreeStateRaw(st ?? null);
      })
      .catch(() => {
        setSavedTreeStateRaw(null);
      });

    GetLatestUpdateInfo()
      .then((info) => {
        if (info) setUpdateInfo(info);
      })
      .catch(() => {});

    refreshAgentIntegrationStatus();

    const offUpdateAvailable = Events.On(UpdateAvailable, (ev) => {
      const info = ev.data as UpdateInfo;
      if (info) setUpdateInfo(info);
    });

    const offRex = Events.On(RexStateChanged, (ev) => {
      const next = ev.data as RexState;
      if (next) setRexState(next);
    });

    const offDir = Events.On(FsDirChanged, (ev) => {
      const payload = ev.data as DirChangedEvent;
      if (!payload?.dirPath) return;
      const pathKey = scopedPathKey("", payload.dirPath, osNameRef.current);
      const isAnyScopeOpen = Object.entries(expandedDirsRef.current).some(([k, isOpen]) => {
        if (!isOpen) return false;
        const meta = expandedDirMetaRef.current[k];
        if (!meta || meta.host !== "") return false;
        return scopedPathKey("", meta.path, osNameRef.current) === pathKey;
      });
      if (isAnyScopeOpen) {
        void loadDirectory("", payload.dirPath);
      }
    });

    const offFile = Events.On(FsFileChanged, (ev) => {
      const payload = ev.data as FileChangedEvent;
      if (!payload?.filePath) return;
      const key = scopedPathKey("", payload.filePath, osNameRef.current);

      const lastSave = recentSavesRef.current[key] ?? 0;
      if (Date.now() - lastSave < 650) {
        return;
      }

      const existing = tabsRef.current.find((t) => t.id === key && !t.host);
      if (!existing) return;

      if (existing.dirty || !settingsRef.current.autoReloadCleanFiles) {
        setTabs((prev) =>
          prev.map((t) => (t.id === key ? { ...t, externalChangePending: true } : t))
        );
        return;
      }

      if (payload.op === "remove") {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === key ? { ...t, error: "File was removed from disk." } : t
          )
        );
        return;
      }

      ReadFile(existing.path)
        .then((fc) => {
          if (!fc) return;
          setTabs((prev) =>
            prev.map((t) =>
              t.id === key && !t.dirty
                ? {
                    ...t,
                    size: fc.size,
                    modTime: fc.modTime,
                    kind: fc.kind,
                    localUrl: fc.localUrl,
                    encoding: fc.encoding,
                    isTooLarge: fc.isTooLarge,
                    diskContent: fc.content,
                    content: fc.content,
                    externalChangePending: false,
                    reloadNonce: t.reloadNonce + 1,
                    error: undefined,
                  }
                : t
            )
          );
        })
        .catch(() => {});
    });

    return () => {
      offRex();
      offDir();
      offFile();
      offUpdateAvailable();
    };
  }, [loadDirectory, refreshAgentIntegrationStatus]);

  const flushPersistTreeState = useCallback(
    (nextExpanded: Record<string, boolean>, nextCollapsed: Record<string, boolean>) => {
      if (windowId || demoPresetRef.current) {
        return;
      }
      const expandedList: ExpandedDirEntry[] = [];
      for (const [key, isOpen] of Object.entries(nextExpanded)) {
        if (!isOpen) continue;
        const meta = expandedDirMetaRef.current[key];
        if (!meta?.path) continue;
        expandedList.push({ scope: meta.scope || "", host: meta.host || "", path: meta.path });
      }
      const collapsedList = Object.entries(nextCollapsed)
        .filter(([, isCollapsed]) => Boolean(isCollapsed))
        .map(([key]) => key);

      void SaveExplorerTreeState({
        hasSavedState: true,
        expandedDirs: expandedList,
        collapsedSessions: collapsedList,
      }).catch(() => {});
    },
    [windowId]
  );

  const schedulePersistTreeState = useCallback(
    (nextExpanded: Record<string, boolean>, nextCollapsed: Record<string, boolean>) => {
      if (windowId || demoPresetRef.current) {
        return;
      }
      setHasSavedTreeState(true);
      if (treeSaveTimerRef.current !== null) {
        window.clearTimeout(treeSaveTimerRef.current);
      }
      treeSaveTimerRef.current = window.setTimeout(() => {
        treeSaveTimerRef.current = null;
        flushPersistTreeState(nextExpanded, nextCollapsed);
      }, 150);
    },
    [windowId, flushPersistTreeState]
  );

  useEffect(() => {
    return () => {
      if (treeSaveTimerRef.current !== null) {
        window.clearTimeout(treeSaveTimerRef.current);
        treeSaveTimerRef.current = null;
        flushPersistTreeState(expandedDirsRef.current, collapsedSessionsRef.current);
      }
    };
  }, [flushPersistTreeState]);

  // Hydrate persisted Explorer folder/session expand state once OS normalization is known.
  useEffect(() => {
    if (treeStateHydratedRef.current) return;
    if (savedTreeStateRaw === undefined || !rexState.os) return;
    treeStateHydratedRef.current = true;

    if (!demoPresetRef.current && savedTreeStateRaw?.hasSavedState) {
      const nextExpanded: Record<string, boolean> = {};
      for (const entry of savedTreeStateRaw.expandedDirs ?? []) {
        const scope = entry.scope || "";
        const host = entry.host || "";
        const dirPath = entry.path || "";
        if (!dirPath) continue;
        const key = treeNodeKey(scope, host, dirPath, rexState.os);
        expandedDirMetaRef.current[key] = { scope, host, path: dirPath, sessionId: "", blockId: "" };
        nextExpanded[key] = true;
      }

      const nextCollapsed: Record<string, boolean> = {};
      for (const sessionKey of savedTreeStateRaw.collapsedSessions ?? []) {
        if (sessionKey) {
          nextCollapsed[sessionKey] = true;
        }
      }

      setExpandedDirs((prev) => ({ ...nextExpanded, ...prev }));
      setCollapsedSessions((prev) => ({ ...nextCollapsed, ...prev }));
      setHasSavedTreeState(true);
    }

    setTreeStateLoaded(true);
  }, [savedTreeStateRaw, rexState.os]);

  // Load directory contents for restored expanded folders as their roots become visible.
  useEffect(() => {
    if (!treeStateLoaded || !rexState.os) return;

    const visibleRoots: { scope: string; host: string; path: string; sessionId: string; blockId: string }[] = [];
    if (settings.groupBySession) {
      for (const m of manualRoots) {
        visibleRoots.push({ scope: PINNED_TREE_SCOPE, host: "", path: m.path, sessionId: "", blockId: "" });
      }
      for (const s of rexState.sessions ?? []) {
        const sessionHost = s.host || "";
        if (collapsedSessions[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          visibleRoots.push({
            scope,
            host: r.host || sessionHost,
            path: r.path,
            sessionId: r.sessionId || s.sessionId,
            blockId: r.blockId || r.blockIds?.[0] || "",
          });
        }
      }
    } else {
      const seenUnified = new Set<string>();
      for (const m of manualRoots) {
        const mk = scopedPathKey("", m.path, rexState.os);
        if (seenUnified.has(mk)) continue;
        seenUnified.add(mk);
        visibleRoots.push({ scope: "", host: "", path: m.path, sessionId: "", blockId: "" });
      }
      for (const s of rexState.sessions ?? []) {
        const sessionHost = s.host || "";
        for (const r of s.roots ?? []) {
          const rootHost = r.host || sessionHost;
          const rk = scopedPathKey(rootHost, r.path, rexState.os);
          if (seenUnified.has(rk)) continue;
          seenUnified.add(rk);
          visibleRoots.push({
            scope: "",
            host: rootHost,
            path: r.path,
            sessionId: r.sessionId || s.sessionId,
            blockId: r.blockId || r.blockIds?.[0] || "",
          });
        }
      }
    }
    if (visibleRoots.length === 0) return;

    for (const [key, isOpen] of Object.entries(expandedDirs)) {
      if (!isOpen) continue;
      const meta = expandedDirMetaRef.current[key];
      if (!meta?.path) continue;
      const pathKey = scopedPathKey(meta.host, meta.path, rexState.os);
      if (dirCacheRef.current[pathKey] !== undefined) continue;
      if (pendingRestoreLoadsRef.current.has(pathKey)) continue;

      const matchingRoot = visibleRoots.find(
        (root) =>
          root.scope === meta.scope &&
          root.host === meta.host &&
          pathWithinDir(root.path, meta.path, meta.host, rexState.os)
      );
      if (!matchingRoot) continue;

      meta.sessionId = matchingRoot.sessionId;
      meta.blockId = matchingRoot.blockId;
      pendingRestoreLoadsRef.current.add(pathKey);
      void loadDirectory(meta.host, meta.path, undefined, meta.sessionId, meta.blockId).finally(
        () => {
          pendingRestoreLoadsRef.current.delete(pathKey);
        }
      );
    }
  }, [
    treeStateLoaded,
    rexState.os,
    rexState.sessions,
    manualRoots,
    collapsedSessions,
    expandedDirs,
    settings.groupBySession,
    loadDirectory,
  ]);

  useEffect(() => {
    reloadExpandedDirs(showIgnored);
  }, [showIgnored, reloadExpandedDirs]);

  const handleToggleDir = useCallback(
    (scope: string, host: string, dirPath: string, sessionId = "", blockId = "") => {
      const key = treeNodeKey(scope, host, dirPath, osNameRef.current);
      expandedDirMetaRef.current[key] = { scope, host, path: dirPath, sessionId, blockId };
      const willOpen = !expandedDirsRef.current[key];
      const nextExpanded = { ...expandedDirsRef.current, [key]: willOpen };
      expandedDirsRef.current = nextExpanded;
      setExpandedDirs(nextExpanded);
      schedulePersistTreeState(nextExpanded, collapsedSessionsRef.current);
      if (willOpen) {
        void loadDirectory(host, dirPath, undefined, sessionId, blockId);
      }
    },
    [loadDirectory, schedulePersistTreeState]
  );

  const handleToggleSession = useCallback(
    (sessionKey: string) => {
      const nextCollapsed = {
        ...collapsedSessionsRef.current,
        [sessionKey]: !collapsedSessionsRef.current[sessionKey],
      };
      collapsedSessionsRef.current = nextCollapsed;
      setCollapsedSessions(nextCollapsed);
      schedulePersistTreeState(expandedDirsRef.current, nextCollapsed);
    },
    [schedulePersistTreeState]
  );

  const expandDir = useCallback(
    (scope: string, host: string, dirPath: string, sessionId = "", blockId = "", osOverride?: string) => {
      const key = treeNodeKey(scope, host, dirPath, osOverride || osNameRef.current);
      expandedDirMetaRef.current[key] = { scope, host, path: dirPath, sessionId, blockId };
      const nextExpanded = { ...expandedDirsRef.current, [key]: true };
      expandedDirsRef.current = nextExpanded;
      setExpandedDirs(nextExpanded);
      return loadDirectory(host, dirPath, undefined, sessionId, blockId);
    },
    [loadDirectory]
  );

  const handleCollapseAllDirs = useCallback(() => {
    const os = osNameRef.current;
    const prev = expandedDirsRef.current;
    const collapsed = collapsedSessionsRef.current;

    const visibleExpandedRoots: { scope: string; host: string; path: string; key: string }[] = [];
    const visibleExpandedRootKeys = new Set<string>();
    const addVisibleRoot = (scope: string, host: string, rootPath: string) => {
      const key = treeNodeKey(scope, host, rootPath, os);
      if (prev[key] && !visibleExpandedRootKeys.has(key)) {
        visibleExpandedRootKeys.add(key);
        visibleExpandedRoots.push({ scope, host, path: rootPath, key });
      }
    };

    if (settingsRef.current.groupBySession) {
      if (!settingsRef.current.pinnedCollapsed) {
        for (const m of manualRoots) {
          addVisibleRoot(PINNED_TREE_SCOPE, "", m.path);
        }
      }
      for (const s of rexState.sessions ?? []) {
        const sessionHost = s.host || "";
        if (collapsed[`${sessionHost}::${s.sessionId}`]) continue;
        const scope = sessionTreeScope(sessionHost, s.sessionId);
        for (const r of s.roots ?? []) {
          addVisibleRoot(scope, r.host || sessionHost, r.path);
        }
      }
    } else {
      for (const m of manualRoots) {
        addVisibleRoot("", "", m.path);
      }
      for (const s of rexState.sessions ?? []) {
        const sessionHost = s.host || "";
        for (const r of s.roots ?? []) {
          addVisibleRoot("", r.host || sessionHost, r.path);
        }
      }
    }
    if (visibleExpandedRoots.length === 0) return;

    const visibleExpandedSubfolderKeys = new Set<string>();
    for (const [key, isOpen] of Object.entries(prev)) {
      if (!isOpen || visibleExpandedRootKeys.has(key)) continue;
      const meta = expandedDirMetaRef.current[key];
      if (!meta?.path) continue;
      if (
        visibleExpandedRoots.some(
          (root) =>
            root.scope === meta.scope &&
            root.host === meta.host &&
            pathWithinDir(root.path, meta.path, meta.host, os)
        )
      ) {
        visibleExpandedSubfolderKeys.add(key);
      }
    }

    const next: Record<string, boolean> = { ...prev };
    if (visibleExpandedSubfolderKeys.size > 0) {
      for (const k of visibleExpandedSubfolderKeys) {
        delete next[k];
      }
    } else {
      for (const k of visibleExpandedRootKeys) {
        delete next[k];
      }
    }
    expandedDirsRef.current = next;
    setExpandedDirs(next);
    schedulePersistTreeState(next, collapsed);
  }, [rexState.sessions, manualRoots, schedulePersistTreeState]);

  const openFile = useCallback(
    async (
      host: string,
      filePath: string,
      rootPath: string,
      forceSource = false,
      options?: {
        mode?: ViewMode;
        line?: number;
        toastOnError?: boolean;
        preview?: boolean;
        initialDirtyContent?: string;
      }
    ) => {
      const requestedMode = options?.mode;
      const requestedLine = options?.line && options.line > 0 ? Math.floor(options.line) : undefined;
      const hasInitialDirty = options?.initialDirtyContent !== undefined;
      const initialDirtyContent = options?.initialDirtyContent ?? "";
      const wantPreview = Boolean(options?.preview) && !hasInitialDirty;
      const resolveModeForKind = (kind: string, currentMode?: ViewMode): ViewMode => {
        const s = settingsRef.current;
        if (forceSource && isEditableKind(kind)) {
          return "source";
        }
        if (requestedMode) {
          if (kind === "markdown") return requestedMode;
          if (kind === "html" || kind === "svg") {
            return requestedMode === "preview" ? "preview" : "source";
          }
          if (kind === "text") return "source";
          return defaultViewModeForKind(kind);
        }
        if (requestedLine) {
          if (kind === "markdown") {
            if (currentMode === "source" || currentMode === "split") return currentMode;
            return s.defaultMarkdownView === "source" ? "source" : "split";
          }
          if (kind === "html" || kind === "svg") return "source";
          if (kind === "text") return "source";
        }
        if (currentMode) return currentMode;
        if (kind === "markdown") return s.defaultMarkdownView as ViewMode;
        if (kind === "html" || kind === "svg") return s.defaultHtmlView as ViewMode;
        return defaultViewModeForKind(kind);
      };

      const key = scopedPathKey(host, filePath, osNameRef.current);
      const existing = tabsRef.current.find((t) => t.id === key);

      if (existing) {
        setActiveTabId(key);
        const nextMode = resolveModeForKind(existing.kind, existing.viewMode);
        const shouldUpdateJump = !!(requestedLine && isEditableKind(existing.kind));
        const shouldUpdateRoot = !!(rootPath && !existing.rootPath);
        const shouldPromote = !wantPreview && !!existing.preview;
        if (nextMode !== existing.viewMode || shouldUpdateJump || shouldUpdateRoot || shouldPromote) {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === key
                ? {
                    ...t,
                    preview: shouldPromote ? false : t.preview,
                    viewMode: nextMode,
                    rootPath: shouldUpdateRoot ? rootPath : t.rootPath,
                    jumpToLine: shouldUpdateJump ? requestedLine : t.jumpToLine,
                    jumpToLineNonce: shouldUpdateJump
                      ? (t.jumpToLineNonce ?? 0) + 1
                      : t.jumpToLineNonce,
                  }
                : t
            )
          );
        }
        return;
      }

      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      const dotIdx = fileName.lastIndexOf(".");
      const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : "";

      const placeholder: TabItem = {
        id: key,
        host,
        path: filePath,
        rootPath,
        name: fileName,
        ext,
        kind: "text",
        localUrl: "",
        encoding: "UTF-8",
        size: 0,
        modTime: 0,
        isTooLarge: false,
        diskContent: "",
        content: hasInitialDirty ? initialDirtyContent : "",
        dirty: hasInitialDirty,
        preview: wantPreview,
        viewMode: forceSource ? "source" : requestedMode ?? "preview",
        externalChangePending: false,
        reloadNonce: 0,
        jumpToLine: requestedLine,
        jumpToLineNonce: requestedLine ? 1 : undefined,
        loading: true,
      };

      let replacedPreviewPath: string | null = null;
      if (wantPreview) {
        const existingPreview = tabsRef.current.find((t) => t.preview && !t.dirty);
        if (existingPreview && !existingPreview.host && existingPreview.id !== key) {
          replacedPreviewPath = existingPreview.path;
        }
      }

      setTabs((prev) => {
        const already = prev.find((t) => t.id === key);
        if (already) {
          return prev.map((t) =>
            t.id === key ? { ...t, preview: !wantPreview ? false : t.preview } : t
          );
        }
        if (wantPreview) {
          const previewIdx = prev.findIndex((t) => t.preview && !t.dirty);
          if (previewIdx !== -1) {
            const next = [...prev];
            next[previewIdx] = placeholder;
            return next;
          }
        }
        return [...prev, placeholder];
      });
      setActiveTabId(key);

      if (replacedPreviewPath) {
        void UnwatchFile(replacedPreviewPath);
      }

      try {
        const fc = host ? await ReadFileRemote(host, filePath) : await ReadFile(filePath);
        if (!fc) throw new Error("Empty file response");
        if (!tabsRef.current.some((t) => t.id === key)) {
          if (!host) {
            void UnwatchFile(fc.path);
          }
          return;
        }
        const mode = resolveModeForKind(fc.kind);

        setTabs((prev) =>
          prev.map((t) =>
            t.id === key
              ? {
                  ...t,
                  path: fc.path,
                  name: fc.name,
                  ext: fc.ext,
                  kind: fc.kind,
                  localUrl: fc.localUrl,
                  encoding: fc.encoding,
                  size: fc.size,
                  modTime: fc.modTime,
                  isTooLarge: fc.isTooLarge,
                  diskContent: fc.content,
                  content: hasInitialDirty ? initialDirtyContent : fc.content,
                  dirty: hasInitialDirty ? initialDirtyContent !== fc.content : false,
                  viewMode: mode,
                  jumpToLine: requestedLine && isEditableKind(fc.kind) ? requestedLine : undefined,
                  jumpToLineNonce: requestedLine && isEditableKind(fc.kind) ? 1 : undefined,
                  loading: false,
                  error: undefined,
                }
              : t
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (options?.toastOnError) {
          pushToast(msg, "error");
        }
        setTabs((prev) =>
          prev.map((t) => (t.id === key ? { ...t, loading: false, error: msg } : t))
        );
      }
    },
    [pushToast]
  );

  const handleOpenTarget = useCallback(
    async (req: OpenTargetRequest) => {
      const targetPath = req?.path?.trim() || "";
      if (!targetPath) {
        pushToast("Unable to open target: missing file path", "error");
        return;
      }

      const targetHost = req.host?.trim() || "";
      if (targetHost) {
        const knownHosts = rexStateRef.current.hosts ?? [];
        const matchedHost = knownHosts.find((h) => h.label === targetHost);
        if (matchedHost && !matchedHost.enabled) {
          pushToast(
            `Remote host "${targetHost}" is hidden. Enable it in Settings to open files from it.`,
            "error"
          );
          return;
        }
        if (knownHosts.length > 0 && !matchedHost) {
          pushToast(`Unknown remote host "${targetHost}"`, "error");
          return;
        }
      }

      const mode: ViewMode | undefined =
        req.mode === "preview" || req.mode === "split" || req.mode === "source"
          ? req.mode
          : undefined;
      const line = req.line && req.line > 0 ? req.line : undefined;
      const fallbackRoot =
        req.rootPath?.trim() ||
        targetPath.replace(/[\\/][^\\/]+$/, "") ||
        targetPath;

      await openFile(targetHost, targetPath, fallbackRoot, false, {
        mode,
        line,
        toastOnError: true,
      });
    },
    [openFile, pushToast]
  );

  // Bootstrap torn-off secondary windows with their initial tab payload.
  useEffect(() => {
    if (!windowId) return;
    let cancelled = false;
    void ConsumeWindowInitTab(windowId)
      .then((initTab) => {
        if (cancelled || !initTab || !initTab.path) return;
        const mode: ViewMode | undefined =
          initTab.viewMode === "preview" ||
          initTab.viewMode === "split" ||
          initTab.viewMode === "source"
            ? initTab.viewMode
            : undefined;
        const line = initTab.line && initTab.line > 0 ? initTab.line : undefined;
        const fallbackRoot =
          initTab.rootPath?.trim() ||
          initTab.path.replace(/[\\/][^\\/]+$/, "") ||
          initTab.path;
        void openFile(initTab.host || "", initTab.path, fallbackRoot, false, {
          mode,
          line,
          preview: false,
          initialDirtyContent: initTab.dirty ? initTab.content : undefined,
          toastOnError: true,
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [windowId, openFile]);

  // Listen to deep-link / CLI open-target events and drain any cold-start targets on the main window only.
  useEffect(() => {
    if (windowId) return;
    const offOpenTarget = Events.On(UiOpenTarget, (ev) => {
      const req = ev.data as OpenTargetRequest;
      if (req) {
        void handleOpenTarget(req);
      }
    });

    void ConsumePendingOpenTargets()
      .then((pending) => {
        for (const req of pending ?? []) {
          void handleOpenTarget(req);
        }
      })
      .catch(() => {});

    return () => {
      offOpenTarget();
    };
  }, [windowId, handleOpenTarget]);

  // Auto-configure tabs, expanded directories, Settings tab, and context menu when launched with --demo.
  useEffect(() => {
    if (windowId) return;
    let cancelled = false;
    void Promise.all([GetState().catch(() => null), GetDemoPreset().catch(() => null)]).then(
      async ([st, preset]) => {
        if (cancelled || !preset || !preset.active) return;

        if (st) {
          setRexState(st);
        }
        const effectiveOs = st?.os || osNameRef.current;
        if (st?.os) {
          osNameRef.current = st.os;
        }
        setDemoPreset(preset);

        const loadedDirResults = await Promise.all(
          (preset.expandedDirs ?? []).map(async (dir) => {
            const scope = settingsRef.current.groupBySession
              ? sessionTreeScope(dir.host || "", dir.sessionId || "")
              : "";
            const entries = await expandDir(
              scope,
              dir.host || "",
              dir.path,
              dir.sessionId || "",
              dir.blockId || "",
              effectiveOs
            );
            return { dir, entries };
          })
        );
        if (cancelled) return;

        const tabSpecs = preset.tabs ?? [];
        const openedKeys: string[] = [];
        for (const spec of tabSpecs) {
          if (cancelled) return;
          const mode: ViewMode | undefined =
            spec.viewMode === "preview" || spec.viewMode === "split" || spec.viewMode === "source"
              ? spec.viewMode
              : undefined;
          openedKeys.push(scopedPathKey(spec.host || "", spec.path, effectiveOs));
          await openFile(spec.host || "", spec.path, spec.rootPath || "", false, { mode });
        }

        if (!cancelled && openedKeys.length > 0) {
          const targetIdx =
            preset.activeTabIndex >= 0 && preset.activeTabIndex < openedKeys.length
              ? preset.activeTabIndex
              : 0;
          setActiveTabId(openedKeys[targetIdx]);
        }

        if (
          !cancelled &&
          (preset.openSettingsTab === "editor" ||
            preset.openSettingsTab === "appearance" ||
            preset.openSettingsTab === "viewers" ||
            preset.openSettingsTab === "rex")
        ) {
          setSettingsInitialTab(preset.openSettingsTab);
          setSettingsOpen(true);
        }

        if (!cancelled && preset.openContextMenuPath) {
          const targetHost = preset.openContextMenuHost || "";
          const targetPath = preset.openContextMenuPath;
          let matchedEntry: FileEntry | undefined;
          let matchedSessionId = "";
          let matchedBlockId = "";
          for (const { dir, entries } of loadedDirResults) {
            if ((dir.host || "") !== targetHost) continue;
            const found = entries.find((e) => e.path === targetPath);
            if (found) {
              matchedEntry = found;
              matchedSessionId = dir.sessionId || "";
              matchedBlockId = dir.blockId || "";
              break;
            }
          }

          if (!matchedEntry) {
            const name = targetPath.split(/[\\/]/).pop() || targetPath;
            const dotIdx = name.lastIndexOf(".");
            matchedEntry = {
              name,
              path: targetPath,
              isDir: false,
              size: 0,
              modTime: 0,
              ext: dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : "",
              isHidden: name.startsWith("."),
              isIgnored: false,
            };
          }

          const findRow = (): HTMLElement | null => {
            const rows = document.querySelectorAll<HTMLElement>("[data-entry-path]");
            for (const row of rows) {
              if (
                (row.dataset.entryHost || "") === targetHost &&
                row.dataset.entryPath === targetPath
              ) {
                return row;
              }
            }
            return null;
          };

          // Wait for expanded sidebar tree and editor layout to settle before reading bounds.
          await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
          if (cancelled) return;

          let rowEl = findRow();
          for (let attempt = 0; attempt < 10 && !rowEl && !cancelled; attempt++) {
            await new Promise<void>((resolve) =>
              window.requestAnimationFrame(() => resolve())
            );
            rowEl = findRow();
          }
          if (cancelled || !rowEl) return;

          rowEl.scrollIntoView({ block: "nearest" });
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
          if (cancelled) return;

          const rect = rowEl.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            setContextMenu({
              x: Math.round(rect.left + Math.min(140, rect.width * 0.6)),
              y: Math.round(rect.top + rect.height * 0.65),
              host: targetHost,
              sessionId: matchedSessionId || undefined,
              blockId: matchedBlockId || undefined,
              entry: matchedEntry,
              rootPath: preset.openContextMenuRootPath || "",
              defaultRexSubOpen: Boolean(preset.openContextMenuSubmenu),
            });
          }
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [windowId, expandDir, openFile]);

  const formatStatusBarPath = useCallback(
    (filePath: string, host: string) => {
      if (!demoPreset?.active || host || !demoPreset.localRootPath || !demoPreset.displayLocalRoot) {
        return filePath;
      }
      const normRoot = normalizePathKey(demoPreset.localRootPath, rexState.os);
      const normPath = normalizePathKey(filePath, rexState.os);
      if (normPath === normRoot) {
        return demoPreset.displayLocalRoot;
      }
      if (normPath.startsWith(normRoot + "\\") || normPath.startsWith(normRoot + "/")) {
        const suffix = filePath.slice(demoPreset.localRootPath.length);
        return demoPreset.displayLocalRoot + suffix;
      }
      return filePath;
    },
    [demoPreset, rexState.os]
  );

  const closeTab = useCallback((tabId: string, unwatch = true) => {
    const closing = tabsRef.current.find((t) => t.id === tabId);
    if (unwatch && closing && !closing.host) {
      void UnwatchFile(closing.path);
    }

    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.id !== tabId);
      setActiveTabId((curActive) => {
        if (curActive !== tabId) return curActive;
        if (next.length === 0) return null;
        return next[Math.min(idx, next.length - 1)].id;
      });
      return next;
    });
  }, []);

  const pinTab = useCallback((tabId: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId && t.preview ? { ...t, preview: false } : t))
    );
  }, []);

  const reorderTabs = useCallback((fromIndex: number, toIndex: number) => {
    setTabs((prev) => {
      if (
        fromIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex < 0 ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const detachTabToNewWindow = useCallback(
    async (tabId: string, screenX = 0, screenY = 0) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      try {
        await OpenTabInNewWindow({
          host: target.host,
          path: target.path,
          rootPath: target.rootPath,
          viewMode: target.viewMode,
          line: target.jumpToLine ?? 0,
          dirty: target.dirty,
          content: target.dirty ? target.content : "",
          screenX: Math.round(screenX),
          screenY: Math.round(screenY),
        });
        closeTab(target.id, false);
      } catch (err) {
        pushToast(
          `Could not open new window: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [closeTab, pushToast]
  );

  const closeAllTabs = useCallback(() => {
    for (const t of tabsRef.current) {
      if (!t.host) void UnwatchFile(t.path);
    }
    setTabs([]);
    setActiveTabId(null);
  }, []);

  const closeOtherTabs = useCallback((keepTabId: string) => {
    for (const t of tabsRef.current) {
      if (t.id !== keepTabId && !t.host) {
        void UnwatchFile(t.path);
      }
    }
    setTabs((prev) => prev.filter((t) => t.id === keepTabId));
    setActiveTabId(keepTabId);
  }, []);

  const closeTabsToRight = useCallback((tabId: string) => {
    const idx = tabsRef.current.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const toClose = tabsRef.current.slice(idx + 1);
    const closedIds = new Set(toClose.map((t) => t.id));
    for (const t of toClose) {
      if (!t.host) void UnwatchFile(t.path);
    }
    setTabs((prev) => prev.slice(0, idx + 1));
    setActiveTabId((cur) => (cur && closedIds.has(cur) ? tabId : cur));
  }, []);

  const closeSavedTabs = useCallback(() => {
    const toClose = tabsRef.current.filter((t) => !t.dirty);
    const remaining = tabsRef.current.filter((t) => t.dirty);
    const closedIds = new Set(toClose.map((t) => t.id));
    for (const t of toClose) {
      if (!t.host) void UnwatchFile(t.path);
    }
    setTabs(remaining);
    setActiveTabId((cur) => {
      if (cur && !closedIds.has(cur)) return cur;
      return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
    });
  }, []);

  const handleEditorChange = useCallback((tabId: string, nextValue: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const isDirty = nextValue !== t.diskContent;
        return {
          ...t,
          content: nextValue,
          dirty: isDirty,
          preview: isDirty ? false : t.preview,
        };
      })
    );
  }, []);

  const saveTab = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target || !isEditableKind(target.kind) || target.isTooLarge) return;
      if (savingTabIdsRef.current.has(tabId)) return;
      savingTabIdsRef.current.add(tabId);
      try {
        recentSavesRef.current[target.id] = Date.now();
        if (target.host) {
          await WriteFileRemote(target.host, target.path, target.content);
        } else {
          await WriteFile(target.path, target.content);
        }
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  diskContent: t.content,
                  dirty: false,
                  externalChangePending: false,
                  size: new Blob([t.content]).size,
                  reloadNonce: t.reloadNonce + 1,
                }
              : t
          )
        );
        pushToast(
          target.host ? `Saved ${target.name} (${target.host})` : `Saved ${target.name}`,
          "success"
        );
      } catch (err) {
        pushToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      } finally {
        savingTabIdsRef.current.delete(tabId);
      }
    },
    [pushToast]
  );

  const reloadTabFromDisk = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      try {
        const fc = target.host
          ? await ReadFileRemote(target.host, target.path)
          : await ReadFile(target.path);
        if (!fc) return;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  size: fc.size,
                  modTime: fc.modTime,
                  kind: fc.kind,
                  localUrl: fc.localUrl,
                  encoding: fc.encoding,
                  isTooLarge: fc.isTooLarge,
                  diskContent: fc.content,
                  content: fc.content,
                  dirty: false,
                  externalChangePending: false,
                  reloadNonce: t.reloadNonce + 1,
                  error: undefined,
                }
              : t
          )
        );
      } catch (err) {
        pushToast(`Reload failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [pushToast]
  );

  const changeViewMode = useCallback((tabId: string, mode: ViewMode) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, viewMode: mode } : t)));
  }, []);

  const cycleActiveViewMode = useCallback(() => {
    if (!activeTabId) return;
    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab) return;
    if (tab.kind === "markdown") {
      const next: ViewMode =
        tab.viewMode === "preview" ? "split" : tab.viewMode === "split" ? "source" : "preview";
      changeViewMode(tab.id, next);
    } else if (tab.kind === "html" || tab.kind === "svg") {
      changeViewMode(tab.id, tab.viewMode === "preview" ? "source" : "preview");
    }
  }, [activeTabId, changeViewMode]);

  const handleRefreshRex = useCallback(async () => {
    try {
      const st = await Refresh();
      if (st) setRexState(st);
    } catch {
      // handled in state
    }
  }, []);

  const handleAddManualFolder = useCallback(async () => {
    try {
      const added = await PickAndAddFolder();
      if (!added) return;
      const updated = await GetManualRoots();
      setManualRoots(updated ?? []);
      const scope = settingsRef.current.groupBySession ? PINNED_TREE_SCOPE : "";
      const key = treeNodeKey(scope, "", added.path, osNameRef.current);
      expandedDirMetaRef.current[key] = {
        scope,
        host: "",
        path: added.path,
        sessionId: "",
        blockId: "",
      };
      const nextExpanded = { ...expandedDirsRef.current, [key]: true };
      expandedDirsRef.current = nextExpanded;
      setExpandedDirs(nextExpanded);
      schedulePersistTreeState(nextExpanded, collapsedSessionsRef.current);
      void loadDirectory("", added.path);
    } catch (err) {
      pushToast(`Could not add folder: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  }, [loadDirectory, pushToast, schedulePersistTreeState]);

  const handlePinFolder = useCallback(
    async (dirPath: string) => {
      try {
        const added = await AddManualRoot(dirPath);
        if (!added) return;
        const updated = await GetManualRoots();
        setManualRoots(updated ?? []);
        pushToast(`Pinned ${added.name}`, "success");
      } catch (err) {
        pushToast(`Could not pin folder: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [pushToast]
  );

  const handleRemoveManualRoot = useCallback(
    async (dirPath: string) => {
      await RemoveManualRoot(dirPath);
      const updated = await GetManualRoots();
      setManualRoots(updated ?? []);
    },
    []
  );

  const handleOpenInRex = useCallback(
    async (host: string, sessionId: string, cwd: string) => {
      try {
        await OpenInRex(host, sessionId, cwd);
        const folderName = cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
        if (sessionId) {
          const sess = (rexStateRef.current.sessions ?? []).find(
            (s) => (s.host || "") === host && s.sessionId === sessionId
          );
          const sessLabel = sess?.label || sessionId.slice(0, 12);
          pushToast(`Opened pane in ${sessLabel} (${folderName})`, "success");
        } else {
          pushToast(`Opened new Rex session (${folderName})`, "success");
        }
      } catch (err) {
        pushToast(
          `Open in Rex failed: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast]
  );

  const handleDownloadRemote = useCallback(
    async (host: string, remotePath: string) => {
      try {
        const savedPath = await DownloadRemoteFile(host, remotePath);
        if (savedPath) {
          const base = savedPath.split(/[\\/]/).pop() || savedPath;
          pushToast(`Downloaded ${base}`, "success");
        }
      } catch (err) {
        pushToast(`Download failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [pushToast]
  );

  const resolveSendTargetBlock = useCallback(
    (
      fileHost: string,
      filePath?: string,
      rootPath?: string,
      contextHint?: { sessionId?: string }
    ): TargetRexBlock | null => {
      if (targetBlockMode === "manual") {
        return effectiveTargetBlock;
      }
      if (contextHint?.sessionId) {
        const sessionBlocks = availableBlocks.filter(
          (b) => b.host === fileHost && b.sessionId === contextHint.sessionId
        );
        if (sessionBlocks.length > 0) {
          return sessionBlocks.find((b) => b.focused) ?? sessionBlocks[0];
        }
      }
      if (filePath || rootPath) {
        const sameHostBlocks = availableBlocks.filter((b) => b.host === fileHost);
        if (sameHostBlocks.length > 0) {
          const directCwdBlocks = sameHostBlocks.filter(
            (b) =>
              (filePath && pathWithinDir(b.cwd, filePath, fileHost, rexState.os)) ||
              (rootPath && pathWithinDir(b.cwd, rootPath, fileHost, rexState.os))
          );
          if (directCwdBlocks.length > 0) {
            const focusedDirect = directCwdBlocks.find((b) => b.focused);
            if (focusedDirect) return focusedDirect;
            const directSessionIds = new Set(directCwdBlocks.map((b) => b.sessionId));
            const focusedInDirectSession = sameHostBlocks.find(
              (b) => b.focused && directSessionIds.has(b.sessionId)
            );
            if (focusedInDirectSession) return focusedInDirectSession;
            return directCwdBlocks[0];
          }
          const matchingSessionIds = new Set<string>();
          for (const sess of rexState.sessions ?? []) {
            if ((sess.host || "") !== fileHost) continue;
            const matchesRoot = (sess.roots ?? []).some(
              (r) =>
                (filePath && pathWithinDir(r.path, filePath, fileHost, rexState.os)) ||
                (rootPath && pathWithinDir(r.path, rootPath, fileHost, rexState.os))
            );
            if (matchesRoot) {
              matchingSessionIds.add(sess.sessionId);
            }
          }
          if (matchingSessionIds.size > 0) {
            const sessBlocks = sameHostBlocks.filter((b) => matchingSessionIds.has(b.sessionId));
            if (sessBlocks.length > 0) {
              return sessBlocks.find((b) => b.focused) ?? sessBlocks[0];
            }
          }
        }
      }
      return effectiveTargetBlock;
    },
    [availableBlocks, effectiveTargetBlock, targetBlockMode, rexState.sessions, rexState.os]
  );

  const handleSendToRex = useCallback(
    async (
      fileHost: string,
      filePath: string,
      rootPath: string,
      mode?: "at" | "relative" | "absolute",
      contextHint?: { sessionId?: string; targetBlock?: TargetRexBlock }
    ) => {
      const target =
        contextHint?.targetBlock ??
        resolveSendTargetBlock(fileHost, filePath, rootPath, contextHint);
      if (!target) {
        pushToast("No target Rex terminal block available", "error");
        return;
      }

      const useMode = mode ?? (settingsRef.current.defaultRexPathFormat as "at" | "relative" | "absolute");
      const effectiveRoot = target.host === fileHost && target.cwd ? target.cwd : rootPath;
      try {
        const formatted = await FormatPathForRex(filePath, effectiveRoot, useMode);
        const suffix = settingsRef.current.appendTrailingSpaceOnSend ? " " : "";
        await SendToBlock(target.host, target.sessionId, target.blockId, formatted + suffix);
        const targetPrefix = target.host ? `[${target.host}] ` : "";
        const targetTitle = target.title || target.blockLabel;
        pushToast(
          `Sent ${formatted} → ${targetPrefix}${targetTitle} (${target.sessionLabel})`,
          "success"
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [resolveSendTargetBlock, pushToast]
  );

  const handleCopyPath = useCallback(
    async (filePath: string, rootPath: string, mode: "at" | "relative" | "absolute") => {
      try {
        const formatted = await FormatPathForRex(filePath, rootPath, mode);
        const text = mode === "at" ? formatted : formatted.replace(/^"|"$/g, "");
        const ok = await writeClipboardText(text);
        if (ok) {
          pushToast(`Copied ${mode === "at" ? "@path" : `${mode} path`}`, "info");
        } else {
          pushToast("Clipboard copy failed", "error");
        }
      } catch {
        pushToast("Clipboard copy failed", "error");
      }
    },
    [pushToast]
  );

  // Unified command dispatcher for custom top-bar menus AND macOS native menu bar.
  const dispatchAppCommand = useCallback(
    (command: string) => {
      const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;

      switch (command) {
        case "file.open-folder":
          void handleAddManualFolder();
          break;
        case "file.quick-open":
          setQuickOpenOpen(true);
          break;
        case "file.save":
          if (curTab) void saveTab(curTab.id);
          break;
        case "file.reload":
          if (curTab) void reloadTabFromDisk(curTab.id);
          break;
        case "file.close-tab":
          if (curTab) closeTab(curTab.id);
          break;
        case "file.close-all":
          closeAllTabs();
          break;
        case "file.reveal":
          if (curTab && !curTab.host) void RevealInFileManager(curTab.path);
          break;
        case "file.open-default":
          if (curTab && !curTab.host) void OpenWithDefaultApp(curTab.path);
          break;
        case "file.download-remote":
          if (curTab?.host) void handleDownloadRemote(curTab.host, curTab.path);
          break;
        case "app.settings":
          setSettingsOpen(true);
          break;
        case "app.quit":
          void Application.Quit();
          break;
        case "edit.undo":
        case "edit.redo":
        case "edit.cut":
        case "edit.copy":
        case "edit.paste":
        case "edit.select-all":
        case "edit.find":
        case "edit.replace":
        case "edit.toggle-comment":
          void executeEditAction(command);
          break;
        case "edit.toggle-word-wrap":
          toggleWordWrap();
          break;
        case "edit.copy-relative":
          if (curTab) void handleCopyPath(curTab.path, curTab.rootPath, "relative");
          break;
        case "edit.copy-absolute":
          if (curTab) void handleCopyPath(curTab.path, curTab.rootPath, "absolute");
          break;
        case "edit.send-rex":
          if (curTab) void handleSendToRex(curTab.host, curTab.path, curTab.rootPath);
          break;
        case "view.toggle-sidebar":
          toggleSidebarOpen();
          break;
        case "view.toggle-sidebar-position":
          updateSettings({
            sidebarPosition: settingsRef.current.sidebarPosition === "right" ? "left" : "right",
          });
          break;
        case "view.toggle-hidden":
          setShowIgnored((v) => !v);
          break;
        case "view.toggle-preview":
          cycleActiveViewMode();
          break;
        case "rex.refresh":
          void handleRefreshRex();
          break;
      }
    },
    [
      activeTabId,
      handleAddManualFolder,
      handleDownloadRemote,
      saveTab,
      reloadTabFromDisk,
      closeTab,
      closeAllTabs,
      toggleWordWrap,
      handleCopyPath,
      handleSendToRex,
      toggleSidebarOpen,
      updateSettings,
      cycleActiveViewMode,
      handleRefreshRex,
    ]
  );

  // Listen to macOS native menu bar commands emitted from Go.
  useEffect(() => {
    const offCmd = Events.On(UiAppCommand, (ev) => {
      const payload = ev.data as AppCommandEvent;
      if (payload?.command) {
        dispatchAppCommand(payload.command);
      }
    });
    return () => offCmd();
  }, [dispatchAppCommand]);

  // Global cross-platform keyboard shortcuts.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        toggleWordWrap();
        return;
      }

      if (!isModEvent(e, osNameRef.current)) return;
      const key = e.key.toLowerCase();
      const mac = isMacOS(osNameRef.current);

      if (key === "f" && !e.shiftKey && !e.altKey) {
        if (!quickOpenOpen && !settingsOpen && !promptDialog) {
          const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
          const editorVisible = !!(
            curTab &&
            !curTab.loading &&
            !curTab.error &&
            !curTab.isTooLarge &&
            (curTab.kind === "text" ||
              (curTab.kind === "markdown" &&
                (curTab.viewMode === "source" || curTab.viewMode === "split")) ||
              ((curTab.kind === "html" || curTab.kind === "svg") && curTab.viewMode === "source"))
          );
          if (editorVisible) {
            e.preventDefault();
            void executeEditAction("edit.find");
            return;
          }
        }
      } else if (
        (!mac && key === "h" && !e.shiftKey && !e.altKey) ||
        (mac && key === "f" && e.altKey && !e.shiftKey)
      ) {
        if (!quickOpenOpen && !settingsOpen && !promptDialog) {
          const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
          const editorVisible = !!(
            curTab &&
            !curTab.loading &&
            !curTab.error &&
            !curTab.isTooLarge &&
            (curTab.kind === "text" ||
              (curTab.kind === "markdown" &&
                (curTab.viewMode === "source" || curTab.viewMode === "split")) ||
              ((curTab.kind === "html" || curTab.kind === "svg") && curTab.viewMode === "source"))
          );
          if (editorVisible) {
            e.preventDefault();
            void executeEditAction("edit.replace");
            return;
          }
        }
      }

      if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        setQuickOpenOpen((v) => !v);
      } else if (key === "," && !e.shiftKey) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (key === "o" && !e.shiftKey) {
        e.preventDefault();
        void handleAddManualFolder();
      } else if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        toggleSidebarOpen();
      } else if (key === "w" && !e.shiftKey) {
        if (activeTabId) {
          e.preventDefault();
          closeTab(activeTabId);
        }
      } else if (key === "s" && !e.shiftKey) {
        if (e.defaultPrevented) return;
        if (activeTabId) {
          e.preventDefault();
          void saveTab(activeTabId);
        }
      } else if (key === "v" && e.shiftKey) {
        e.preventDefault();
        cycleActiveViewMode();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeTabId,
    closeTab,
    saveTab,
    cycleActiveViewMode,
    toggleWordWrap,
    handleAddManualFolder,
    quickOpenOpen,
    settingsOpen,
    promptDialog,
    toggleSidebarOpen,
  ]);

  // Sidebar drag resize (works cleanly for both Left and Right docked positions, persists on mouseup).
  const sidebarPos = (settings.sidebarPosition === "right" ? "right" : "left") as "left" | "right";
  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      const nextWidth = sidebarPos === "right" ? window.innerWidth - e.clientX - 9 : e.clientX - 9;
      const clamped = Math.round(Math.max(200, Math.min(640, nextWidth)));
      latestSidebarWidthRef.current = clamped;
      setSidebarWidth(clamped);
    };
    const onUp = () => {
      setIsResizing(false);
      updateSettings({ sidebarWidth: latestSidebarWidthRef.current });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isResizing, sidebarPos, updateSettings]);

  const handleOpenRelativeLink = useCallback(
    async (host: string, basePath: string, rootPath: string, href: string) => {
      try {
        const targetPath = host
          ? await ResolveRemoteRelativePath(basePath, href)
          : await ResolveRelativePath(basePath, href);
        if (targetPath) {
          void openFile(host, targetPath, rootPath, false);
        }
      } catch {
        pushToast(`Could not open link: ${href}`, "error");
      }
    },
    [openFile, pushToast]
  );

  const handleCreateFile = useCallback(
    async (parentDir: string, name: string) => {
      try {
        const entry = await CreateFile(parentDir, name);
        await loadDirectory("", parentDir);
        if (entry) {
          const matchingRoot =
            allRootPaths.find((r) =>
              normalizePathKey(entry.path, osNameRef.current).startsWith(
                normalizePathKey(r, osNameRef.current)
              )
            ) || parentDir;
          void openFile("", entry.path, matchingRoot, true);
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [allRootPaths, loadDirectory, openFile, pushToast]
  );

  const handleCreateFolder = useCallback(
    async (parentDir: string, name: string) => {
      try {
        await CreateFolder(parentDir, name);
        await loadDirectory("", parentDir);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [loadDirectory, pushToast]
  );

  const handleRename = useCallback(
    async (oldPath: string, newName: string) => {
      try {
        const newPath = await RenamePath(oldPath, newName);
        const parentDir = oldPath.replace(/[\\/][^\\/]+$/, "");
        await loadDirectory("", parentDir);

        const oldKey = scopedPathKey("", oldPath, osNameRef.current);
        const newKey = scopedPathKey("", newPath, osNameRef.current);
        const newBase = newPath.split(/[\\/]/).pop() || newName;
        const dotIdx = newBase.lastIndexOf(".");
        const newExt = dotIdx >= 0 ? newBase.slice(dotIdx).toLowerCase() : "";

        setTabs((prev) =>
          prev.map((t) =>
            t.id === oldKey
              ? { ...t, id: newKey, path: newPath, name: newBase, ext: newExt }
              : t
          )
        );
        setActiveTabId((cur) => (cur === oldKey ? newKey : cur));
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [loadDirectory, pushToast]
  );

  const handleDelete = useCallback(
    async (targetPath: string) => {
      try {
        await DeletePath(targetPath);
        const parentDir = targetPath.replace(/[\\/][^\\/]+$/, "");
        await loadDirectory("", parentDir);

        const deletedKey = scopedPathKey("", targetPath, osNameRef.current);
        const affectedTabs = tabsRef.current.filter(
          (t) =>
            !t.host &&
            (t.id === deletedKey ||
              t.id.startsWith(deletedKey + "/") ||
              t.id.startsWith(deletedKey + "\\"))
        );
        for (const t of affectedTabs) {
          closeTab(t.id);
        }
        pushToast("Deleted", "info");
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [closeTab, loadDirectory, pushToast]
  );

  const mod = modKeyLabel(rexState.os);
  const canTogglePreview =
    activeTab?.kind === "markdown" || activeTab?.kind === "html" || activeTab?.kind === "svg";
  const hasEditableSourceView = !!(
    activeTab &&
    !activeTab.loading &&
    !activeTab.error &&
    !activeTab.isTooLarge &&
    (activeTab.kind === "text" ||
      (activeTab.kind === "markdown" &&
        (activeTab.viewMode === "source" || activeTab.viewMode === "split")) ||
      ((activeTab.kind === "html" || activeTab.kind === "svg") && activeTab.viewMode === "source"))
  );
  const canSave = !!(
    activeTab &&
    activeTab.dirty &&
    isEditableKind(activeTab.kind) &&
    !activeTab.isTooLarge
  );

  const sidebarElement = sidebarOpen ? (
    <Sidebar
      width={sidebarWidth}
      position={sidebarPos}
      pinnedCollapsed={settings.pinnedCollapsed}
      groupBySession={settings.groupBySession}
      osName={rexState.os}
      rexConnecting={rexState.connecting}
      rexConnected={rexState.connected}
      rexFound={rexState.rexFound}
      sessions={rexState.sessions ?? []}
      manualRoots={manualRoots}
      showIgnored={showIgnored}
      activeTabId={activeTabId}
      dirCache={dirCache}
      expandedDirs={expandedDirs}
      collapsedSessions={collapsedSessions}
      treeStateLoaded={treeStateLoaded}
      hasSavedTreeState={hasSavedTreeState}
      onToggleDir={handleToggleDir}
      onAutoExpandRoot={(scope, host, dirPath, sessionId, blockId) => {
        void expandDir(scope, host, dirPath, sessionId, blockId);
      }}
      onToggleSession={handleToggleSession}
      onSelectFile={(host, fp, rp, persistent) =>
        void openFile(host, fp, rp, false, { preview: !persistent })
      }
      onContextMenu={(e, entry, rootPath, host, sessionId, blockId) => {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          host,
          sessionId,
          blockId,
          entry,
          rootPath,
        });
      }}
      onHideRemoteHost={(host) => handleToggleRemoteHost(host, false)}
      onToggleIgnored={() => setShowIgnored((v) => !v)}
      onRefreshRex={() => void handleRefreshRex()}
      onCollapseAllDirs={handleCollapseAllDirs}
      onAddManualFolder={() => void handleAddManualFolder()}
      onRemoveManualRoot={(p) => void handleRemoveManualRoot(p)}
      onOpenQuickOpen={() => setQuickOpenOpen(true)}
      onTogglePinnedCollapsed={() =>
        updateSettings({ pinnedCollapsed: !settingsRef.current.pinnedCollapsed })
      }
    />
  ) : null;

  const resizeHandle = sidebarOpen ? (
    <div
      onMouseDown={() => setIsResizing(true)}
      className="group w-[6px] shrink-0 z-20 cursor-col-resize flex items-center justify-center py-2"
    >
      <div
        className={`w-[2px] h-full rounded-full transition-colors ${
          isResizing
            ? "bg-[var(--accent)]"
            : "bg-transparent group-hover:bg-[var(--accent)]/60"
        }`}
      />
    </div>
  ) : null;

  return (
    <div className="w-screen h-screen flex flex-col bg-[var(--bg-shell)] text-[var(--text-primary)] overflow-hidden border border-[var(--border-subtle)]">
      {/* Integrated VS Code-style Top Bar */}
      <TitleBar
        osName={rexState.os}
        fileManagerLabel={rexState.fileManagerLabel || "Reveal in File Manager"}
        activeTabName={activeTab?.name ?? null}
        hasActiveTab={!!activeTab}
        hasEditableSourceView={hasEditableSourceView}
        isRemoteActiveTab={!!activeTab?.host}
        canSave={canSave}
        hasTabs={tabs.length > 0}
        canTogglePreview={canTogglePreview}
        hasTargetRexBlock={availableBlocks.length > 0}
        sidebarOpen={sidebarOpen}
        sidebarPosition={sidebarPos}
        showIgnored={showIgnored}
        wordWrap={settings.wordWrap}
        updateAvailableVersion={updateInfo?.updateAvailable ? updateInfo.latestVersion : undefined}
        hasAgentIntegrationUpdate={!demoPreset?.active && hasAgentIntegrationUpdate}
        onCommand={dispatchAppCommand}
        onOpenQuickOpen={() => setQuickOpenOpen(true)}
        onToggleSidebar={toggleSidebarOpen}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Main body: floating rounded cards on outer shell with thin 6px margins & gap */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative px-1.5">
        {sidebarPos === "left" && (
          <>
            {sidebarElement}
            {resizeHandle}
          </>
        )}

        {/* Prevent iframes from swallowing mouse events while resizing */}
        {isResizing && <div className="fixed inset-0 z-40 cursor-col-resize" />}

        {/* Main editor / viewer card */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--bg-base)] rounded-lg border border-[var(--border-card)] overflow-hidden">
          {tabs.length > 0 && (
            <TabBar
              tabs={tabs}
              activeTabId={activeTabId}
              osName={rexState.os}
              onSelectTab={(id) => setActiveTabId(id)}
              onPinTab={pinTab}
              onCloseTab={closeTab}
              onReorderTab={reorderTabs}
              onDetachTabToNewWindow={(tabId, sx, sy) =>
                void detachTabToNewWindow(tabId, sx, sy)
              }
              onTabContextMenu={(e, tab, index) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu(null);
                setTabContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  tab,
                  tabIndex: index,
                  totalTabs: tabs.length,
                  hasCleanTabs: tabs.some((t) => !t.dirty),
                });
              }}
              onChangeViewMode={changeViewMode}
              onSaveActive={() => activeTabId && void saveTab(activeTabId)}
            />
          )}

          {/* Non-intrusive disk conflict banner when dirty buffer changed externally */}
          {activeTab?.externalChangePending && (
            <div className="flex items-center justify-between px-3.5 py-2 bg-[#f59e0b]/15 border-b border-[#f59e0b]/35 text-[13px] text-[#f59e0b] shrink-0">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>File changed on disk.</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void reloadTabFromDisk(activeTab.id)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#f59e0b]/20 hover:bg-[#f59e0b]/30 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reload</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTabs((prev) =>
                      prev.map((t) =>
                        t.id === activeTab.id ? { ...t, externalChangePending: false } : t
                      )
                    )
                  }
                  className="px-2 py-1 rounded opacity-80 hover:opacity-100 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Active tab content */}
          <div className="flex-1 min-h-0 relative overflow-hidden">
            {!activeTab ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center select-none">
                <div className="w-full max-w-md space-y-6">
                  <div className="flex flex-col items-center gap-3">
                    <img
                      src="/icon.png"
                      alt="Loupe for Rex"
                      className="w-20 h-20 opacity-85"
                    />
                    <div className="space-y-1">
                      <h1 className="text-lg font-medium tracking-tight text-[var(--text-heading)]">
                        Loupe for Rex
                      </h1>
                      <p className="text-[13px] text-[var(--text-muted)]">
                        Workspace explorer, previewer, and editor for Rex
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5 text-[13px] max-w-[290px] mx-auto">
                    {[
                      { label: "Quick Open", keys: [mod, "P"] },
                      { label: "Open Folder", keys: [mod, "O"] },
                      { label: "Toggle Sidebar", keys: [mod, "B"] },
                      { label: "Preview / Source", keys: [mod, "Shift", "V"] },
                      { label: "Settings", keys: [mod, ","] },
                    ].map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-4">
                        <span className="text-[var(--text-secondary)]">{row.label}</span>
                        <span className="flex items-center gap-1">
                          {row.keys.map((k) => (
                            <kbd
                              key={k}
                              className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-card)] text-[11.5px] font-mono leading-none text-[var(--text-secondary)]"
                            >
                              {k}
                            </kbd>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setQuickOpenOpen(true)}
                      className="flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-card)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      <span>Quick Open</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAddManualFolder()}
                      className="flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-card)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      <FolderPlus className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      <span>Open Folder</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      className="flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-card)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      <span>Settings</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : activeTab.loading ? (
              <div className="h-full flex items-center justify-center text-sm text-[var(--text-muted)]">
                Loading {activeTab.name}...
              </div>
            ) : activeTab.error ? (
              <div className="h-full flex items-center justify-center p-6">
                <div className="rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] p-5 text-center space-y-2 max-w-md">
                  <div className="text-sm font-medium text-[#ef4444]">Unable to display file</div>
                  <div className="text-xs text-[var(--text-secondary)]">{activeTab.error}</div>
                </div>
              </div>
            ) : activeTab.kind === "binary" || activeTab.isTooLarge ? (
              <BinaryView
                name={activeTab.name}
                path={activeTab.path}
                size={activeTab.size}
                isTooLarge={activeTab.isTooLarge}
                isRemote={!!activeTab.host}
                fileManagerLabel={rexState.fileManagerLabel || "Reveal in File Manager"}
                onReveal={() => void RevealInFileManager(activeTab.path)}
                onOpenDefault={() => void OpenWithDefaultApp(activeTab.path)}
                onDownloadRemote={() => void handleDownloadRemote(activeTab.host, activeTab.path)}
              />
            ) : activeTab.kind === "markdown" ? (
              <MarkdownViewer
                key={activeTab.id}
                content={activeTab.content}
                fileName={activeTab.name}
                localUrl={activeTab.localUrl}
                viewMode={activeTab.viewMode}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(mode) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, mode)
                }
                onChange={(val) => handleEditorChange(activeTab.id, val)}
                onSave={() => void saveTab(activeTab.id)}
                onChangeViewMode={(mode) => changeViewMode(activeTab.id, mode)}
                onOpenRelativeLink={(href) =>
                  void handleOpenRelativeLink(activeTab.host, activeTab.path, activeTab.rootPath, href)
                }
                onOpenExternalLink={(href) => void OpenWithDefaultApp(href)}
                onNotify={pushToast}
              />
            ) : activeTab.kind === "html" || activeTab.kind === "svg" ? (
              <HtmlPreview
                key={activeTab.id}
                kind={activeTab.kind}
                host={activeTab.host}
                filePath={activeTab.path}
                fileName={activeTab.name}
                content={activeTab.content}
                localUrl={activeTab.localUrl}
                reloadNonce={activeTab.reloadNonce}
                viewMode={activeTab.viewMode}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(mode) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, mode)
                }
                onChange={(val) => handleEditorChange(activeTab.id, val)}
                onSave={() => void saveTab(activeTab.id)}
                onReload={() => void reloadTabFromDisk(activeTab.id)}
                onViewSource={() => changeViewMode(activeTab.id, "source")}
                onOpenExternal={(target) => void OpenWithDefaultApp(target || activeTab.path)}
                onDownloadRemote={
                  activeTab.host
                    ? () => void handleDownloadRemote(activeTab.host, activeTab.path)
                    : undefined
                }
                onNotify={pushToast}
              />
            ) : activeTab.kind === "pdf" ? (
              <PdfViewer
                key={activeTab.id}
                localUrl={activeTab.localUrl}
                size={activeTab.size}
                reloadNonce={activeTab.reloadNonce}
                defaultRenderer={settings.defaultPdfRenderer as "pdfjs" | "native"}
                isRemote={!!activeTab.host}
                onOpenExternal={() => void OpenWithDefaultApp(activeTab.path)}
                onDownloadRemote={
                  activeTab.host
                    ? () => void handleDownloadRemote(activeTab.host, activeTab.path)
                    : undefined
                }
              />
            ) : activeTab.kind === "image" ||
              activeTab.kind === "video" ||
              activeTab.kind === "audio" ? (
              <MediaViewer
                key={activeTab.id}
                kind={activeTab.kind}
                name={activeTab.name}
                localUrl={activeTab.localUrl}
                size={activeTab.size}
                reloadNonce={activeTab.reloadNonce}
                defaultCheckerboard={settings.imageCheckerboard}
                isRemote={!!activeTab.host}
                onOpenExternal={() => void OpenWithDefaultApp(activeTab.path)}
                onDownloadRemote={
                  activeTab.host
                    ? () => void handleDownloadRemote(activeTab.host, activeTab.path)
                    : undefined
                }
              />
            ) : (
              <CodeEditor
                key={activeTab.id}
                value={activeTab.content}
                fileName={activeTab.name}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(mode) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, mode)
                }
                onChange={(val) => handleEditorChange(activeTab.id, val)}
                onSave={() => void saveTab(activeTab.id)}
              />
            )}
          </div>
        </main>

        {sidebarPos === "right" && (
          <>
            {resizeHandle}
            {sidebarElement}
          </>
        )}
      </div>

      {/* Bottom status bar */}
      <StatusBar
        osName={rexState.os}
        rexConnecting={rexState.connecting}
        rexConnected={rexState.connected}
        rexFound={rexState.rexFound}
        rexError={rexState.error}
        activeTab={activeTab}
        availableBlocks={availableBlocks}
        targetBlockMode={targetBlockMode}
        effectiveTargetBlock={effectiveTargetBlock}
        autoTargetBlock={autoTargetBlock}
        onSelectAutoTarget={() => {
          setTargetBlockMode("auto");
          setManualBlockKey("");
        }}
        onSelectManualBlockKey={(key) => {
          setTargetBlockMode("manual");
          setManualBlockKey(key);
        }}
        onRefreshRex={() => void handleRefreshRex()}
        onQuickSendActiveFile={() =>
          activeTab && void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath)
        }
        formatDisplayPath={formatStatusBarPath}
        updateAvailableVersion={updateInfo?.updateAvailable ? updateInfo.latestVersion : ""}
        onOpenUpdates={() => {
          setSettingsInitialTab("updates");
          setSettingsOpen(true);
        }}
      />

      {/* Custom VS Code-style Context Menu (with iframe click-shield & window blur auto-dismiss) */}
      <ContextMenu
        menu={contextMenu}
        osName={rexState.os}
        fileManagerLabel={rexState.fileManagerLabel || "Reveal in File Manager"}
        hasTargetRexBlock={availableBlocks.length > 0}
        targetRexBlock={effectiveTargetBlock}
        availableBlocks={availableBlocks}
        sessions={rexState.sessions ?? []}
        canOpenInRex={
          contextMenu
            ? contextMenu.host
              ? (rexState.hosts ?? []).some(
                  (h) => h.label === contextMenu.host && h.enabled && h.connected
                )
              : rexState.connected
            : false
        }
        isPinnedFolder={
          !!(
            contextMenu &&
            contextMenu.entry.isDir &&
            !contextMenu.host &&
            manualRoots.some(
              (m) =>
                scopedPathKey("", m.path, rexState.os) ===
                scopedPathKey("", contextMenu.entry.path, rexState.os)
            )
          )
        }
        defaultRexSubOpen={Boolean(contextMenu?.defaultRexSubOpen)}
        onClose={() => setContextMenu(null)}
        onOpen={(host, p, r, forceSrc) => void openFile(host, p, r, forceSrc)}
        onSendToRex={(host, p, r, targetBlock) =>
          void handleSendToRex(host, p, r, undefined, { targetBlock })
        }
        onOpenInRex={(host, sessionId, cwd) => void handleOpenInRex(host, sessionId, cwd)}
        onPinFolder={(p) => void handlePinFolder(p)}
        onUnpinFolder={(p) => void handleRemoveManualRoot(p)}
        onCopyPath={(p, r, mode) => void handleCopyPath(p, r, mode)}
        onReveal={(p) => void RevealInFileManager(p)}
        onOpenDefault={(p) => void OpenWithDefaultApp(p)}
        onDownloadRemote={(host, p) => void handleDownloadRemote(host, p)}
        onNewFile={(parentDir) => setPromptDialog({ kind: "new-file", parentDir })}
        onNewFolder={(parentDir) => setPromptDialog({ kind: "new-folder", parentDir })}
        onRename={(targetPath, currentName) =>
          setPromptDialog({ kind: "rename", targetPath, currentName })
        }
        onDelete={(targetPath, name, isDir) =>
          setPromptDialog({ kind: "delete", targetPath, name, isDir })
        }
      />

      {/* Tab Bar Context Menu */}
      <TabContextMenu
        menu={tabContextMenu}
        osName={rexState.os}
        fileManagerLabel={rexState.fileManagerLabel || "Reveal in File Manager"}
        hasTargetRexBlock={availableBlocks.length > 0}
        targetRexBlock={effectiveTargetBlock}
        availableBlocks={availableBlocks}
        sessions={rexState.sessions ?? []}
        onClose={() => setTabContextMenu(null)}
        onKeepOpen={pinTab}
        onMoveToNewWindow={(tabId) => void detachTabToNewWindow(tabId, 0, 0)}
        onCloseTab={closeTab}
        onCloseOthers={closeOtherTabs}
        onCloseToRight={closeTabsToRight}
        onCloseSaved={closeSavedTabs}
        onCloseAll={closeAllTabs}
        onSendToRex={(host, p, r, targetBlock) =>
          void handleSendToRex(host, p, r, undefined, { targetBlock })
        }
        onCopyPath={(p, r, mode) => void handleCopyPath(p, r, mode)}
        onReveal={(p) => void RevealInFileManager(p)}
        onOpenDefault={(p) => void OpenWithDefaultApp(p)}
        onDownloadRemote={(host, p) => void handleDownloadRemote(host, p)}
        onReload={(tabId) => void reloadTabFromDisk(tabId)}
      />

      {/* Quick Open (Mod+P) */}
      <QuickOpenModal
        open={quickOpenOpen}
        rootPaths={allRootPaths}
        showIgnored={showIgnored}
        onClose={() => setQuickOpenOpen(false)}
        onSelect={(fp, rp) => void openFile("", fp, rp, false)}
      />

      {/* Settings (Mod+,) */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        rexHosts={rexState.hosts ?? []}
        updateInfo={updateInfo}
        onUpdateInfoChange={setUpdateInfo}
        hasAgentIntegrationUpdate={!demoPreset?.active && hasAgentIntegrationUpdate}
        agentSyncNonce={agentSyncNonce}
        onAgentStatusChanged={applyAgentIntegrationStatus}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsInitialTab(undefined);
          refreshAgentIntegrationStatus();
        }}
        onUpdate={updateSettings}
        onToggleRemoteHost={handleToggleRemoteHost}
        onReset={handleResetSettings}
      />

      {/* File/Folder Create, Rename, Delete confirmation modal */}
      <PromptModal
        dialog={promptDialog}
        onClose={() => setPromptDialog(null)}
        onSubmitNewFile={(dir, name) => void handleCreateFile(dir, name)}
        onSubmitNewFolder={(dir, name) => void handleCreateFolder(dir, name)}
        onSubmitRename={(oldPath, nextName) => void handleRename(oldPath, nextName)}
        onConfirmDelete={(targetPath) => void handleDelete(targetPath)}
      />

      {/* Subtle toast stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-11 right-3.5 z-50 flex flex-col gap-1.5 pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-3.5 py-2 rounded-md border text-[13px] shadow-lg ${
                t.tone === "error"
                  ? "bg-[#dc2626] border-[#ef4444] text-white"
                  : t.tone === "success"
                    ? "bg-[#15803d] border-[#22c55e] text-white"
                    : "bg-[var(--bg-panel)] border-[var(--border-strong)] text-[var(--text-heading)]"
              }`}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
