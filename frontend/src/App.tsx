import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Application, Events, Window } from "@wailsio/runtime";
import { AlertCircle, FolderPlus, Plus, RefreshCw, Search, Settings } from "lucide-react";
import {
  FsDirChanged,
  FsFileChanged,
  RexStateChanged,
  SettingsChanged,
  UiAppCommand,
  UiOpenTarget,
  UpdateAvailable,
  WorkspacesStateChanged,
} from "../bindings/events";
import type {
  AgentIntegrationStatus,
  AppCommandEvent,
  AppSettings,
  CreateWorkspaceRequest,
  DemoPresetState,
  DirChangedEvent,
  ExpandedDirEntry,
  ExplorerTreeState,
  FileChangedEvent,
  FileEntry,
  GitChangedFile,
  GitChangesResult,
  ManualRoot,
  OpenTargetRequest,
  PersistedReviewComment,
  PersistedTab,
  RexSession,
  RexState,
  UpdateInfo,
  UpdateWorkspaceRequest,
  WindowContext,
  WorkspaceScope,
  WorkspaceSessionState,
  WorkspacesState,
} from "../bindings/loupe-for-rex/models";
import { ConsumePendingOpenTargetsForWindow } from "../bindings/loupe-for-rex/deeplinkservice";
import {
  AddManualRootForWorkspace,
  CreateFile,
  CreateFolder,
  DeletePath,
  DownloadRemoteFile,
  FormatPathForRex,
  GetExplorerTreeStateForWorkspace,
  GetManualRootsForWorkspace,
  GetWorkspaceSessionState,
  ListDir,
  ListDirRemote,
  OpenWithDefaultApp,
  PickAndAddFolderForWorkspace,
  ReadFile,
  ReadFileRemote,
  RemoveManualRootForWorkspace,
  RenamePath,
  ResolveAssetURLToTarget,
  ResolveNavigationTarget,
  ResolveRelativePath,
  ResolveRemoteRelativePath,
  RevealInFileManager,
  SaveExplorerTreeStateForWorkspace,
  SaveWorkspaceSessionState,
  UnwatchFile,
  WriteFile,
  WriteFileRemote,
} from "../bindings/loupe-for-rex/fileservice";
import {
  GetGitChanges,
  GetGitFileDiffContent,
} from "../bindings/loupe-for-rex/gitservice";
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
  CloseWorkspaceWindow,
  CreateOrOpenFolderWorkspaceFromPicker,
  CreateOrOpenWorkspace,
  FocusOrOpenMainWindow,
  GetWindowContext,
  GetWorkspacesState,
  OpenWorkspace,
  QuitApp,
  RemoveWorkspace,
  ReopenLastWorkspaceSet,
  UpdateWorkspace,
} from "../bindings/loupe-for-rex/workspaceservice";
import {
  isPreviewBrowserKind,
  targetBlockKey,
  type CompareAnchor,
  type ContextMenuState,
  type ExplorerViewMode,
  type GitDiffMode,
  type PromptDialogState,
  type ReviewComment,
  type SelectionAnchor,
  type TabContextMenuState,
  type TabDiffState,
  type TabHistoryEntry,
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
import {
  formatReviewBatchPayload,
  formatSelectionPayload,
  mapMarkdownSelectionToLines,
  parseDeepLinkBase,
} from "./lib/reviewFormat";
import { executeEditAction, initEditTargetTracking } from "./lib/editActions";
import { isLightTheme, resolveEffectiveTheme } from "./lib/themes";
import {
  filterBlocksForWorkspace,
  findFolderWorkspace,
  findHostWorkspace,
  findSessionWorkspace,
  getWorkspaceStatusBanner,
  MAIN_WORKSPACE_ID,
  sessionMatchesScope,
} from "./lib/workspaces";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { BrowserBar } from "./components/BrowserBar";
import { StatusBar } from "./components/StatusBar";
import { ContextMenu } from "./components/ContextMenu";
import { TabContextMenu } from "./components/TabContextMenu";
import { QuickOpenModal } from "./components/QuickOpenModal";
import { PromptModal } from "./components/PromptModal";
import { SettingsModal, type SettingsCategory } from "./components/SettingsModal";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { WorkspaceContextMenu, type WorkspaceMenuState } from "./components/WorkspaceContextMenu";
import { CodeEditor } from "./components/viewers/CodeEditor";
import { CodeDiffViewer } from "./components/viewers/CodeDiffViewer";
import { MarkdownViewer } from "./components/viewers/MarkdownViewer";
import { MarkdownDiffViewer } from "./components/viewers/MarkdownDiffViewer";
import { HtmlPreview } from "./components/viewers/HtmlPreview";
import { HtmlDiffViewer } from "./components/viewers/HtmlDiffViewer";
import { ImageDiffViewer } from "./components/viewers/ImageDiffViewer";
import { PdfViewer } from "./components/viewers/PdfViewer";
import { MediaViewer } from "./components/viewers/MediaViewer";
import { BinaryView } from "./components/viewers/BinaryView";
import { ReviewCommentComposer, ReviewQueueBar } from "./components/ReviewQueueBar";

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

const COMMON_WEB_TLDS = new Set([
  "com",
  "org",
  "net",
  "edu",
  "gov",
  "mil",
  "int",
  "dev",
  "app",
  "io",
  "ai",
  "co",
  "uk",
  "de",
  "fr",
  "jp",
  "ca",
  "au",
  "us",
  "nl",
  "se",
  "ch",
  "es",
  "it",
  "br",
  "in",
  "kr",
  "nz",
  "eu",
  "info",
  "biz",
  "xyz",
  "me",
  "tv",
  "gg",
  "fm",
  "site",
  "page",
  "cloud",
  "tech",
  "online",
  "store",
  "blog",
  "news",
  "wiki",
  "docs",
  "local",
  "lan",
  "internal",
  "test",
]);

const NON_URL_FILE_EXTS = new Set([
  "md",
  "mdx",
  "markdown",
  "txt",
  "log",
  "json",
  "yaml",
  "yml",
  "toml",
  "xml",
  "csv",
  "ini",
  "cfg",
  "conf",
  "env",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "go",
  "py",
  "rs",
  "rb",
  "php",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "swift",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "bat",
  "cmd",
  "sql",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
  "ico",
  "bmp",
  "avif",
  "mp4",
  "webm",
  "mov",
  "m4v",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "pdf",
  "zip",
  "tar",
  "gz",
  "exe",
  "dll",
  "so",
  "dylib",
]);

/**
 * Infers an http(s):// URL when an address bar entry wasn't found on disk as a file
 * but clearly looks like a domain, host:port, or IPv4 URL (e.g. `example.com/docs`,
 * `127.0.0.1:8080`, `www.wikipedia.org`). Avoids hijacking typo'd filenames like `notes.md`.
 */
function inferWebUrlFromInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes("\\")) return null;
  if (/^[a-zA-Z]:[/\\]/.test(trimmed) || trimmed.startsWith("/") || /^\.\.?\//.test(trimmed)) {
    return null;
  }
  if (/^(file|rex|loupe|mailto|javascript|data|blob|about):/i.test(trimmed)) {
    return null;
  }

  // Split host[:port] from path/query/hash.
  const sepIdx = trimmed.search(/[/?#]/);
  const authority = sepIdx >= 0 ? trimmed.slice(0, sepIdx) : trimmed;
  const hasPath = sepIdx >= 0;
  if (!authority) return null;

  // Separate optional :port.
  const portMatch = authority.match(/^([^:]+):(\d{1,5})$/);
  const host = (portMatch ? portMatch[1] : authority).toLowerCase();
  const port = portMatch ? Number(portMatch[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) return null;

  // IPv4 address (e.g. 127.0.0.1:8080/app or 192.168.1.10).
  const ipv4Parts = host.split(".");
  if (
    ipv4Parts.length === 4 &&
    ipv4Parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255)
  ) {
    const scheme = port === 443 ? "https" : "http";
    return `${scheme}://${trimmed}`;
  }

  // Explicit host:port (e.g. devbox:3000, api.local:8443/v1).
  if (port !== null && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
    const scheme = port === 443 || port === 8443 ? "https" : "http";
    return `${scheme}://${trimmed}`;
  }

  // Hostname with at least one dot.
  if (!host.includes(".")) return null;
  const labels = host.split(".");
  if (labels.some((l) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l))) return null;
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return null;

  const isLocalDomain = tld === "local" || tld === "lan" || tld === "internal" || tld === "test";
  const scheme = isLocalDomain ? "http" : "https";

  if (labels[0] === "www" || COMMON_WEB_TLDS.has(tld)) {
    return `${scheme}://${trimmed}`;
  }

  // Multi-label domain with a path (e.g. `docs.rs/tokio`) or 3+ labels (e.g. `sub.example.cc`)
  // as long as a bare single-segment name doesn't end in a known file extension.
  if ((hasPath || labels.length >= 3) && !NON_URL_FILE_EXTS.has(tld)) {
    return `${scheme}://${trimmed}`;
  }

  return null;
}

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
  colorScheme: "system",
  darkTheme: "dark",
  lightTheme: "light",
  sidebarPosition: "left",
  sidebarOpen: true,
  sidebarWidth: 290,
  pinnedCollapsed: false,
  pinnedHeight: 190,
  uiScale: 100,
  showHiddenByDefault: true,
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
  restoreWorkspaceWindows: true,
};

const INITIAL_WORKSPACES_STATE: WorkspacesState = {
  workspaces: [],
  openWorkspaceIds: [MAIN_WORKSPACE_ID],
  mainOpen: true,
  lastMultiWindowSet: [],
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
  const { windowId, windowInstanceId, initialWorkspaceId } = useMemo(() => {
    if (typeof window === "undefined") {
      return { windowId: "", windowInstanceId: MAIN_WORKSPACE_ID, initialWorkspaceId: MAIN_WORKSPACE_ID };
    }
    const params = new URLSearchParams(window.location.search);
    const wid = params.get("windowId")?.trim() || "";
    const inst = params.get("windowInstanceId")?.trim() || (wid ? `loupe-win-${wid}` : MAIN_WORKSPACE_ID);
    const wsId = params.get("workspaceId")?.trim() || MAIN_WORKSPACE_ID;
    return { windowId: wid, windowInstanceId: inst, initialWorkspaceId: wsId };
  }, []);

  const [windowContext, setWindowContext] = useState<WindowContext | null>(null);
  const [workspacesState, setWorkspacesState] = useState<WorkspacesState>(INITIAL_WORKSPACES_STATE);
  const [workspaceSwitcherOpen, setWorkspaceSwitcherOpen] = useState(false);
  const [workspaceSwitcherAnchor, setWorkspaceSwitcherAnchor] = useState({ left: 16, top: 42 });
  const [settingsWorkspaceId, setSettingsWorkspaceId] = useState<string | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<WorkspaceMenuState | null>(null);

  const effectiveWorkspaceId = windowContext?.workspaceId || initialWorkspaceId || MAIN_WORKSPACE_ID;
  const currentWorkspace = useMemo(() => {
    if (effectiveWorkspaceId === MAIN_WORKSPACE_ID) return null;
    const fromState = (workspacesState.workspaces ?? []).find((w) => w.id === effectiveWorkspaceId);
    return fromState ?? windowContext?.profile ?? null;
  }, [effectiveWorkspaceId, workspacesState.workspaces, windowContext?.profile]);

  const windowScope = useMemo<WorkspaceScope>(() => {
    if (currentWorkspace?.scope) return currentWorkspace.scope;
    if (windowContext?.scope) return windowContext.scope;
    return { kind: "all" };
  }, [currentWorkspace?.scope, windowContext?.scope]);

  const openWorkspaceIds = useMemo(
    () => new Set(workspacesState.openWorkspaceIds ?? []),
    [workspacesState.openWorkspaceIds]
  );

  const [rexState, setRexState] = useState<RexState>(INITIAL_REX_STATE);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : true
  );
  const [manualRoots, setManualRoots] = useState<ManualRoot[]>([]);
  const [showIgnored, setShowIgnored] = useState(true);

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

  // Git Changes, Diff & Inline Review state
  const [explorerViewMode, setExplorerViewMode] = useState<ExplorerViewMode>("files");
  const [gitChangesByRoot, setGitChangesByRoot] = useState<Record<string, GitChangesResult>>({});
  const [gitModeByRoot, setGitModeByRoot] = useState<
    Record<string, "working" | "staged" | "branch">
  >({});
  const [gitBaseRefByRoot, setGitBaseRefByRoot] = useState<Record<string, string>>({});
  const [compareAnchor, setCompareAnchor] = useState<CompareAnchor | null>(null);
  const [htmlDiffAsSource, setHtmlDiffAsSource] = useState<Record<string, boolean>>({});
  const [reviewComments, setReviewComments] = useState<ReviewComment[]>([]);
  const [pendingCommentDraft, setPendingCommentDraft] = useState<SelectionAnchor | null>(null);

  const gitModeByRootRef = useRef(gitModeByRoot);
  const gitBaseRefByRootRef = useRef(gitBaseRefByRoot);
  const gitChangesByRootRef = useRef(gitChangesByRoot);
  const allRootPathsRef = useRef<string[]>([]);
  const gitRefreshTimerRef = useRef<number | null>(null);
  gitModeByRootRef.current = gitModeByRoot;
  gitBaseRefByRootRef.current = gitBaseRefByRoot;
  gitChangesByRootRef.current = gitChangesByRoot;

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
  const [browserNavError, setBrowserNavError] = useState<string | null>(null);
  const [keptHtmlFrame, setKeptHtmlFrame] = useState<{
    tabId: string;
    kind: "html" | "web";
    host: string;
    path: string;
    rootPath: string;
    name: string;
    ext: string;
    localUrl: string;
    webUrl?: string;
    hash?: string;
    encoding: string;
    size: number;
    modTime: number;
    isTooLarge: boolean;
    diskContent: string;
    content: string;
    reloadNonce: number;
  } | null>(null);

  const newTabSeqRef = useRef(0);
  const keptHtmlFrameRef = useRef(keptHtmlFrame);
  keptHtmlFrameRef.current = keptHtmlFrame;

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
  const activeTabIdRef = useRef(activeTabId);
  const explorerViewModeRef = useRef(explorerViewMode);
  const targetBlockModeRef = useRef(targetBlockMode);
  const manualBlockKeyRef = useRef(manualBlockKey);
  const reviewCommentsRef = useRef(reviewComments);
  const sessionStateHydratedRef = useRef(false);
  const sessionSaveTimerRef = useRef<number | null>(null);
  const pendingRemoteTabsRef = useRef<Map<string, PersistedTab>>(new Map());
  const settingsRef = useRef(settings);

  showIgnoredRef.current = showIgnored;
  osNameRef.current = rexState.os;
  rexStateRef.current = rexState;
  dirCacheRef.current = dirCache;
  expandedDirsRef.current = expandedDirs;
  collapsedSessionsRef.current = collapsedSessions;
  demoPresetRef.current = demoPreset;
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  explorerViewModeRef.current = explorerViewMode;
  targetBlockModeRef.current = targetBlockMode;
  manualBlockKeyRef.current = manualBlockKey;
  reviewCommentsRef.current = reviewComments;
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
    () =>
      resolveEffectiveTheme(
        currentWorkspace?.colorScheme || settings.colorScheme || "system",
        currentWorkspace?.darkTheme || settings.darkTheme || "dark",
        currentWorkspace?.lightTheme || settings.lightTheme || "light",
        systemPrefersDark
      ),
    [
      currentWorkspace?.colorScheme,
      currentWorkspace?.darkTheme,
      currentWorkspace?.lightTheme,
      settings.colorScheme,
      settings.darkTheme,
      settings.lightTheme,
      systemPrefersDark,
    ]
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
      if (patch.showHiddenByDefault !== undefined) {
        setShowIgnored(patch.showHiddenByDefault);
      }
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
          setShowIgnored(def.showHiddenByDefault);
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

  // Derive flattened list of all terminal blocks across all Rex sessions (local + remote),
  // then isolate Send-to-Rex targets to this window's workspace scope.
  const allRexBlocks = useMemo<TargetRexBlock[]>(() => {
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

  const availableBlocks = useMemo<TargetRexBlock[]>(
    () =>
      filterBlocksForWorkspace(
        allRexBlocks,
        windowScope,
        workspacesState.workspaces ?? [],
        openWorkspaceIds,
        manualRoots,
        rexState.os
      ),
    [allRexBlocks, windowScope, workspacesState.workspaces, openWorkspaceIds, manualRoots, rexState.os]
  );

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

  // Local roots scoped to THIS window for QuickOpenModal and local file creation matching (zero cross-project noise).
  const allRootPaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    const savedWorkspaces = workspacesState.workspaces ?? [];
    const add = (p: string) => {
      const key = normalizePathKey(p, rexState.os);
      if (!seen.has(key)) {
        seen.add(key);
        paths.push(p);
      }
    };

    if (windowScope.kind === "folder") {
      if (!windowScope.host && windowScope.path) {
        add(windowScope.path);
      }
      for (const m of manualRoots) {
        add(m.path);
      }
      return paths;
    }

    if (windowScope.kind === "host") {
      if (!windowScope.host) {
        for (const s of rexState.sessions ?? []) {
          if (s.host) continue;
          for (const r of s.roots ?? []) {
            if (!r.host) add(r.path);
          }
        }
      }
      for (const m of manualRoots) {
        add(m.path);
      }
      return paths;
    }

    if (windowScope.kind === "session") {
      for (const s of rexState.sessions ?? []) {
        if (!sessionMatchesScope(s, windowScope)) continue;
        if (s.host) continue;
        for (const r of s.roots ?? []) {
          if (!r.host) add(r.path);
        }
      }
      for (const m of manualRoots) {
        add(m.path);
      }
      return paths;
    }

    // Main ("all"): only unclaimed local roots (exclude roots claimed by saved workspaces).
    for (const s of rexState.sessions ?? []) {
      if (s.host) continue;
      if (findHostWorkspace(savedWorkspaces, "") || findSessionWorkspace(savedWorkspaces, s)) {
        continue;
      }
      for (const r of s.roots ?? []) {
        if (r.host) continue;
        if (findFolderWorkspace(savedWorkspaces, "", r.path, rexState.os)) continue;
        add(r.path);
      }
    }
    for (const m of manualRoots) {
      if (findFolderWorkspace(savedWorkspaces, "", m.path, rexState.os)) continue;
      add(m.path);
    }
    return paths;
  }, [rexState.sessions, rexState.os, manualRoots, windowScope, workspacesState.workspaces]);

  allRootPathsRef.current = allRootPaths;

  const refreshGitChangesForRoot = useCallback(
    async (
      rootPath: string,
      modeOverride?: "working" | "staged" | "branch",
      baseRefOverride?: string
    ) => {
      if (!rootPath) return;
      const key = scopedPathKey("", rootPath, osNameRef.current);
      const mode = modeOverride ?? gitModeByRootRef.current[key] ?? "working";
      const baseRef = baseRefOverride !== undefined ? baseRefOverride : (gitBaseRefByRootRef.current[key] ?? "");
      try {
        const res = await GetGitChanges(rootPath, mode, baseRef);
        if (res) {
          setGitChangesByRoot((prev) => ({ ...prev, [key]: res }));
        }
      } catch {
        // ignore transient git errors
      }
    },
    []
  );

  const refreshAllGitChanges = useCallback(
    (specificRoot?: string) => {
      if (specificRoot) {
        void refreshGitChangesForRoot(specificRoot);
        return;
      }
      for (const r of allRootPathsRef.current) {
        void refreshGitChangesForRoot(r);
      }
    },
    [refreshGitChangesForRoot]
  );

  const scheduleGitRefresh = useCallback(() => {
    if (gitRefreshTimerRef.current !== null) {
      window.clearTimeout(gitRefreshTimerRef.current);
    }
    gitRefreshTimerRef.current = window.setTimeout(() => {
      gitRefreshTimerRef.current = null;
      refreshAllGitChanges();
    }, 350);
  }, [refreshAllGitChanges]);

  useEffect(() => {
    refreshAllGitChanges();
  }, [allRootPaths, refreshAllGitChanges]);

  useEffect(() => {
    return () => {
      if (gitRefreshTimerRef.current !== null) {
        window.clearTimeout(gitRefreshTimerRef.current);
      }
    };
  }, []);

  const gitStatusByPath = useMemo<Record<string, GitChangedFile>>(() => {
    const map: Record<string, GitChangedFile> = {};
    for (const info of Object.values(gitChangesByRoot)) {
      if (!info?.isRepo) continue;
      for (const f of info.files ?? []) {
        map[scopedPathKey("", f.path, rexState.os)] = f;
      }
    }
    return map;
  }, [gitChangesByRoot, rexState.os]);

  const findGitInfoForPath = useCallback(
    (filePath: string, rootPath?: string): GitChangesResult | null => {
      if (!filePath && !rootPath) return null;
      if (rootPath) {
        const rk = scopedPathKey("", rootPath, osNameRef.current);
        const direct = gitChangesByRootRef.current[rk];
        if (direct?.isRepo) return direct;
      }
      let best: GitChangesResult | null = null;
      for (const info of Object.values(gitChangesByRootRef.current)) {
        if (!info?.isRepo || !info.repoRoot) continue;
        if (
          (filePath && pathWithinDir(info.repoRoot, filePath, "", osNameRef.current)) ||
          (rootPath && pathWithinDir(info.repoRoot, rootPath, "", osNameRef.current))
        ) {
          if (!best || info.repoRoot.length > best.repoRoot.length) {
            best = info;
          }
        }
      }
      return best;
    },
    []
  );

  const handleChangeGitModeForRoot = useCallback(
    (rootPath: string, mode: "working" | "staged" | "branch") => {
      const key = scopedPathKey("", rootPath, osNameRef.current);
      gitModeByRootRef.current = { ...gitModeByRootRef.current, [key]: mode };
      setGitModeByRoot((prev) => ({ ...prev, [key]: mode }));
      void refreshGitChangesForRoot(rootPath, mode);
    },
    [refreshGitChangesForRoot]
  );

  const handleChangeGitBaseRefForRoot = useCallback(
    (rootPath: string, baseRef: string) => {
      const key = scopedPathKey("", rootPath, osNameRef.current);
      gitBaseRefByRootRef.current = { ...gitBaseRefByRootRef.current, [key]: baseRef };
      setGitBaseRefByRoot((prev) => ({ ...prev, [key]: baseRef }));
      void refreshGitChangesForRoot(rootPath, "branch", baseRef);
    },
    [refreshGitChangesForRoot]
  );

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

    GetWindowContext(windowInstanceId)
      .then((ctx) => {
        if (ctx) setWindowContext(ctx);
      })
      .catch(() => {});

    GetWorkspacesState()
      .then((st) => {
        if (st) setWorkspacesState(st);
      })
      .catch(() => {});

    GetState()
      .then((st) => {
        if (st) setRexState(st);
      })
      .catch(() => {});

    GetManualRootsForWorkspace(initialWorkspaceId)
      .then((roots) => {
        setManualRoots(roots ?? []);
      })
      .catch(() => {});

    GetExplorerTreeStateForWorkspace(initialWorkspaceId)
      .then((st) => {
        setSavedTreeStateRaw(st ?? null);
      })
      .catch(() => {
        setSavedTreeStateRaw(null);
      });

    // Hydrate persisted tabs, view modes, git selections, target pane, and review comments.
    if (!windowId) {
      GetWorkspaceSessionState(initialWorkspaceId)
        .then(async (saved) => {
          if (!saved || !saved.hasSavedState || demoPresetRef.current?.active) {
            return;
          }

          if (saved.explorerViewMode === "changes") {
            setExplorerViewMode("changes");
          }
          if (saved.gitModeByRoot && Object.keys(saved.gitModeByRoot).length > 0) {
            const validModes: Record<string, "working" | "staged" | "branch"> = {};
            for (const [k, v] of Object.entries(saved.gitModeByRoot)) {
              if (v === "working" || v === "staged" || v === "branch") {
                validModes[k] = v;
              }
            }
            if (Object.keys(validModes).length > 0) {
              setGitModeByRoot((prev) => ({ ...validModes, ...prev }));
            }
          }
          if (saved.gitBaseRefByRoot && Object.keys(saved.gitBaseRefByRoot).length > 0) {
            const validRefs: Record<string, string> = {};
            for (const [k, v] of Object.entries(saved.gitBaseRefByRoot)) {
              if (typeof v === "string" && v.trim()) {
                validRefs[k] = v;
              }
            }
            if (Object.keys(validRefs).length > 0) {
              setGitBaseRefByRoot((prev) => ({ ...validRefs, ...prev }));
            }
          }
          if (saved.targetBlockMode === "manual" && saved.manualTargetKey) {
            setTargetBlockMode("manual");
            setManualBlockKey(saved.manualTargetKey);
          }
          if (saved.reviewComments && saved.reviewComments.length > 0) {
            const restoredComments: ReviewComment[] = saved.reviewComments.map((c) => ({
              id: c.id,
              host: c.host || "",
              path: c.path,
              rootPath: c.rootPath || "",
              fileName: c.fileName || c.path.split(/[\\/]/).pop() || c.path,
              startLine: c.startLine || undefined,
              endLine: c.endLine || undefined,
              heading: c.heading || undefined,
              page: c.page || undefined,
              diffSide:
                c.diffSide === "original" || c.diffSide === "modified" ? c.diffSide : undefined,
              diffBaseLabel: c.diffBaseLabel || undefined,
              selectedText: c.selectedText || undefined,
              body: c.body,
              createdAt: c.createdAt || Date.now(),
            }));
            setReviewComments((prev) => (prev.length > 0 ? prev : restoredComments));
          }

          const savedTabs = saved.tabs ?? [];
          if (savedTabs.length === 0) return;

          const curOs = osNameRef.current;
          const restoredEntries = await Promise.all(
            savedTabs.map(async (pt, idx): Promise<{ tab: TabItem; origIndex: number } | null> => {
              const scrollX = pt.scrollX || 0;
              const scrollY = pt.scrollY || 0;
              const kind = pt.kind || (pt.webUrl ? "web" : pt.path ? "file" : "newtab");

              if (kind === "newtab") {
                const id = `newtab::${++newTabSeqRef.current}`;
                return {
                  origIndex: idx,
                  tab: {
                    id,
                    host: "",
                    path: "",
                    rootPath: "",
                    name: pt.name || "New Tab",
                    ext: "",
                    kind: "newtab",
                    localUrl: "",
                    encoding: "",
                    size: 0,
                    modTime: 0,
                    isTooLarge: false,
                    diskContent: "",
                    content: "",
                    dirty: false,
                    preview: false,
                    viewMode: "preview",
                    externalChangePending: false,
                    reloadNonce: 0,
                    history: [{ kind: "newtab", host: "", path: "", rootPath: "", scrollX: 0, scrollY: 0 }],
                    historyIndex: 0,
                    loading: false,
                  },
                };
              }

              if (kind === "web" && pt.webUrl) {
                const id = `web::${++newTabSeqRef.current}`;
                let displayName = pt.name || pt.webUrl;
                if (!pt.name) {
                  try {
                    const u = new URL(pt.webUrl);
                    displayName = u.host || pt.webUrl;
                  } catch {
                    displayName = pt.webUrl;
                  }
                }
                return {
                  origIndex: idx,
                  tab: {
                    id,
                    host: "",
                    path: "",
                    rootPath: "",
                    name: displayName,
                    ext: "",
                    kind: "web",
                    localUrl: "",
                    webUrl: pt.webUrl,
                    hash: pt.hash || "",
                    encoding: "",
                    size: 0,
                    modTime: 0,
                    isTooLarge: false,
                    diskContent: "",
                    content: "",
                    dirty: false,
                    preview: Boolean(pt.preview),
                    viewMode: "preview",
                    externalChangePending: false,
                    reloadNonce: 0,
                    history: [
                      {
                        kind: "web",
                        host: "",
                        path: "",
                        rootPath: "",
                        webUrl: pt.webUrl,
                        hash: pt.hash || "",
                        scrollX,
                        scrollY,
                      },
                    ],
                    historyIndex: 0,
                    scrollRestoreNonce: scrollX > 0 || scrollY > 0 ? 1 : 0,
                    loading: false,
                  },
                };
              }

              if (!pt.path) return null;
              const tabId = scopedPathKey(pt.host || "", pt.path, curOs);
              const fallbackName = pt.name || pt.path.split(/[\\/]/).pop() || pt.path;
              const dotIdx = fallbackName.lastIndexOf(".");
              const fallbackExt = dotIdx >= 0 ? fallbackName.slice(dotIdx).toLowerCase() : "";

              // Remote file tab: create placeholder immediately & hydrate once Rex connects.
              if (pt.host) {
                pendingRemoteTabsRef.current.set(tabId, pt);
                const requestedMode = (pt.viewMode as ViewMode) || "preview";
                return {
                  origIndex: idx,
                  tab: {
                    id: tabId,
                    host: pt.host,
                    path: pt.path,
                    rootPath: pt.rootPath || "",
                    name: fallbackName,
                    ext: fallbackExt,
                    kind: "text",
                    localUrl: "",
                    hash: pt.hash || "",
                    encoding: "UTF-8",
                    size: 0,
                    modTime: 0,
                    isTooLarge: false,
                    diskContent: "",
                    content: "",
                    dirty: false,
                    preview: Boolean(pt.preview),
                    viewMode: requestedMode,
                    externalChangePending: false,
                    reloadNonce: 0,
                    history: [
                      {
                        kind: "file",
                        host: pt.host,
                        path: pt.path,
                        rootPath: pt.rootPath || "",
                        hash: pt.hash || "",
                        scrollX,
                        scrollY,
                      },
                    ],
                    historyIndex: 0,
                    scrollRestoreNonce: scrollX > 0 || scrollY > 0 ? 1 : 0,
                    loading: true,
                  },
                };
              }

              // Local file tab (normal, git diff, or 2-file compare).
              const wantsDiff = pt.viewMode === "diff" || pt.viewMode === "rich-diff";
              const effRoot = pt.rootPath || pt.path.replace(/[\\/][^\\/]+$/, "");
              let fc: Awaited<ReturnType<typeof ReadFile>> = null;
              try {
                fc = await ReadFile(pt.path);
              } catch {
                fc = null;
              }

              let restoredDiff: TabDiffState | undefined = undefined;
              if (wantsDiff) {
                if (pt.diffMode === "compare" && pt.comparePath) {
                  try {
                    const baseFc = await ReadFile(pt.comparePath);
                    if (baseFc && fc) {
                      restoredDiff = {
                        mode: "compare",
                        baseRef: pt.comparePath,
                        baseRefResolved: pt.comparePath,
                        baseLabel:
                          pt.compareName || pt.comparePath.split(/[\\/]/).pop() || pt.comparePath,
                        originalContent: baseFc.content ?? "",
                        modifiedContent: fc.content ?? "",
                        originalExists: true,
                        modifiedExists: true,
                        baseAssetUrl: baseFc.localUrl || "",
                        workingAssetUrl: fc.localUrl || "",
                        isBinary: baseFc.kind === "binary" || fc.kind === "binary",
                        isTooLarge: Boolean(baseFc.isTooLarge || fc.isTooLarge),
                        readOnlyModified: false,
                        comparePath: pt.comparePath,
                        compareName:
                          pt.compareName || pt.comparePath.split(/[\\/]/).pop() || pt.comparePath,
                        loading: false,
                      };
                    }
                  } catch {
                    // Fall back to regular file if compare base is gone.
                  }
                } else {
                  const gitMode =
                    pt.diffMode === "staged" || pt.diffMode === "branch" ? pt.diffMode : "working";
                  try {
                    const diffData = await GetGitFileDiffContent(
                      effRoot,
                      pt.path,
                      gitMode,
                      pt.diffBaseRef || ""
                    );
                    if (diffData) {
                      restoredDiff = {
                        mode: (diffData.mode as GitDiffMode) || gitMode,
                        baseRef: diffData.baseRef || pt.diffBaseRef || "",
                        baseRefResolved: diffData.baseRefResolved || "",
                        baseLabel: diffData.baseLabel || diffData.baseRef || "HEAD",
                        originalContent: diffData.originalContent ?? "",
                        modifiedContent: diffData.modifiedContent ?? "",
                        originalExists: Boolean(diffData.originalExists),
                        modifiedExists: Boolean(diffData.modifiedExists),
                        baseAssetUrl: diffData.baseAssetUrl || "",
                        workingAssetUrl: diffData.workingAssetUrl || "",
                        isBinary: Boolean(diffData.isBinary),
                        isTooLarge: Boolean(diffData.isTooLarge),
                        readOnlyModified: Boolean(diffData.readOnlyModified),
                        oldRelPath: diffData.oldRelPath || undefined,
                        loading: false,
                      };
                      // Deleted git file: synthesize read-only diff tab even when absent from disk.
                      if (!fc && restoredDiff.originalExists) {
                        return {
                          origIndex: idx,
                          tab: {
                            id: tabId,
                            host: "",
                            path: diffData.filePath || pt.path,
                            rootPath: diffData.repoRoot || effRoot,
                            name: diffData.name || fallbackName,
                            ext: diffData.ext || fallbackExt,
                            kind: (diffData.kind || "text") as TabItem["kind"],
                            localUrl: diffData.workingAssetUrl || "",
                            encoding: diffData.isBinary ? "Binary" : "UTF-8",
                            size: 0,
                            modTime: 0,
                            isTooLarge: Boolean(diffData.isTooLarge),
                            diskContent: "",
                            content: "",
                            dirty: false,
                            preview: Boolean(pt.preview),
                            viewMode: (pt.viewMode as ViewMode) || "diff",
                            diff: restoredDiff,
                            externalChangePending: false,
                            reloadNonce: 0,
                            history: [
                              {
                                kind: "file",
                                host: "",
                                path: diffData.filePath || pt.path,
                                rootPath: diffData.repoRoot || effRoot,
                                scrollX,
                                scrollY,
                              },
                            ],
                            historyIndex: 0,
                            scrollRestoreNonce: scrollX > 0 || scrollY > 0 ? 1 : 0,
                            loading: false,
                          },
                        };
                      }
                    }
                  } catch {
                    // Fall back to regular file view if git diff fails.
                  }
                }
              }

              // Skip deleted non-diff local files cleanly instead of showing broken tabs.
              if (!fc) return null;

              const defaultMode: ViewMode =
                fc.kind === "markdown"
                  ? ((settingsRef.current.defaultMarkdownView as ViewMode) || "preview")
                  : fc.kind === "html" || fc.kind === "svg"
                    ? ((settingsRef.current.defaultHtmlView as ViewMode) || "preview")
                    : defaultViewModeForKind(fc.kind);
              let resolvedMode: ViewMode = (pt.viewMode as ViewMode) || defaultMode;
              if ((resolvedMode === "diff" || resolvedMode === "rich-diff") && !restoredDiff) {
                resolvedMode = defaultMode;
              }

              return {
                origIndex: idx,
                tab: {
                  id: tabId,
                  host: "",
                  path: fc.path,
                  rootPath: effRoot,
                  name: fc.name,
                  ext: fc.ext,
                  kind: fc.kind,
                  localUrl: fc.localUrl,
                  hash: pt.hash || "",
                  encoding: fc.encoding,
                  size: fc.size,
                  modTime: fc.modTime,
                  isTooLarge: fc.isTooLarge,
                  diskContent: fc.content,
                  content: fc.content,
                  dirty: false,
                  preview: Boolean(pt.preview),
                  viewMode: resolvedMode,
                  diff: restoredDiff,
                  externalChangePending: false,
                  reloadNonce: 0,
                  history: [
                    {
                      kind: "file",
                      host: "",
                      path: fc.path,
                      rootPath: effRoot,
                      hash: pt.hash || "",
                      scrollX,
                      scrollY,
                    },
                  ],
                  historyIndex: 0,
                  scrollRestoreNonce: scrollX > 0 || scrollY > 0 ? 1 : 0,
                  loading: false,
                },
              };
            })
          );

          const validRestored = restoredEntries.filter(
            (e): e is { tab: TabItem; origIndex: number } => e !== null
          );
          if (validRestored.length === 0) return;

          // Pick restored active tab (matching saved.activeTabIndex if it survived, else nearest).
          let desiredActiveId: string | null = null;
          if (saved.activeTabIndex >= 0) {
            const exact = validRestored.find((e) => e.origIndex === saved.activeTabIndex);
            desiredActiveId =
              exact?.tab.id ??
              validRestored[Math.min(saved.activeTabIndex, validRestored.length - 1)].tab.id;
          } else {
            desiredActiveId = validRestored[validRestored.length - 1].tab.id;
          }

          setTabs((prev) => {
            const existingIds = new Set(prev.map((t) => t.id));
            const toPrepend = validRestored
              .map((e) => e.tab)
              .filter((t) => !existingIds.has(t.id));
            return [...toPrepend, ...prev];
          });
          // Only select restored active tab if a startup deep link / CLI file didn't already open on top.
          setActiveTabId((cur) => cur ?? desiredActiveId);
        })
        .catch(() => {})
        .finally(() => {
          sessionStateHydratedRef.current = true;
        });
    }

    GetLatestUpdateInfo()
      .then((info) => {
        if (info) setUpdateInfo(info);
      })
      .catch(() => {});

    refreshAgentIntegrationStatus();

    const offWorkspaces = Events.On(WorkspacesStateChanged, (ev) => {
      const next = ev.data as WorkspacesState;
      if (next) {
        setWorkspacesState(next);
        void GetManualRootsForWorkspace(initialWorkspaceId)
          .then((roots) => setManualRoots(roots ?? []))
          .catch(() => {});
      }
    });

    const offSettings = Events.On(SettingsChanged, (ev) => {
      const next = ev.data as AppSettings;
      if (next) {
        setSettings(next);
        setShowIgnored(next.showHiddenByDefault);
      }
    });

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
      scheduleGitRefresh();
    });

    const offFile = Events.On(FsFileChanged, (ev) => {
      const payload = ev.data as FileChangedEvent;
      if (!payload?.filePath) return;
      scheduleGitRefresh();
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
      offWorkspaces();
      offSettings();
    };
  }, [loadDirectory, refreshAgentIntegrationStatus, scheduleGitRefresh, windowInstanceId, initialWorkspaceId]);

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

      void SaveExplorerTreeStateForWorkspace(effectiveWorkspaceId, {
        hasSavedState: true,
        expandedDirs: expandedList,
        collapsedSessions: collapsedList,
      }).catch(() => {});
    },
    [windowId, effectiveWorkspaceId]
  );

  // Build and persist workspace session state (open tabs, active tab, view modes, git prefs, target pane, review comments).
  const buildWorkspaceSessionStateSnapshot = useCallback((): WorkspaceSessionState => {
    const curTabs = tabsRef.current;
    const persistedTabs: PersistedTab[] = curTabs.map((t) => {
      const curHist = t.history[t.historyIndex];
      const kind = t.kind === "newtab" ? "newtab" : t.kind === "web" ? "web" : "file";
      return {
        kind,
        host: t.host || "",
        path: t.path || "",
        rootPath: t.rootPath || "",
        name: t.name || "",
        webUrl: t.webUrl || "",
        hash: t.hash || "",
        preview: Boolean(t.preview),
        viewMode: t.viewMode || "",
        diffMode: t.diff?.mode || "",
        diffBaseRef: t.diff?.baseRef || "",
        comparePath: t.diff?.comparePath || "",
        compareName: t.diff?.compareName || "",
        scrollX: Math.max(0, Math.round(curHist?.scrollX ?? 0)),
        scrollY: Math.max(0, Math.round(curHist?.scrollY ?? 0)),
      };
    });
    const activeIdx = activeTabIdRef.current
      ? curTabs.findIndex((t) => t.id === activeTabIdRef.current)
      : -1;
    const persistedComments: PersistedReviewComment[] = reviewCommentsRef.current.map((c) => ({
      id: c.id,
      host: c.host || "",
      path: c.path,
      rootPath: c.rootPath || "",
      fileName: c.fileName || "",
      startLine: c.startLine ?? 0,
      endLine: c.endLine ?? 0,
      heading: c.heading || "",
      page: c.page ?? 0,
      diffSide: c.diffSide || "",
      diffBaseLabel: c.diffBaseLabel || "",
      selectedText: c.selectedText || "",
      body: c.body,
      createdAt: c.createdAt,
    }));
    return {
      hasSavedState: true,
      tabs: persistedTabs,
      activeTabIndex: activeIdx,
      explorerViewMode: explorerViewModeRef.current,
      gitModeByRoot: { ...gitModeByRootRef.current },
      gitBaseRefByRoot: { ...gitBaseRefByRootRef.current },
      targetBlockMode: targetBlockModeRef.current,
      manualTargetKey:
        targetBlockModeRef.current === "manual" ? manualBlockKeyRef.current : "",
      reviewComments: persistedComments,
    };
  }, []);

  const flushWorkspaceSessionState = useCallback(() => {
    if (windowId || demoPresetRef.current?.active || !sessionStateHydratedRef.current) {
      return;
    }
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
      sessionSaveTimerRef.current = null;
    }
    void SaveWorkspaceSessionState(
      effectiveWorkspaceId,
      buildWorkspaceSessionStateSnapshot()
    ).catch(() => {});
  }, [windowId, effectiveWorkspaceId, buildWorkspaceSessionStateSnapshot]);

  // Debounced auto-save whenever tabs or workspace view state change.
  useEffect(() => {
    if (windowId || demoPreset?.active || !sessionStateHydratedRef.current) return;
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
    }
    sessionSaveTimerRef.current = window.setTimeout(() => {
      sessionSaveTimerRef.current = null;
      void SaveWorkspaceSessionState(
        effectiveWorkspaceId,
        buildWorkspaceSessionStateSnapshot()
      ).catch(() => {});
    }, 250);
    return () => {
      if (sessionSaveTimerRef.current !== null) {
        window.clearTimeout(sessionSaveTimerRef.current);
        sessionSaveTimerRef.current = null;
      }
    };
  }, [
    windowId,
    demoPreset?.active,
    effectiveWorkspaceId,
    tabs,
    activeTabId,
    explorerViewMode,
    gitModeByRoot,
    gitBaseRefByRoot,
    targetBlockMode,
    manualBlockKey,
    reviewComments,
    buildWorkspaceSessionStateSnapshot,
  ]);

  // Flush immediately when a window closes or Loupe quits so no tab or scroll change is lost.
  useEffect(() => {
    if (windowId) return;
    const onUnload = () => flushWorkspaceSessionState();
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
    };
  }, [windowId, flushWorkspaceSessionState]);

  // Hydrate any restored remote file tabs once their Rex host connects.
  useEffect(() => {
    if (windowId || pendingRemoteTabsRef.current.size === 0) return;
    const connectedHosts = new Set(
      (rexState.sessions ?? []).map((s) => s.host || "").filter(Boolean)
    );
    if (connectedHosts.size === 0) return;

    const toHydrate: Array<[string, PersistedTab]> = [];
    for (const [tabId, pt] of pendingRemoteTabsRef.current.entries()) {
      if (pt.host && connectedHosts.has(pt.host)) {
        toHydrate.push([tabId, pt]);
      }
    }
    if (toHydrate.length === 0) return;

    for (const [tabId, pt] of toHydrate) {
      pendingRemoteTabsRef.current.delete(tabId);
      void ReadFileRemote(pt.host || "", pt.path || "")
        .then((fc) => {
          if (!fc) return;
          const defaultMode: ViewMode =
            fc.kind === "markdown"
              ? ((settingsRef.current.defaultMarkdownView as ViewMode) || "preview")
              : fc.kind === "html" || fc.kind === "svg"
                ? ((settingsRef.current.defaultHtmlView as ViewMode) || "preview")
                : defaultViewModeForKind(fc.kind);
          const resolvedMode =
            pt.viewMode === "preview" || pt.viewMode === "split" || pt.viewMode === "source"
              ? (pt.viewMode as ViewMode)
              : defaultMode;
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    name: fc.name,
                    ext: fc.ext,
                    kind: fc.kind,
                    localUrl: fc.localUrl,
                    encoding: fc.encoding,
                    size: fc.size,
                    modTime: fc.modTime,
                    isTooLarge: fc.isTooLarge,
                    diskContent: fc.content,
                    content: fc.content,
                    viewMode: resolvedMode,
                    loading: false,
                    error: undefined,
                  }
                : t
            )
          );
        })
        .catch((err) => {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    loading: false,
                    error: err instanceof Error ? err.message : String(err),
                  }
                : t
            )
          );
        });
    }
  }, [windowId, rexState.sessions]);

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
    if (windowScope.kind === "folder" && windowScope.path) {
      const scopeHost = windowScope.host || "";
      let matchedSid = "";
      let matchedBid = "";
      for (const s of rexState.sessions ?? []) {
        if ((s.host || "") !== scopeHost) continue;
        const r = (s.roots ?? []).find((rt) =>
          pathWithinDir(windowScope.path || "", rt.path, scopeHost, rexState.os) ||
          pathWithinDir(rt.path, windowScope.path || "", scopeHost, rexState.os)
        );
        if (r) {
          matchedSid = r.sessionId || s.sessionId;
          matchedBid = r.blockId || r.blockIds?.[0] || "";
          break;
        }
      }
      visibleRoots.push({
        scope: "",
        host: scopeHost,
        path: windowScope.path,
        sessionId: matchedSid,
        blockId: matchedBid,
      });
      for (const m of manualRoots) {
        visibleRoots.push({ scope: "", host: "", path: m.path, sessionId: "", blockId: "" });
      }
    } else if (settings.groupBySession) {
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
    windowScope,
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

    if (windowScope.kind === "folder" && windowScope.path) {
      addVisibleRoot("", windowScope.host || "", windowScope.path);
      for (const m of manualRoots) {
        addVisibleRoot("", "", m.path);
      }
    } else if (settingsRef.current.groupBySession) {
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
  }, [rexState.sessions, manualRoots, windowScope, schedulePersistTreeState]);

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
          if (requestedMode === "diff" || requestedMode === "rich-diff") {
            return kind === "markdown" ? requestedMode : "diff";
          }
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
      const existing = tabsRef.current.find(
        (t) =>
          t.kind !== "newtab" &&
          t.kind !== "web" &&
          scopedPathKey(t.host, t.path, osNameRef.current) === key
      );

      if (existing) {
        setActiveTabId(existing.id);
        const nextMode = resolveModeForKind(existing.kind, existing.viewMode);
        const shouldUpdateJump = !!(requestedLine && isEditableKind(existing.kind));
        const shouldUpdateRoot = !!(rootPath && !existing.rootPath);
        const shouldPromote = !wantPreview && !!existing.preview;
        if (nextMode !== existing.viewMode || shouldUpdateJump || shouldUpdateRoot || shouldPromote) {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === existing.id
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

      const tabId = tabsRef.current.some((t) => t.id === key)
        ? `${key}::${++newTabSeqRef.current}`
        : key;

      const placeholder: TabItem = {
        id: tabId,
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
        history: [{ kind: "file", host, path: filePath, rootPath, scrollX: 0, scrollY: 0 }],
        historyIndex: 0,
        loading: true,
      };

      let replacedPreviewPath: string | null = null;
      if (wantPreview) {
        const existingPreview = tabsRef.current.find((t) => t.preview && !t.dirty);
        if (existingPreview && !existingPreview.host && existingPreview.path && existingPreview.id !== tabId) {
          replacedPreviewPath = existingPreview.path;
        }
      }

      setTabs((prev) => {
        const already = prev.find(
          (t) =>
            t.kind !== "newtab" &&
            t.kind !== "web" &&
            scopedPathKey(t.host, t.path, osNameRef.current) === key
        );
        if (already) {
          return prev.map((t) =>
            t.id === already.id ? { ...t, preview: !wantPreview ? false : t.preview } : t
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
      setActiveTabId(tabId);

      if (replacedPreviewPath) {
        void UnwatchFile(replacedPreviewPath);
      }

      try {
        const fc = host ? await ReadFileRemote(host, filePath) : await ReadFile(filePath);
        if (!fc) throw new Error("Empty file response");
        if (!tabsRef.current.some((t) => t.id === tabId)) {
          if (!host) {
            void UnwatchFile(fc.path);
          }
          return;
        }
        const mode = resolveModeForKind(fc.kind);

        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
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
                  history: [{ kind: "file", host, path: fc.path, rootPath, scrollX: 0, scrollY: 0 }],
                  historyIndex: 0,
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
          prev.map((t) => (t.id === tabId ? { ...t, loading: false, error: msg } : t))
        );
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const loadTabGitDiff = useCallback(
    async (
      tabId: string,
      filePath: string,
      rootPath: string,
      mode: "working" | "staged" | "branch",
      baseRef: string
    ) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                diff: {
                  ...(t.diff ?? {
                    mode,
                    baseRef,
                    baseRefResolved: "",
                    baseLabel: baseRef || "HEAD",
                    originalContent: "",
                    modifiedContent: t.content,
                    originalExists: false,
                    modifiedExists: true,
                    baseAssetUrl: "",
                    workingAssetUrl: t.localUrl,
                    isBinary: false,
                    isTooLarge: false,
                    readOnlyModified: mode === "staged",
                    loading: true,
                  }),
                  mode,
                  baseRef,
                  loading: true,
                  error: undefined,
                },
              }
            : t
        )
      );

      try {
        const diff = await GetGitFileDiffContent(rootPath, filePath, mode, baseRef);
        if (!diff) throw new Error("Empty diff response");
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  diff: {
                    mode: (diff.mode as GitDiffMode) || mode,
                    baseRef: diff.baseRef || baseRef,
                    baseRefResolved: diff.baseRefResolved || "",
                    baseLabel: diff.baseLabel || diff.baseRef || "HEAD",
                    originalContent: diff.originalContent ?? "",
                    modifiedContent: diff.modifiedContent ?? "",
                    originalExists: Boolean(diff.originalExists),
                    modifiedExists: Boolean(diff.modifiedExists),
                    baseAssetUrl: diff.baseAssetUrl || "",
                    workingAssetUrl: diff.workingAssetUrl || t.localUrl,
                    isBinary: Boolean(diff.isBinary),
                    isTooLarge: Boolean(diff.isTooLarge),
                    readOnlyModified: Boolean(diff.readOnlyModified),
                    oldRelPath: diff.oldRelPath || undefined,
                    loading: false,
                    error: undefined,
                  },
                }
              : t
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  diff: {
                    ...(t.diff ?? {
                      mode,
                      baseRef,
                      baseRefResolved: "",
                      baseLabel: baseRef || "HEAD",
                      originalContent: "",
                      modifiedContent: t.content,
                      originalExists: false,
                      modifiedExists: true,
                      baseAssetUrl: "",
                      workingAssetUrl: t.localUrl,
                      isBinary: false,
                      isTooLarge: false,
                      readOnlyModified: mode === "staged",
                      loading: false,
                    }),
                    loading: false,
                    error: msg,
                  },
                }
              : t
          )
        );
      }
    },
    []
  );

  const openFileDiff = useCallback(
    async (
      filePath: string,
      rootPath: string,
      options?: {
        gitMode?: "working" | "staged" | "branch";
        baseRef?: string;
        preferredViewMode?: "diff" | "rich-diff";
        line?: number;
        preview?: boolean;
      }
    ) => {
      const matchedInfo = findGitInfoForPath(filePath, rootPath);
      const effectiveRoot = rootPath || matchedInfo?.repoRoot || filePath.replace(/[\\/][^\\/]+$/, "");
      const rootKey = scopedPathKey("", effectiveRoot, osNameRef.current);
      const gitMode = options?.gitMode ?? gitModeByRootRef.current[rootKey] ?? "working";
      const baseRef =
        options?.baseRef !== undefined
          ? options.baseRef
          : (gitBaseRefByRootRef.current[rootKey] ?? matchedInfo?.activeBaseRef ?? "");

      const key = scopedPathKey("", filePath, osNameRef.current);
      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      const dotIdx = fileName.lastIndexOf(".");
      const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : "";
      const isMd = ext === ".md" || ext === ".mdx" || ext === ".markdown";
      const targetViewMode: ViewMode =
        options?.preferredViewMode ?? (isMd ? "rich-diff" : "diff");

      // Load git diff first so deleted files (absent from disk) still open cleanly!
      let diffData: Awaited<ReturnType<typeof GetGitFileDiffContent>> = null;
      try {
        diffData = await GetGitFileDiffContent(effectiveRoot, filePath, gitMode, baseRef);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
        return;
      }
      if (!diffData) {
        pushToast("Unable to load git diff for file", "error");
        return;
      }

      const tabDiff: TabDiffState = {
        mode: (diffData.mode as GitDiffMode) || gitMode,
        baseRef: diffData.baseRef || baseRef,
        baseRefResolved: diffData.baseRefResolved || "",
        baseLabel: diffData.baseLabel || diffData.baseRef || "HEAD",
        originalContent: diffData.originalContent ?? "",
        modifiedContent: diffData.modifiedContent ?? "",
        originalExists: Boolean(diffData.originalExists),
        modifiedExists: Boolean(diffData.modifiedExists),
        baseAssetUrl: diffData.baseAssetUrl || "",
        workingAssetUrl: diffData.workingAssetUrl || "",
        isBinary: Boolean(diffData.isBinary),
        isTooLarge: Boolean(diffData.isTooLarge),
        readOnlyModified: Boolean(diffData.readOnlyModified),
        oldRelPath: diffData.oldRelPath || undefined,
        loading: false,
      };

      const existing = tabsRef.current.find(
        (t) =>
          t.kind !== "newtab" &&
          t.kind !== "web" &&
          scopedPathKey(t.host, t.path, osNameRef.current) === key
      );

      if (existing) {
        setActiveTabId(existing.id);
        setTabs((prev) =>
          prev.map((t) =>
            t.id === existing.id
              ? {
                  ...t,
                  viewMode: targetViewMode,
                  preview: options?.preview ? t.preview : false,
                  diff: tabDiff,
                  jumpToLine: options?.line ?? t.jumpToLine,
                  jumpToLineNonce: options?.line ? (t.jumpToLineNonce ?? 0) + 1 : t.jumpToLineNonce,
                }
              : t
          )
        );
        return;
      }

      // If the file exists on disk, open it normally then attach diff state; if deleted, synthesize tab from git!
      if (diffData.modifiedExists) {
        await openFile("", filePath, effectiveRoot, false, {
          mode: targetViewMode,
          line: options?.line,
          preview: options?.preview,
        });
        setTabs((prev) =>
          prev.map((t) =>
            !t.host && scopedPathKey("", t.path, osNameRef.current) === key
              ? {
                  ...t,
                  viewMode: targetViewMode,
                  diff: tabDiff,
                }
              : t
          )
        );
        return;
      }

      // Deleted file: synthesize read-only diff tab directly from git data
      const tabId = tabsRef.current.some((t) => t.id === key)
        ? `${key}::${++newTabSeqRef.current}`
        : key;
      const syntheticTab: TabItem = {
        id: tabId,
        host: "",
        path: diffData.filePath || filePath,
        rootPath: diffData.repoRoot || effectiveRoot,
        name: diffData.name || fileName,
        ext: diffData.ext || ext,
        kind: (diffData.kind || "text") as TabItem["kind"],
        localUrl: diffData.workingAssetUrl || "",
        encoding: diffData.isBinary ? "Binary" : "UTF-8",
        size: 0,
        modTime: 0,
        isTooLarge: Boolean(diffData.isTooLarge),
        diskContent: "",
        content: "",
        dirty: false,
        preview: Boolean(options?.preview),
        viewMode: targetViewMode,
        diff: tabDiff,
        externalChangePending: false,
        reloadNonce: 0,
        jumpToLine: options?.line,
        jumpToLineNonce: options?.line ? 1 : undefined,
        history: [{ kind: "file", host: "", path: diffData.filePath || filePath, rootPath: effectiveRoot, scrollX: 0, scrollY: 0 }],
        historyIndex: 0,
        loading: false,
      };

      setTabs((prev) => {
        if (options?.preview) {
          const previewIdx = prev.findIndex((t) => t.preview && !t.dirty);
          if (previewIdx !== -1) {
            const next = [...prev];
            next[previewIdx] = syntheticTab;
            return next;
          }
        }
        return [...prev, syntheticTab];
      });
      setActiveTabId(tabId);
    },
    [findGitInfoForPath, openFile, pushToast]
  );

  const openCompareFiles = useCallback(
    async (base: CompareAnchor, target: CompareAnchor) => {
      try {
        const baseFc = base.host ? await ReadFileRemote(base.host, base.path) : await ReadFile(base.path);
        const targetFc = target.host
          ? await ReadFileRemote(target.host, target.path)
          : await ReadFile(target.path);
        if (!baseFc || !targetFc) {
          pushToast("Unable to read files for comparison", "error");
          return;
        }

        const isMd = targetFc.kind === "markdown";
        const targetMode: ViewMode = isMd ? "rich-diff" : "diff";
        const compareDiff: TabDiffState = {
          mode: "compare",
          baseRef: base.path,
          baseRefResolved: base.path,
          baseLabel: base.name,
          originalContent: baseFc.content ?? "",
          modifiedContent: targetFc.content ?? "",
          originalExists: true,
          modifiedExists: true,
          baseAssetUrl: baseFc.localUrl || "",
          workingAssetUrl: targetFc.localUrl || "",
          isBinary: baseFc.kind === "binary" || targetFc.kind === "binary",
          isTooLarge: Boolean(baseFc.isTooLarge || targetFc.isTooLarge),
          readOnlyModified: Boolean(target.host),
          comparePath: base.path,
          compareName: base.name,
          loading: false,
        };

        await openFile(target.host, target.path, target.rootPath, false, {
          mode: targetMode,
          preview: false,
        });
        const targetKey = scopedPathKey(target.host, target.path, osNameRef.current);
        setTabs((prev) =>
          prev.map((t) =>
            scopedPathKey(t.host, t.path, osNameRef.current) === targetKey
              ? { ...t, viewMode: targetMode, diff: compareDiff }
              : t
          )
        );
        setCompareAnchor(null);
      } catch (err) {
        pushToast(
          `Compare failed: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [openFile, pushToast]
  );

  const handleOpenTarget = useCallback(
    async (req: OpenTargetRequest) => {
      // Handle `loupe://changes?block=...&base=...`
      if (req?.action === "changes") {
        setSidebarOpen(true);
        setExplorerViewMode("changes");
        const parsedBase = parseDeepLinkBase(req.base);
        const candidateRoots: string[] = [];
        const targetDir = (req.rootPath || req.path || "").trim();
        if (targetDir && !req.host) {
          candidateRoots.push(targetDir);
        }
        for (const r of allRootPathsRef.current) {
          if (
            !candidateRoots.some(
              (c) => normalizePathKey(c, osNameRef.current) === normalizePathKey(r, osNameRef.current)
            )
          ) {
            if (!targetDir || pathWithinDir(r, targetDir, "", osNameRef.current) || pathWithinDir(targetDir, r, "", osNameRef.current)) {
              candidateRoots.push(r);
            }
          }
        }
        const rootsToUpdate =
          candidateRoots.length > 0 ? candidateRoots : allRootPathsRef.current;
        for (const r of rootsToUpdate) {
          const rk = scopedPathKey("", r, osNameRef.current);
          gitModeByRootRef.current = { ...gitModeByRootRef.current, [rk]: parsedBase.mode };
          setGitModeByRoot((prev) => ({ ...prev, [rk]: parsedBase.mode }));
          if (parsedBase.baseRef) {
            gitBaseRefByRootRef.current = {
              ...gitBaseRefByRootRef.current,
              [rk]: parsedBase.baseRef,
            };
            setGitBaseRefByRoot((prev) => ({ ...prev, [rk]: parsedBase.baseRef }));
          }
          void refreshGitChangesForRoot(r, parsedBase.mode, parsedBase.baseRef);
        }
        return;
      }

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

      const line = req.line && req.line > 0 ? req.line : undefined;
      const fallbackRoot =
        req.rootPath?.trim() ||
        targetPath.replace(/[\\/][^\\/]+$/, "") ||
        targetPath;

      if (!targetHost && (req.mode === "diff" || req.mode === "rich-diff")) {
        const parsedBase = parseDeepLinkBase(req.base);
        await openFileDiff(targetPath, fallbackRoot, {
          gitMode: parsedBase.mode,
          baseRef: parsedBase.baseRef,
          preferredViewMode: req.mode === "rich-diff" ? "rich-diff" : "diff",
          line,
          preview: false,
        });
        return;
      }

      const mode: ViewMode | undefined =
        req.mode === "preview" || req.mode === "split" || req.mode === "source"
          ? req.mode
          : undefined;

      await openFile(targetHost, targetPath, fallbackRoot, false, {
        mode,
        line,
        toastOnError: true,
      });
    },
    [openFile, openFileDiff, pushToast, refreshGitChangesForRoot]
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

  // Listen to deep-link / CLI open-target events routed to THIS window instance and drain startup targets.
  useEffect(() => {
    if (windowId) return;
    const offOpenTarget = Events.On(UiOpenTarget, (ev) => {
      const req = ev.data as OpenTargetRequest;
      if (!req) return;
      const targetWin = req.targetWindowId?.trim() || "";
      if (targetWin) {
        if (targetWin !== windowInstanceId) return;
      } else if (windowInstanceId !== MAIN_WORKSPACE_ID) {
        return;
      }
      void handleOpenTarget(req);
    });

    void ConsumePendingOpenTargetsForWindow(windowInstanceId)
      .then((pending) => {
        for (const req of pending ?? []) {
          void handleOpenTarget(req);
        }
      })
      .catch(() => {});

    return () => {
      offOpenTarget();
    };
  }, [windowId, windowInstanceId, handleOpenTarget]);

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

        if (!cancelled && preset.explorerViewMode === "changes") {
          setExplorerViewMode("changes");
          if (preset.localRootPath) {
            await refreshGitChangesForRoot(preset.localRootPath, "working");
          }
        }
        if (cancelled) return;

        const tabSpecs = preset.tabs ?? [];
        const openedKeys: string[] = [];
        for (const spec of tabSpecs) {
          if (cancelled) return;
          openedKeys.push(scopedPathKey(spec.host || "", spec.path, effectiveOs));
          if ((spec.viewMode === "diff" || spec.viewMode === "rich-diff") && !spec.host) {
            await openFileDiff(spec.path, spec.rootPath || preset.localRootPath || "", {
              gitMode: "working",
              preferredViewMode: spec.viewMode,
              preview: false,
            });
          } else {
            const mode: ViewMode | undefined =
              spec.viewMode === "preview" || spec.viewMode === "split" || spec.viewMode === "source"
                ? spec.viewMode
                : undefined;
            await openFile(spec.host || "", spec.path, spec.rootPath || "", false, { mode });
          }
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

        if (!cancelled && preset.openWorkspaceSwitcher) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
          if (cancelled) return;
          const trigger = document.querySelector<HTMLElement>("[data-workspace-switcher-trigger]");
          if (trigger) {
            const rect = trigger.getBoundingClientRect();
            setWorkspaceSwitcherAnchor({
              left: Math.round(rect.left),
              top: Math.round(rect.bottom + 6),
            });
          } else {
            setWorkspaceSwitcherAnchor({ left: 16, top: 82 });
          }
          setWorkspaceSwitcherOpen(true);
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
  }, [windowId, expandDir, openFile, openFileDiff, refreshGitChangesForRoot]);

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

  const openNewTab = useCallback(() => {
    const id = `newtab-${++newTabSeqRef.current}-${Date.now()}`;
    const tab: TabItem = {
      id,
      host: "",
      path: "",
      rootPath: "",
      name: "New Tab",
      ext: "",
      kind: "newtab",
      localUrl: "",
      encoding: "UTF-8",
      size: 0,
      modTime: 0,
      isTooLarge: false,
      diskContent: "",
      content: "",
      dirty: false,
      preview: false,
      viewMode: "preview",
      externalChangePending: false,
      reloadNonce: 0,
      history: [{ kind: "newtab", host: "", path: "", rootPath: "", scrollX: 0, scrollY: 0 }],
      historyIndex: 0,
      focusAddressNonce: Date.now(),
      loading: false,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(id);
    setBrowserNavError(null);
  }, []);

  const closeTab = useCallback((tabId: string, unwatch = true) => {
    const closing = tabsRef.current.find((t) => t.id === tabId);
    if (unwatch && closing && !closing.host && closing.path) {
      const othersWatchSame = tabsRef.current.some(
        (t) =>
          t.id !== tabId &&
          !t.host &&
          t.path &&
          normalizePathKey(t.path, osNameRef.current) ===
            normalizePathKey(closing.path, osNameRef.current)
      );
      if (!othersWatchSame) {
        void UnwatchFile(closing.path);
      }
    }
    if (keptHtmlFrameRef.current?.tabId === tabId) {
      setKeptHtmlFrame(null);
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

  const openFileInNewWindow = useCallback(
    async (host: string, filePath: string, rootPath: string) => {
      try {
        await OpenTabInNewWindow({
          host,
          path: filePath,
          rootPath,
          viewMode: "",
          line: 0,
          dirty: false,
          content: "",
          screenX: 0,
          screenY: 0,
          workspaceId: effectiveWorkspaceId,
        });
      } catch (err) {
        pushToast(
          `Could not open new window: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast, effectiveWorkspaceId]
  );

  const detachTabToNewWindow = useCallback(
    async (tabId: string, screenX = 0, screenY = 0) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target || !target.path || target.kind === "newtab" || target.kind === "web") return;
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
          workspaceId: effectiveWorkspaceId,
        });
        closeTab(target.id, false);
      } catch (err) {
        pushToast(
          `Could not open new window: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [closeTab, pushToast, effectiveWorkspaceId]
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
        if (!target.host) {
          scheduleGitRefresh();
        }
      } catch (err) {
        pushToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      } finally {
        savingTabIdsRef.current.delete(tabId);
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const reloadTabFromDisk = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target || target.kind === "newtab") return;
      if (target.kind === "web") {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  reloadNonce: t.reloadNonce + 1,
                  scrollRestoreNonce: (t.scrollRestoreNonce ?? 0) + 1,
                }
              : t
          )
        );
        return;
      }
      if (!target.path) return;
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
                  scrollRestoreNonce: (t.scrollRestoreNonce ?? 0) + 1,
                  error: undefined,
                }
              : t
          )
        );
        if (!target.host && target.diff && target.diff.mode !== "compare") {
          const effRoot =
            target.rootPath || target.path.replace(/[\\/][^\\/]+$/, "");
          void loadTabGitDiff(
            tabId,
            target.path,
            effRoot,
            target.diff.mode === "staged"
              ? "staged"
              : target.diff.mode === "branch"
                ? "branch"
                : "working",
            target.diff.baseRef
          );
        }
      } catch (err) {
        pushToast(`Reload failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [pushToast, loadTabGitDiff]
  );

  const updateTabScroll = useCallback((tabId: string, scrollX: number, scrollY: number) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    const entry = tab.history[tab.historyIndex];
    if (!entry) return;
    entry.scrollX = scrollX;
    entry.scrollY = scrollY;
  }, []);

  const focusActiveTabAddressBar = useCallback(() => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId ? { ...t, focusAddressNonce: Date.now() } : t
      )
    );
  }, [activeTabId]);

  const unwatchIfUnused = useCallback((host: string, filePath: string, ignoreTabId: string) => {
    if (host || !filePath) return;
    const norm = normalizePathKey(filePath, osNameRef.current);
    const stillUsed = tabsRef.current.some(
      (t) =>
        t.id !== ignoreTabId &&
        !t.host &&
        t.path &&
        normalizePathKey(t.path, osNameRef.current) === norm
    );
    if (!stillUsed) {
      void UnwatchFile(filePath);
    }
  }, []);

  const loadFileIntoTab = useCallback(
    async (
      tabId: string,
      host: string,
      filePath: string,
      rootPath: string,
      options?: {
        pushHistory?: boolean;
        targetHistoryIndex?: number;
        hash?: string;
        allowNonPreview?: boolean;
      }
    ) => {
      const curTab = tabsRef.current.find((t) => t.id === tabId);
      if (!curTab) return;

      const prevHost = curTab.host;
      const prevPath = curTab.path;
      const hash = options?.hash || "";

      try {
        const fc = host ? await ReadFileRemote(host, filePath) : await ReadFile(filePath);
        if (!fc) throw new Error("Empty file response");

        const latestTab = tabsRef.current.find((t) => t.id === tabId);
        if (!latestTab) {
          if (!host) void UnwatchFile(fc.path);
          return;
        }

        // Code/binary files open in a dedicated code tab unless replacing an empty New Tab.
        if (!isPreviewBrowserKind(fc.kind) && !options?.allowNonPreview) {
          void openFile(host, fc.path, rootPath, false, { preview: false });
          return;
        }

        const s = settingsRef.current;
        const nextViewMode: ViewMode =
          fc.kind === "markdown"
            ? (s.defaultMarkdownView as ViewMode)
            : fc.kind === "html" || fc.kind === "svg"
              ? (s.defaultHtmlView as ViewMode)
              : defaultViewModeForKind(fc.kind);

        setBrowserNavError(null);
        setTabs((prev) =>
          prev.map((t) => {
            if (t.id !== tabId) return t;
            let nextHistory = t.history;
            let nextIndex = t.historyIndex;

            if (options?.targetHistoryIndex !== undefined) {
              nextIndex = Math.max(0, Math.min(options.targetHistoryIndex, t.history.length - 1));
            } else if (options?.pushHistory) {
              const newEntry: TabHistoryEntry = {
                kind: "file",
                host,
                path: fc.path,
                rootPath,
                hash,
                scrollX: 0,
                scrollY: 0,
              };
              const curEntry = t.history[t.historyIndex];
              if (t.history.length === 1 && curEntry?.kind === "newtab") {
                // Replace initial blank New Tab entry so Back stays clean on first page.
                nextHistory = [newEntry];
                nextIndex = 0;
              } else {
                const sameAsCur =
                  curEntry &&
                  curEntry.kind === "file" &&
                  curEntry.host === host &&
                  normalizePathKey(curEntry.path, osNameRef.current) ===
                    normalizePathKey(fc.path, osNameRef.current) &&
                  (curEntry.hash || "") === hash;
                if (!sameAsCur) {
                  nextHistory = [...t.history.slice(0, t.historyIndex + 1), newEntry];
                  nextIndex = nextHistory.length - 1;
                }
              }
            }

            return {
              ...t,
              host,
              path: fc.path,
              rootPath,
              name: fc.name,
              ext: fc.ext,
              kind: fc.kind,
              localUrl: fc.localUrl,
              webUrl: undefined,
              hash,
              encoding: fc.encoding,
              size: fc.size,
              modTime: fc.modTime,
              isTooLarge: fc.isTooLarge,
              diskContent: fc.content,
              content: fc.content,
              dirty: false,
              preview: false,
              externalChangePending: false,
              viewMode: nextViewMode,
              jumpToLine: undefined,
              history: nextHistory,
              historyIndex: nextIndex,
              scrollRestoreNonce: (t.scrollRestoreNonce ?? 0) + 1,
              loading: false,
              error: undefined,
            };
          })
        );

        if (
          prevPath &&
          (prevHost !== host ||
            normalizePathKey(prevPath, osNameRef.current) !==
              normalizePathKey(fc.path, osNameRef.current))
        ) {
          unwatchIfUnused(prevHost, prevPath, tabId);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBrowserNavError(msg);
      }
    },
    [openFile, unwatchIfUnused]
  );

  const navigateTabToWeb = useCallback(
    (
      tabId: string,
      webUrl: string,
      options?: { pushHistory?: boolean; targetHistoryIndex?: number }
    ) => {
      const curTab = tabsRef.current.find((t) => t.id === tabId);
      if (!curTab) return;
      const prevHost = curTab.host;
      const prevPath = curTab.path;

      let title = webUrl;
      try {
        const parsed = new URL(webUrl);
        title = parsed.hostname || webUrl;
      } catch {
        // keep raw
      }

      setBrowserNavError(null);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          let nextHistory = t.history;
          let nextIndex = t.historyIndex;

          if (options?.targetHistoryIndex !== undefined) {
            nextIndex = Math.max(0, Math.min(options.targetHistoryIndex, t.history.length - 1));
          } else if (options?.pushHistory) {
            const newEntry: TabHistoryEntry = {
              kind: "web",
              host: "",
              path: "",
              rootPath: "",
              webUrl,
              scrollX: 0,
              scrollY: 0,
            };
            const curEntry = t.history[t.historyIndex];
            if (t.history.length === 1 && curEntry?.kind === "newtab") {
              nextHistory = [newEntry];
              nextIndex = 0;
            } else if (!(curEntry?.kind === "web" && curEntry.webUrl === webUrl)) {
              nextHistory = [...t.history.slice(0, t.historyIndex + 1), newEntry];
              nextIndex = nextHistory.length - 1;
            }
          }

          return {
            ...t,
            host: "",
            path: "",
            rootPath: "",
            name: title,
            ext: "",
            kind: "web",
            localUrl: "",
            webUrl,
            hash: "",
            encoding: "UTF-8",
            size: 0,
            modTime: 0,
            isTooLarge: false,
            diskContent: "",
            content: "",
            dirty: false,
            preview: false,
            externalChangePending: false,
            viewMode: "preview",
            jumpToLine: undefined,
            history: nextHistory,
            historyIndex: nextIndex,
            scrollRestoreNonce: (t.scrollRestoreNonce ?? 0) + 1,
            loading: false,
            error: undefined,
          };
        })
      );

      if (prevPath) {
        unwatchIfUnused(prevHost, prevPath, tabId);
      }
    },
    [unwatchIfUnused]
  );

  const navigateTabToAssetUrl = useCallback(
    async (tabId: string, rawUrl: string) => {
      const curTab = tabsRef.current.find((t) => t.id === tabId);
      if (!curTab) return;
      if (curTab.dirty && !window.confirm("Discard unsaved changes in this tab?")) return;

      const hashIdx = rawUrl.indexOf("#");
      const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";

      try {
        const target = await ResolveAssetURLToTarget(rawUrl);
        if (!target || !target.path) {
          setBrowserNavError("Unable to resolve link target");
          return;
        }
        const resolvedRoot =
          target.rootPath?.trim() ||
          curTab.rootPath ||
          target.path.replace(/[\\/][^\\/]+$/, "") ||
          target.path;
        await loadFileIntoTab(tabId, target.host || "", target.path, resolvedRoot, {
          pushHistory: true,
          hash,
          allowNonPreview: curTab.kind === "newtab",
        });
      } catch (err) {
        setBrowserNavError(err instanceof Error ? err.message : String(err));
      }
    },
    [loadFileIntoTab]
  );

  const navigateTabToAddress = useCallback(
    async (tabId: string, rawInput: string) => {
      const curTab = tabsRef.current.find((t) => t.id === tabId);
      if (!curTab) return;
      if (curTab.dirty && !window.confirm("Discard unsaved changes in this tab?")) return;

      const trimmed = rawInput.trim();
      if (!trimmed) return;

      if (/^https?:\/\//i.test(trimmed)) {
        navigateTabToWeb(tabId, trimmed, { pushHistory: true });
        return;
      }
      if (/^localhost(:\d+)?(\/|$)/i.test(trimmed)) {
        navigateTabToWeb(tabId, `http://${trimmed}`, { pushHistory: true });
        return;
      }

      try {
        const resolved = await ResolveNavigationTarget(trimmed);
        if (!resolved) {
          setBrowserNavError("Unable to open address");
          return;
        }
        if (/^https?:\/\//i.test(resolved)) {
          navigateTabToWeb(tabId, resolved, { pushHistory: true });
          return;
        }
        await navigateTabToAssetUrl(tabId, resolved);
      } catch (err) {
        const inferredWebUrl = inferWebUrlFromInput(trimmed);
        if (inferredWebUrl) {
          navigateTabToWeb(tabId, inferredWebUrl, { pushHistory: true });
          return;
        }
        setBrowserNavError(err instanceof Error ? err.message : "Unable to open address");
      }
    },
    [navigateTabToWeb, navigateTabToAssetUrl]
  );

  const handleTabHashNavigate = useCallback((tabId: string, nextHash: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const curEntry = t.history[t.historyIndex];
        if (!curEntry || curEntry.kind !== "file" || (curEntry.hash || "") === nextHash) {
          return t;
        }
        const nextEntry: TabHistoryEntry = {
          ...curEntry,
          hash: nextHash,
          scrollX: 0,
          scrollY: 0,
        };
        const nextHistory = [...t.history.slice(0, t.historyIndex + 1), nextEntry];
        return {
          ...t,
          hash: nextHash,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
        };
      })
    );
  }, []);

  const navigateTabHistory = useCallback(
    async (tabId: string, delta: -1 | 1) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      const nextIdx = tab.historyIndex + delta;
      if (nextIdx < 0 || nextIdx >= tab.history.length) return;
      if (tab.dirty && !window.confirm("Discard unsaved changes in this tab?")) return;

      const target = tab.history[nextIdx];
      if (!target) return;

      setBrowserNavError(null);

      if (target.kind === "newtab") {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  host: "",
                  path: "",
                  rootPath: "",
                  name: "New Tab",
                  ext: "",
                  kind: "newtab",
                  localUrl: "",
                  webUrl: undefined,
                  hash: "",
                  viewMode: "preview",
                  historyIndex: nextIdx,
                  focusAddressNonce: Date.now(),
                  loading: false,
                  error: undefined,
                }
              : t
          )
        );
        return;
      }

      if (target.kind === "web") {
        navigateTabToWeb(tabId, target.webUrl || "", { targetHistoryIndex: nextIdx });
        return;
      }

      // Fast path: if returning to the kept-alive HTML iframe for this exact tab & file,
      // restore immediately without re-reading disk or unmounting/reloading the iframe.
      const kept = keptHtmlFrameRef.current;
      if (
        kept &&
        kept.tabId === tabId &&
        kept.kind === "html" &&
        kept.host === target.host &&
        normalizePathKey(kept.path, osNameRef.current) ===
          normalizePathKey(target.path, osNameRef.current)
      ) {
        const prevHost = tab.host;
        const prevPath = tab.path;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  host: kept.host,
                  path: kept.path,
                  rootPath: kept.rootPath,
                  name: kept.name,
                  ext: kept.ext,
                  kind: "html",
                  localUrl: kept.localUrl,
                  webUrl: undefined,
                  hash: target.hash || "",
                  encoding: kept.encoding,
                  size: kept.size,
                  modTime: kept.modTime,
                  isTooLarge: kept.isTooLarge,
                  diskContent: kept.diskContent,
                  content: kept.content,
                  dirty: false,
                  externalChangePending: false,
                  viewMode: "preview",
                  historyIndex: nextIdx,
                  reloadNonce: kept.reloadNonce,
                  loading: false,
                  error: undefined,
                }
              : t
          )
        );
        if (
          prevPath &&
          (prevHost !== kept.host ||
            normalizePathKey(prevPath, osNameRef.current) !==
              normalizePathKey(kept.path, osNameRef.current))
        ) {
          unwatchIfUnused(prevHost, prevPath, tabId);
        }
        return;
      }

      await loadFileIntoTab(tabId, target.host, target.path, target.rootPath, {
        targetHistoryIndex: nextIdx,
        hash: target.hash || "",
        allowNonPreview: true,
      });
    },
    [loadFileIntoTab, navigateTabToWeb, unwatchIfUnused]
  );

  // Keep the active tab's last HTML/web iframe mounted & hidden when drilling into media/PDF/markdown
  // so hitting Back returns instantaneously without reloading heavy image pages.
  useEffect(() => {
    setBrowserNavError(null);
    if (!activeTab) {
      setKeptHtmlFrame(null);
      return;
    }
    if (
      (activeTab.kind === "html" || activeTab.kind === "web") &&
      activeTab.viewMode === "preview" &&
      !activeTab.loading &&
      !activeTab.error &&
      (activeTab.kind === "web" ? Boolean(activeTab.webUrl) : Boolean(activeTab.localUrl))
    ) {
      setKeptHtmlFrame({
        tabId: activeTab.id,
        kind: activeTab.kind,
        host: activeTab.host,
        path: activeTab.path,
        rootPath: activeTab.rootPath,
        name: activeTab.name,
        ext: activeTab.ext,
        localUrl: activeTab.localUrl,
        webUrl: activeTab.webUrl,
        hash: activeTab.hash,
        encoding: activeTab.encoding,
        size: activeTab.size,
        modTime: activeTab.modTime,
        isTooLarge: activeTab.isTooLarge,
        diskContent: activeTab.diskContent,
        content: activeTab.content,
        reloadNonce: activeTab.reloadNonce,
      });
      return;
    }

    setKeptHtmlFrame((prev) => {
      if (!prev || prev.tabId !== activeTab.id) return null;
      const stillInHistory = activeTab.history.some((entry) =>
        prev.kind === "web"
          ? entry.kind === "web" && entry.webUrl === prev.webUrl
          : entry.kind === "file" &&
            entry.host === prev.host &&
            normalizePathKey(entry.path, osNameRef.current) ===
              normalizePathKey(prev.path, osNameRef.current)
      );
      return stillInHistory ? prev : null;
    });
  }, [activeTab]);

  const changeViewMode = useCallback(
    (tabId: string, mode: ViewMode) => {
      const cur = tabsRef.current.find((t) => t.id === tabId);
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, viewMode: mode } : t)));
      if ((mode === "diff" || mode === "rich-diff") && cur && !cur.host && cur.path && !cur.diff) {
        const info = findGitInfoForPath(cur.path, cur.rootPath);
        const effRoot = cur.rootPath || info?.repoRoot || cur.path.replace(/[\\/][^\\/]+$/, "");
        const rk = scopedPathKey("", effRoot, osNameRef.current);
        const gitMode = gitModeByRootRef.current[rk] ?? "working";
        const baseRef = gitBaseRefByRootRef.current[rk] ?? info?.activeBaseRef ?? "";
        void loadTabGitDiff(tabId, cur.path, effRoot, gitMode, baseRef);
      }
    },
    [findGitInfoForPath, loadTabGitDiff]
  );

  const toggleTabDiffMode = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || tab.host || !tab.path) return;
      const isDiff = tab.viewMode === "diff" || tab.viewMode === "rich-diff";
      if (isDiff) {
        const s = settingsRef.current;
        const normalMode: ViewMode =
          tab.kind === "markdown"
            ? (s.defaultMarkdownView as ViewMode)
            : tab.kind === "html" || tab.kind === "svg"
              ? (s.defaultHtmlView as ViewMode)
              : defaultViewModeForKind(tab.kind);
        changeViewMode(tabId, normalMode);
        return;
      }
      const targetMode: ViewMode = tab.kind === "markdown" ? "rich-diff" : "diff";
      changeViewMode(tabId, targetMode);
    },
    [changeViewMode]
  );

  const cycleActiveViewMode = useCallback(() => {
    if (!activeTabId) return;
    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab) return;
    if (tab.kind === "markdown") {
      const next: ViewMode =
        tab.viewMode === "rich-diff"
          ? "diff"
          : tab.viewMode === "diff"
            ? "preview"
            : tab.viewMode === "preview"
              ? "split"
              : tab.viewMode === "split"
                ? "source"
                : "preview";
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
      const added = await PickAndAddFolderForWorkspace(effectiveWorkspaceId);
      if (!added) return;
      const updated = await GetManualRootsForWorkspace(effectiveWorkspaceId);
      setManualRoots(updated ?? []);
      const scope =
        settingsRef.current.groupBySession && windowScope.kind !== "folder"
          ? PINNED_TREE_SCOPE
          : "";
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
  }, [effectiveWorkspaceId, windowScope.kind, loadDirectory, pushToast, schedulePersistTreeState]);

  const handlePinFolder = useCallback(
    async (dirPath: string) => {
      try {
        const added = await AddManualRootForWorkspace(effectiveWorkspaceId, dirPath);
        if (!added) return;
        const updated = await GetManualRootsForWorkspace(effectiveWorkspaceId);
        setManualRoots(updated ?? []);
        pushToast(`Pinned ${added.name}`, "success");
      } catch (err) {
        pushToast(`Could not pin folder: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    },
    [effectiveWorkspaceId, pushToast]
  );

  const handleRemoveManualRoot = useCallback(
    async (dirPath: string) => {
      await RemoveManualRootForWorkspace(effectiveWorkspaceId, dirPath);
      const updated = await GetManualRootsForWorkspace(effectiveWorkspaceId);
      setManualRoots(updated ?? []);
    },
    [effectiveWorkspaceId]
  );

  const handleCreateWorkspace = useCallback(
    async (req: CreateWorkspaceRequest) => {
      try {
        const created = await CreateOrOpenWorkspace(req);
        if (created) {
          pushToast(`Opened workspace "${created.name}"`, "success");
        }
      } catch (err) {
        pushToast(
          `Could not open workspace: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const handlePickFolderWorkspace = useCallback(async () => {
    try {
      const created = await CreateOrOpenFolderWorkspaceFromPicker();
      if (created) {
        pushToast(`Opened workspace "${created.name}"`, "success");
      }
    } catch (err) {
      pushToast(
        `Could not open workspace: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
  }, [pushToast]);

  const handleOpenWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        await OpenWorkspace(workspaceId);
      } catch (err) {
        pushToast(
          `Could not open workspace: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const handleCloseWorkspaceWindow = useCallback(async (workspaceId: string) => {
    try {
      await CloseWorkspaceWindow(workspaceId);
    } catch {
      // ignore
    }
  }, []);

  const handleUpdateWorkspace = useCallback(
    async (req: UpdateWorkspaceRequest) => {
      try {
        await UpdateWorkspace(req);
      } catch (err) {
        pushToast(
          `Could not update workspace: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const handleRemoveWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        await RemoveWorkspace(workspaceId);
        pushToast("Workspace returned to Main", "info");
      } catch (err) {
        pushToast(
          `Could not remove workspace: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [pushToast, scheduleGitRefresh]
  );

  const handleFocusMain = useCallback(async () => {
    try {
      await FocusOrOpenMainWindow();
    } catch (err) {
      pushToast(
        `Could not focus Main window: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
  }, [pushToast]);

  const handleReopenLastWorkspaceSet = useCallback(async () => {
    try {
      await ReopenLastWorkspaceSet();
    } catch (err) {
      pushToast(
        `Could not reopen workspace set: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
  }, [pushToast]);

  const openWorkspaceSwitcherPopover = useCallback(
    (anchor?: { left: number; top: number }) => {
      if (anchor) {
        setWorkspaceSwitcherAnchor(anchor);
      } else {
        setWorkspaceSwitcherAnchor({ left: 16, top: 82 });
      }
      setWorkspaceSwitcherOpen(true);
    },
    []
  );

  const openWorkspaceSettings = useCallback((wsId: string) => {
    setWorkspaceSwitcherOpen(false);
    setSettingsWorkspaceId(wsId && wsId !== MAIN_WORKSPACE_ID ? wsId : null);
    setSettingsInitialTab("workspace");
    setSettingsOpen(true);
  }, []);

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
    [pushToast, scheduleGitRefresh]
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
    [pushToast, scheduleGitRefresh]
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

  const handleSendSelectionToRex = useCallback(
    async (anchor: SelectionAnchor, targetBlock?: TargetRexBlock) => {
      const target =
        targetBlock ?? resolveSendTargetBlock(anchor.host, anchor.path, anchor.rootPath);
      if (!target) {
        pushToast("No target Rex terminal block available", "error");
        return;
      }
      const useMode = settingsRef.current.defaultRexPathFormat as "at" | "relative" | "absolute";
      const effectiveRoot = target.host === anchor.host && target.cwd ? target.cwd : anchor.rootPath;
      try {
        const formattedPath = await FormatPathForRex(anchor.path, effectiveRoot, useMode);
        const payload = formatSelectionPayload(formattedPath, anchor);
        const suffix =
          !payload.endsWith("\n") && settingsRef.current.appendTrailingSpaceOnSend ? " " : "";
        await SendToBlock(target.host, target.sessionId, target.blockId, payload + suffix);
        const targetPrefix = target.host ? `[${target.host}] ` : "";
        const targetTitle = target.title || target.blockLabel;
        pushToast(
          `Sent selection from ${anchor.fileName} → ${targetPrefix}${targetTitle}`,
          "success"
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [resolveSendTargetBlock, pushToast]
  );

  const handleAddReviewCommentDraft = useCallback((anchor: SelectionAnchor) => {
    setPendingCommentDraft(anchor);
  }, []);

  const handleSubmitReviewComment = useCallback(
    (anchor: SelectionAnchor, body: string) => {
      const next: ReviewComment = {
        id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        host: anchor.host,
        path: anchor.path,
        rootPath: anchor.rootPath,
        fileName: anchor.fileName,
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        heading: anchor.heading,
        page: anchor.page,
        diffSide: anchor.diffSide,
        diffBaseLabel: anchor.diffBaseLabel,
        selectedText: anchor.selectedText,
        body,
        createdAt: Date.now(),
      };
      setReviewComments((prev) => [...prev, next]);
      setPendingCommentDraft(null);
      pushToast(`Queued review comment on ${anchor.fileName}`, "info");
    },
    [pushToast]
  );

  const handleSendReviewBatch = useCallback(
    async (targetBlock: TargetRexBlock, clearAfter: boolean) => {
      if (reviewComments.length === 0) return;
      const useMode = settingsRef.current.defaultRexPathFormat as "at" | "relative" | "absolute";
      try {
        const formattedItems = await Promise.all(
          reviewComments.map(async (comment) => {
            const effectiveRoot =
              targetBlock.host === comment.host && targetBlock.cwd
                ? targetBlock.cwd
                : comment.rootPath;
            const formattedPath = await FormatPathForRex(comment.path, effectiveRoot, useMode);
            return { comment, formattedPath };
          })
        );
        const payload = formatReviewBatchPayload(formattedItems);
        if (!payload) return;
        await SendToBlock(targetBlock.host, targetBlock.sessionId, targetBlock.blockId, payload);
        const targetPrefix = targetBlock.host ? `[${targetBlock.host}] ` : "";
        const targetTitle = targetBlock.title || targetBlock.blockLabel;
        pushToast(
          `Sent ${reviewComments.length} review ${
            reviewComments.length === 1 ? "comment" : "comments"
          } → ${targetPrefix}${targetTitle}`,
          "success"
        );
        if (clearAfter) {
          setReviewComments([]);
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [reviewComments, pushToast]
  );

  const handleJumpToReviewComment = useCallback(
    (comment: ReviewComment) => {
      void openFile(comment.host, comment.path, comment.rootPath, false, {
        line: comment.startLine,
        preview: false,
      });
    },
    [openFile]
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
    [pushToast, scheduleGitRefresh]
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
          flushWorkspaceSessionState();
          void QuitApp().catch(() => Application.Quit());
          break;
        case "window.switcher":
          if (workspaceSwitcherOpen) {
            setWorkspaceSwitcherOpen(false);
          } else {
            openWorkspaceSwitcherPopover();
          }
          break;
        case "window.focus-main":
          void handleFocusMain();
          break;
        case "window.reopen-last-set":
          void handleReopenLastWorkspaceSet();
          break;
        case "window.customize":
          openWorkspaceSettings(currentWorkspace?.id ?? MAIN_WORKSPACE_ID);
          break;
        case "window.close":
          flushWorkspaceSessionState();
          void Window.Close();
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
          updateSettings({ showHiddenByDefault: !settingsRef.current.showHiddenByDefault });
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
      workspaceSwitcherOpen,
      openWorkspaceSwitcherPopover,
      openWorkspaceSettings,
      handleFocusMain,
      handleReopenLastWorkspaceSet,
      currentWorkspace,
    ]
  );

  // Listen to macOS native menu bar commands emitted from Go (targeted to the focused window).
  useEffect(() => {
    const offCmd = Events.On(UiAppCommand, (ev) => {
      const payload = ev.data as AppCommandEvent;
      if (!payload?.command) return;
      const targetWin = payload.targetWindowId?.trim() || "";
      if (targetWin && targetWin !== windowInstanceId) {
        return;
      }
      dispatchAppCommand(payload.command);
    });
    return () => offCmd();
  }, [dispatchAppCommand, windowInstanceId]);

  // Global cross-platform keyboard shortcuts.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        toggleWordWrap();
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === "ArrowLeft" && activeTabId) {
          const curTab = tabsRef.current.find((t) => t.id === activeTabId);
          if (curTab && isPreviewBrowserKind(curTab.kind) && curTab.viewMode !== "source") {
            e.preventDefault();
            void navigateTabHistory(activeTabId, -1);
            return;
          }
        }
        if (e.key === "ArrowRight" && activeTabId) {
          const curTab = tabsRef.current.find((t) => t.id === activeTabId);
          if (curTab && isPreviewBrowserKind(curTab.kind) && curTab.viewMode !== "source") {
            e.preventDefault();
            void navigateTabHistory(activeTabId, 1);
            return;
          }
        }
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
      } else if (key === "t" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        openNewTab();
      } else if (key === "l" && e.shiftKey && !e.altKey) {
        if (e.defaultPrevented) return;
        const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
        if (curTab && curTab.path && curTab.kind !== "newtab" && curTab.kind !== "web") {
          e.preventDefault();
          const selectedText = window.getSelection()?.toString() ?? "";
          if (selectedText.trim()) {
            const loc =
              curTab.kind === "markdown"
                ? mapMarkdownSelectionToLines(curTab.content, selectedText)
                : {};
            void handleSendSelectionToRex({
              host: curTab.host,
              path: curTab.path,
              rootPath: curTab.rootPath,
              fileName: curTab.name,
              selectedText,
              startLine: loc.startLine,
              endLine: loc.endLine,
              heading: loc.heading,
            });
          } else {
            void handleSendToRex(curTab.host, curTab.path, curTab.rootPath);
          }
        }
      } else if (key === "l" && !e.shiftKey && !e.altKey) {
        const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
        if (curTab && isPreviewBrowserKind(curTab.kind) && curTab.viewMode !== "source") {
          e.preventDefault();
          focusActiveTabAddressBar();
        }
      } else if (mac && key === "[" && !e.shiftKey && !e.altKey) {
        const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
        if (curTab && isPreviewBrowserKind(curTab.kind) && curTab.viewMode !== "source") {
          e.preventDefault();
          void navigateTabHistory(curTab.id, -1);
        }
      } else if (mac && key === "]" && !e.shiftKey && !e.altKey) {
        const curTab = activeTabId ? tabsRef.current.find((t) => t.id === activeTabId) : null;
        if (curTab && isPreviewBrowserKind(curTab.kind) && curTab.viewMode !== "source") {
          e.preventDefault();
          void navigateTabHistory(curTab.id, 1);
        }
      } else if (key === "," && !e.shiftKey) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (key === "o" && !e.shiftKey) {
        e.preventDefault();
        void handleAddManualFolder();
      } else if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        toggleSidebarOpen();
      } else if (key === "w" && e.shiftKey) {
        e.preventDefault();
        if (workspaceSwitcherOpen) {
          setWorkspaceSwitcherOpen(false);
        } else {
          openWorkspaceSwitcherPopover();
        }
      } else if (key === "m" && e.shiftKey) {
        e.preventDefault();
        void handleFocusMain();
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
    openNewTab,
    focusActiveTabAddressBar,
    navigateTabHistory,
    saveTab,
    cycleActiveViewMode,
    toggleWordWrap,
    handleAddManualFolder,
    quickOpenOpen,
    settingsOpen,
    promptDialog,
    toggleSidebarOpen,
    workspaceSwitcherOpen,
    openWorkspaceSwitcherPopover,
    handleFocusMain,
    handleSendSelectionToRex,
    handleSendToRex,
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

  const handleOpenBrowserAssetInNewTab = useCallback(
    async (rawUrl: string, fallbackRootPath: string) => {
      try {
        const target = await ResolveAssetURLToTarget(rawUrl);
        if (!target || !target.path) {
          pushToast("Could not resolve target to open in a new tab", "error");
          return;
        }
        const resolvedRoot =
          target.rootPath?.trim() ||
          fallbackRootPath ||
          target.path.replace(/[\\/][^\\/]+$/, "") ||
          target.path;
        void openFile(target.host || "", target.path, resolvedRoot, false, {
          preview: false,
          toastOnError: true,
        });
      } catch (err) {
        pushToast(
          `Could not open in new tab: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [openFile, pushToast]
  );

  const handleOpenRelativeLink = useCallback(
    async (tabId: string, host: string, basePath: string, rootPath: string, href: string) => {
      try {
        const hashIdx = href.indexOf("#");
        const cleanHref = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
        const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
        const targetPath = host
          ? await ResolveRemoteRelativePath(basePath, cleanHref)
          : await ResolveRelativePath(basePath, cleanHref);
        if (targetPath) {
          await loadFileIntoTab(tabId, host, targetPath, rootPath, {
            pushHistory: true,
            hash,
          });
        }
      } catch {
        pushToast(`Could not open link: ${href}`, "error");
      }
    },
    [loadFileIntoTab, pushToast]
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

  const workspaceStatusBanner = useMemo(
    () => getWorkspaceStatusBanner(windowScope, rexState),
    [windowScope, rexState]
  );

  const canReopenLastWorkspaceSet = useMemo(() => {
    const lastSet = workspacesState.lastMultiWindowSet ?? [];
    return lastSet.length >= 2 && lastSet.some((id) => !openWorkspaceIds.has(id));
  }, [workspacesState.lastMultiWindowSet, openWorkspaceIds]);

  const activeTabGitInfo = useMemo(() => {
    if (!activeTab || activeTab.host || !activeTab.path) return null;
    return findGitInfoForPath(activeTab.path, activeTab.rootPath);
  }, [activeTab, findGitInfoForPath, gitChangesByRoot]);

  const activeTabHasGitChanges = useMemo(() => {
    if (!activeTab || activeTab.host || !activeTab.path) return false;
    return Boolean(gitStatusByPath[scopedPathKey("", activeTab.path, rexState.os)]);
  }, [activeTab, gitStatusByPath, rexState.os]);

  const activeTabReviewComments = useMemo(() => {
    if (!activeTab || !activeTab.path) return [];
    const key = scopedPathKey(activeTab.host, activeTab.path, rexState.os);
    return reviewComments.filter(
      (c) => scopedPathKey(c.host, c.path, rexState.os) === key
    );
  }, [activeTab, reviewComments, rexState.os]);

  const activeTabCompareTarget = useMemo<CompareAnchor | null>(() => {
    if (!activeTab || !activeTab.path || activeTab.kind === "newtab" || activeTab.kind === "web") {
      return null;
    }
    return {
      host: activeTab.host,
      path: activeTab.path,
      rootPath: activeTab.rootPath,
      name: activeTab.name,
    };
  }, [activeTab]);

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
      activeTabId={activeTabId}
      dirCache={dirCache}
      expandedDirs={expandedDirs}
      collapsedSessions={collapsedSessions}
      treeStateLoaded={treeStateLoaded}
      hasSavedTreeState={hasSavedTreeState}
      windowScope={windowScope}
      currentWorkspace={currentWorkspace}
      workspaces={workspacesState.workspaces ?? []}
      openWorkspaceIds={openWorkspaceIds}
      workspaceSwitcherOpen={workspaceSwitcherOpen}
      onToggleWorkspaceSwitcher={(anchor) => {
        if (workspaceSwitcherOpen) {
          setWorkspaceSwitcherOpen(false);
        } else {
          openWorkspaceSwitcherPopover(anchor);
        }
      }}
      statusBanner={workspaceStatusBanner}
      onStatusBannerAction={() => {
        if (workspaceStatusBanner?.actionKind === "enable-host" && workspaceStatusBanner.hostToEnable) {
          handleToggleRemoteHost(workspaceStatusBanner.hostToEnable, true);
        } else {
          void handleRefreshRex();
        }
      }}
      onDissolveCurrentWorkspace={
        currentWorkspace ? () => void handleRemoveWorkspace(currentWorkspace.id) : undefined
      }
      onOpenWorkspace={(wsId) => void handleOpenWorkspace(wsId)}
      onWorkspacePortalContextMenu={(e, ws, isOpen) => {
        setContextMenu(null);
        setTabContextMenu(null);
        setWorkspaceMenu({
          kind: "portal",
          x: e.clientX,
          y: e.clientY,
          workspace: ws,
          isOpen,
        });
      }}
      onSessionContextMenu={(e, session) => {
        setContextMenu(null);
        setTabContextMenu(null);
        setWorkspaceMenu({
          kind: "session",
          x: e.clientX,
          y: e.clientY,
          session,
        });
      }}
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
        setWorkspaceMenu(null);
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
      onRefreshRex={() => void handleRefreshRex()}
      onCollapseAllDirs={handleCollapseAllDirs}
      onAddManualFolder={() => void handleAddManualFolder()}
      onRemoveManualRoot={(p) => void handleRemoveManualRoot(p)}
      onTogglePinnedCollapsed={() =>
        updateSettings({ pinnedCollapsed: !settingsRef.current.pinnedCollapsed })
      }
      explorerViewMode={explorerViewMode}
      onChangeExplorerViewMode={(mode) => {
        setExplorerViewMode(mode);
        if (mode === "changes") {
          refreshAllGitChanges();
        }
      }}
      gitChangesByRoot={gitChangesByRoot}
      gitModeByRoot={gitModeByRoot}
      gitBaseRefByRoot={gitBaseRefByRoot}
      gitStatusByPath={gitStatusByPath}
      onChangeGitModeForRoot={handleChangeGitModeForRoot}
      onChangeGitBaseRefForRoot={handleChangeGitBaseRefForRoot}
      onRefreshGitChanges={refreshAllGitChanges}
      onSelectChangedFile={(repoRoot, file, gitMode, baseRef, persistent) =>
        void openFileDiff(file.path, repoRoot, {
          gitMode,
          baseRef,
          preview: !persistent,
        })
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
        currentWorkspace={currentWorkspace}
        workspaceCount={(workspacesState.workspaces ?? []).length}
        mainWindowOpen={workspacesState.mainOpen}
        canReopenLastWorkspaceSet={canReopenLastWorkspaceSet}
        workspaceSwitcherOpen={workspaceSwitcherOpen}
        onToggleWorkspaceSwitcher={(anchor) => {
          if (workspaceSwitcherOpen) {
            setWorkspaceSwitcherOpen(false);
          } else {
            openWorkspaceSwitcherPopover(anchor);
          }
        }}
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
              activeTabInGitRepo={Boolean(activeTabGitInfo?.isRepo)}
              activeTabHasGitChanges={activeTabHasGitChanges}
              onSelectTab={(id) => setActiveTabId(id)}
              onNewTab={openNewTab}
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
              onToggleDiffMode={toggleTabDiffMode}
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

          {/* Unified browser bar for all preview tabs & New Tab (never on code/binary/source/diff view) */}
          {activeTab &&
            isPreviewBrowserKind(activeTab.kind) &&
            activeTab.viewMode !== "source" &&
            activeTab.viewMode !== "diff" &&
            activeTab.viewMode !== "rich-diff" && (
              <BrowserBar
                displayUrl={
                  activeTab.kind === "newtab"
                    ? ""
                    : activeTab.kind === "web"
                      ? activeTab.webUrl || ""
                      : activeTab.host
                        ? `rex://${activeTab.host}/${activeTab.path.replace(/\\/g, "/").replace(/^\/+/, "")}${activeTab.hash || ""}`
                        : (() => {
                            const displayPath = formatStatusBarPath(activeTab.path, activeTab.host);
                            const slash = displayPath.replace(/\\/g, "/");
                            return (slash.startsWith("/") ? `file://${slash}` : `file:///${slash}`) + (activeTab.hash || "");
                          })()
                }
                isWebUrl={activeTab.kind === "web"}
                isRemoteUrl={Boolean(activeTab.host)}
                isNewTab={activeTab.kind === "newtab"}
                canGoBack={activeTab.historyIndex > 0}
                canGoForward={activeTab.historyIndex < activeTab.history.length - 1}
                canReload={activeTab.kind !== "newtab"}
                canDownloadRemote={Boolean(activeTab.host) && activeTab.kind !== "web"}
                osName={rexState.os}
                navError={browserNavError}
                focusNonce={activeTab.focusAddressNonce}
                onBack={() => void navigateTabHistory(activeTab.id, -1)}
                onForward={() => void navigateTabHistory(activeTab.id, 1)}
                onReload={() => void reloadTabFromDisk(activeTab.id)}
                onNavigateAddress={(raw) => void navigateTabToAddress(activeTab.id, raw)}
                onClearNavError={() => setBrowserNavError(null)}
                onOpenExternal={() => {
                  if (activeTab.kind === "web" && activeTab.webUrl) {
                    void OpenWithDefaultApp(activeTab.webUrl);
                  } else if (activeTab.path) {
                    void OpenWithDefaultApp(activeTab.path);
                  }
                }}
                onDownloadRemote={
                  activeTab.host && activeTab.path
                    ? () => void handleDownloadRemote(activeTab.host, activeTab.path)
                    : undefined
                }
              />
            )}

          {/* Active tab content */}
          <div className="flex-1 min-h-0 relative overflow-hidden">
            {/* Single stable slot for HTML/web preview so drilling into images/videos/PDF/markdown keeps the iframe mounted & hidden */}
            {(() => {
              if (
                !activeTab ||
                activeTab.loading ||
                activeTab.error ||
                activeTab.isTooLarge ||
                activeTab.viewMode === "diff" ||
                activeTab.viewMode === "rich-diff"
              ) {
                return null;
              }
              const isActiveHtmlOrWeb = activeTab.kind === "html" || activeTab.kind === "web";
              const isKeptHtml =
                !isActiveHtmlOrWeb &&
                keptHtmlFrame !== null &&
                keptHtmlFrame.tabId === activeTab.id;
              if (!isActiveHtmlOrWeb && !isKeptHtml) return null;

              const slotKind: "html" | "web" = isActiveHtmlOrWeb
                ? (activeTab.kind as "html" | "web")
                : keptHtmlFrame!.kind;
              const slotHost = isActiveHtmlOrWeb ? activeTab.host : keptHtmlFrame!.host;
              const slotPath = isActiveHtmlOrWeb ? activeTab.path : keptHtmlFrame!.path;
              const slotName = isActiveHtmlOrWeb ? activeTab.name : keptHtmlFrame!.name;
              const slotContent = isActiveHtmlOrWeb ? activeTab.content : keptHtmlFrame!.content;
              const slotLocalUrl = isActiveHtmlOrWeb ? activeTab.localUrl : keptHtmlFrame!.localUrl;
              const slotWebUrl = isActiveHtmlOrWeb ? activeTab.webUrl : keptHtmlFrame!.webUrl;
              const slotHash = isActiveHtmlOrWeb ? activeTab.hash : keptHtmlFrame!.hash;
              const slotReloadNonce = isActiveHtmlOrWeb
                ? activeTab.reloadNonce
                : keptHtmlFrame!.reloadNonce;
              const slotViewMode: ViewMode = isActiveHtmlOrWeb ? activeTab.viewMode : "preview";
              const slotKey = `html-${activeTab.id}-${slotKind === "web" ? slotWebUrl : slotLocalUrl}`;

              return (
                <HtmlPreview
                  key={slotKey}
                  kind={slotKind}
                  host={slotHost}
                  filePath={slotPath}
                  rootPath={isActiveHtmlOrWeb ? activeTab.rootPath : keptHtmlFrame!.rootPath}
                  fileName={slotName}
                  content={slotContent}
                  localUrl={slotLocalUrl}
                  webUrl={slotWebUrl}
                  hash={slotHash}
                  reloadNonce={slotReloadNonce}
                  viewMode={slotViewMode}
                  settings={settings}
                  isLightTheme={lightMode}
                  jumpToLine={isActiveHtmlOrWeb ? activeTab.jumpToLine : undefined}
                  jumpToLineNonce={isActiveHtmlOrWeb ? activeTab.jumpToLineNonce : undefined}
                  hidden={!isActiveHtmlOrWeb}
                  canGoBack={activeTab.historyIndex > 0}
                  canGoForward={activeTab.historyIndex < activeTab.history.length - 1}
                  initialScroll={{
                    x: activeTab.history[activeTab.historyIndex]?.scrollX ?? 0,
                    y: activeTab.history[activeTab.historyIndex]?.scrollY ?? 0,
                  }}
                  scrollRestoreNonce={activeTab.scrollRestoreNonce ?? 0}
                  osName={rexState.os}
                  hasTargetRexBlock={availableBlocks.length > 0}
                  targetRexBlock={effectiveTargetBlock}
                  availableBlocks={availableBlocks}
                  reviewComments={activeTabReviewComments}
                  onToggleWordWrap={toggleWordWrap}
                  onCopyRelativePath={() =>
                    void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                  }
                  onCopyAbsolutePath={() =>
                    void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                  }
                  onSendToRex={(targetBlock) =>
                    void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, undefined, {
                      targetBlock,
                    })
                  }
                  onSendSelectionToRex={(anchor, targetBlock) =>
                    void handleSendSelectionToRex(anchor, targetBlock)
                  }
                  onAddReviewComment={handleAddReviewCommentDraft}
                  onBack={() => void navigateTabHistory(activeTab.id, -1)}
                  onForward={() => void navigateTabHistory(activeTab.id, 1)}
                  onChange={(val) => handleEditorChange(activeTab.id, val)}
                  onSave={() => void saveTab(activeTab.id)}
                  onReload={() => void reloadTabFromDisk(activeTab.id)}
                  onViewSource={() => changeViewMode(activeTab.id, "source")}
                  onNavigateLink={(url) => void navigateTabToAssetUrl(activeTab.id, url)}
                  onHashNavigate={(h) => handleTabHashNavigate(activeTab.id, h)}
                  onScrollChange={(x, y) => updateTabScroll(activeTab.id, x, y)}
                  onOpenInNewTab={(url) =>
                    void handleOpenBrowserAssetInNewTab(url, activeTab.rootPath)
                  }
                  onOpenExternal={(target) =>
                    void OpenWithDefaultApp(target || slotWebUrl || slotPath)
                  }
                  onDownloadRemote={
                    slotHost && slotKind !== "web"
                      ? () => void handleDownloadRemote(slotHost, slotPath)
                      : undefined
                  }
                  onNotify={pushToast}
                />
              );
            })()}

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
                        {currentWorkspace ? currentWorkspace.name : "Loupe for Rex"}
                      </h1>
                      <p className="text-[13px] text-[var(--text-muted)]">
                        {currentWorkspace
                          ? "Isolated Loupe workspace window"
                          : "Workspace explorer, previewer, and editor for Rex"}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5 text-[13px] max-w-[290px] mx-auto">
                    {[
                      { label: "New Tab", keys: [mod, "T"] },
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
                      onClick={openNewTab}
                      className="flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-card)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      <span>New Tab</span>
                    </button>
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
            ) : activeTab.kind === "newtab" ? (
              <div className="h-full w-full bg-[var(--bg-base)]" />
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
            ) : activeTab.viewMode === "diff" || activeTab.viewMode === "rich-diff" ? (
              (() => {
                const diff = activeTab.diff;
                if (!diff || (diff.loading && !diff.originalContent && !diff.baseAssetUrl && !diff.modifiedContent)) {
                  return (
                    <div className="h-full flex items-center justify-center text-sm text-[var(--text-muted)]">
                      Loading diff for {activeTab.name}...
                    </div>
                  );
                }
                if (diff.error) {
                  return (
                    <div className="h-full flex items-center justify-center p-6">
                      <div className="rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] p-5 text-center space-y-2 max-w-md">
                        <div className="text-sm font-medium text-[#ef4444]">
                          Unable to load diff
                        </div>
                        <div className="text-xs text-[var(--text-secondary)]">{diff.error}</div>
                      </div>
                    </div>
                  );
                }

                const effRoot =
                  activeTab.rootPath ||
                  activeTabGitInfo?.repoRoot ||
                  activeTab.path.replace(/[\\/][^\\/]+$/, "");
                const availableRefs = activeTabGitInfo?.availableRefs ?? [];
                const handleDiffModeChange =
                  diff.mode === "compare"
                    ? undefined
                    : (nextMode: "working" | "staged" | "branch") => {
                        const nextRef =
                          nextMode === "branch"
                            ? diff.baseRef && diff.baseRef !== "HEAD"
                              ? diff.baseRef
                              : activeTabGitInfo?.defaultBaseRef || ""
                            : "";
                        void loadTabGitDiff(activeTab.id, activeTab.path, effRoot, nextMode, nextRef);
                      };
                const handleDiffRefChange =
                  diff.mode === "compare"
                    ? undefined
                    : (nextRef: string) => {
                        void loadTabGitDiff(activeTab.id, activeTab.path, effRoot, "branch", nextRef);
                      };
                const handleDiffRefresh =
                  diff.mode === "compare"
                    ? undefined
                    : () => {
                        void loadTabGitDiff(
                          activeTab.id,
                          activeTab.path,
                          effRoot,
                          diff.mode === "staged"
                            ? "staged"
                            : diff.mode === "branch"
                              ? "branch"
                              : "working",
                          diff.baseRef
                        );
                      };

                if (activeTab.kind === "image") {
                  return (
                    <ImageDiffViewer
                      key={`img-diff-${activeTab.id}`}
                      name={activeTab.name}
                      baseUrl={diff.baseAssetUrl}
                      workingUrl={diff.workingAssetUrl || activeTab.localUrl}
                      originalExists={diff.originalExists}
                      modifiedExists={diff.modifiedExists}
                      mode={diff.mode}
                      baseLabel={diff.baseLabel}
                      activeBaseRef={diff.baseRef}
                      availableRefs={availableRefs}
                      compareName={diff.compareName}
                      oldRelPath={diff.oldRelPath}
                      reloadNonce={activeTab.reloadNonce}
                      defaultCheckerboard={settings.imageCheckerboard}
                      loading={diff.loading}
                      onChangeMode={handleDiffModeChange}
                      onChangeBaseRef={handleDiffRefChange}
                      onRefresh={handleDiffRefresh}
                    />
                  );
                }

                if (
                  (activeTab.kind === "html" || activeTab.kind === "svg") &&
                  !htmlDiffAsSource[activeTab.id]
                ) {
                  return (
                    <HtmlDiffViewer
                      key={`html-diff-${activeTab.id}`}
                      kind={activeTab.kind}
                      name={activeTab.name}
                      baseUrl={diff.baseAssetUrl}
                      workingUrl={diff.workingAssetUrl || activeTab.localUrl}
                      originalExists={diff.originalExists}
                      modifiedExists={diff.modifiedExists}
                      mode={diff.mode}
                      baseLabel={diff.baseLabel}
                      activeBaseRef={diff.baseRef}
                      availableRefs={availableRefs}
                      compareName={diff.compareName}
                      oldRelPath={diff.oldRelPath}
                      reloadNonce={activeTab.reloadNonce}
                      defaultCheckerboard={settings.imageCheckerboard}
                      loading={diff.loading}
                      onChangeMode={handleDiffModeChange}
                      onChangeBaseRef={handleDiffRefChange}
                      onRefresh={handleDiffRefresh}
                      onSwitchToSourceDiff={() =>
                        setHtmlDiffAsSource((prev) => ({ ...prev, [activeTab.id]: true }))
                      }
                    />
                  );
                }

                const liveModified =
                  diff.readOnlyModified || diff.mode === "staged"
                    ? diff.modifiedContent
                    : activeTab.content;

                if (activeTab.kind === "markdown" && activeTab.viewMode === "rich-diff") {
                  return (
                    <MarkdownDiffViewer
                      key={`md-rich-diff-${activeTab.id}`}
                      host={activeTab.host}
                      filePath={activeTab.path}
                      rootPath={activeTab.rootPath}
                      fileName={activeTab.name}
                      localUrl={activeTab.localUrl}
                      original={diff.originalContent}
                      modified={liveModified}
                      mode={diff.mode}
                      baseLabel={diff.baseLabel}
                      activeBaseRef={diff.baseRef}
                      availableRefs={availableRefs}
                      compareName={diff.compareName}
                      oldRelPath={diff.oldRelPath}
                      loading={diff.loading}
                      settings={settings}
                      osName={rexState.os}
                      hasTargetRexBlock={availableBlocks.length > 0}
                      targetRexBlock={effectiveTargetBlock}
                      availableBlocks={availableBlocks}
                      onChangeMode={handleDiffModeChange}
                      onChangeBaseRef={handleDiffRefChange}
                      onRefresh={handleDiffRefresh}
                      onSwitchToSourceDiff={() => changeViewMode(activeTab.id, "diff")}
                      onCopyRelativePath={() =>
                        void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                      }
                      onCopyAbsolutePath={() =>
                        void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                      }
                      onSendToRex={(targetBlock) =>
                        void handleSendToRex(
                          activeTab.host,
                          activeTab.path,
                          activeTab.rootPath,
                          undefined,
                          { targetBlock }
                        )
                      }
                      onSendSelectionToRex={(anchor, targetBlock) =>
                        void handleSendSelectionToRex(anchor, targetBlock)
                      }
                      onAddReviewComment={handleAddReviewCommentDraft}
                      onOpenRelativeLink={(href) =>
                        void handleOpenRelativeLink(
                          activeTab.id,
                          activeTab.host,
                          activeTab.path,
                          activeTab.rootPath,
                          href
                        )
                      }
                      onOpenExternalLink={(href) => void OpenWithDefaultApp(href)}
                    />
                  );
                }

                if (diff.isBinary || diff.isTooLarge) {
                  return (
                    <BinaryView
                      name={activeTab.name}
                      path={activeTab.path}
                      size={activeTab.size}
                      isTooLarge={diff.isTooLarge}
                      isRemote={!!activeTab.host}
                      fileManagerLabel={rexState.fileManagerLabel || "Reveal in File Manager"}
                      onReveal={() => void RevealInFileManager(activeTab.path)}
                      onOpenDefault={() => void OpenWithDefaultApp(activeTab.path)}
                      onDownloadRemote={() =>
                        void handleDownloadRemote(activeTab.host, activeTab.path)
                      }
                    />
                  );
                }

                return (
                  <CodeDiffViewer
                    key={`code-diff-${activeTab.id}-${diff.mode}-${diff.baseRefResolved}`}
                    host={activeTab.host}
                    filePath={activeTab.path}
                    rootPath={activeTab.rootPath}
                    fileName={activeTab.name}
                    original={diff.originalContent}
                    modified={liveModified}
                    mode={diff.mode}
                    baseLabel={diff.baseLabel}
                    activeBaseRef={diff.baseRef}
                    availableRefs={availableRefs}
                    compareName={diff.compareName}
                    oldRelPath={diff.oldRelPath}
                    readOnly={diff.readOnlyModified}
                    loading={diff.loading}
                    settings={settings}
                    isLightTheme={lightMode}
                    osName={rexState.os}
                    jumpToLine={activeTab.jumpToLine}
                    jumpToLineNonce={activeTab.jumpToLineNonce}
                    hasTargetRexBlock={availableBlocks.length > 0}
                    targetRexBlock={effectiveTargetBlock}
                    availableBlocks={availableBlocks}
                    reviewComments={activeTabReviewComments}
                    onChange={(val) => handleEditorChange(activeTab.id, val)}
                    onSave={() => void saveTab(activeTab.id)}
                    onChangeMode={handleDiffModeChange}
                    onChangeBaseRef={handleDiffRefChange}
                    onRefresh={
                      activeTab.kind === "html" || activeTab.kind === "svg"
                        ? () => {
                            setHtmlDiffAsSource((prev) => ({ ...prev, [activeTab.id]: false }));
                            handleDiffRefresh?.();
                          }
                        : handleDiffRefresh
                    }
                    onCopyRelativePath={() =>
                      void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                    }
                    onCopyAbsolutePath={() =>
                      void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                    }
                    onSendToRex={(targetBlock) =>
                      void handleSendToRex(
                        activeTab.host,
                        activeTab.path,
                        activeTab.rootPath,
                        undefined,
                        { targetBlock }
                      )
                    }
                    onSendSelectionToRex={(anchor, targetBlock) =>
                      void handleSendSelectionToRex(anchor, targetBlock)
                    }
                    onAddReviewComment={handleAddReviewCommentDraft}
                  />
                );
              })()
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
                key={`${activeTab.id}::${activeTab.path}`}
                content={activeTab.content}
                fileName={activeTab.name}
                host={activeTab.host}
                filePath={activeTab.path}
                rootPath={activeTab.rootPath}
                localUrl={activeTab.localUrl}
                viewMode={activeTab.viewMode}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                initialScrollTop={activeTab.history[activeTab.historyIndex]?.scrollY ?? 0}
                scrollRestoreNonce={activeTab.scrollRestoreNonce ?? 0}
                onScrollChange={(y) => updateTabScroll(activeTab.id, 0, y)}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                availableBlocks={availableBlocks}
                reviewComments={activeTabReviewComments}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(targetBlock) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, undefined, {
                    targetBlock,
                  })
                }
                onSendSelectionToRex={(anchor, targetBlock) =>
                  void handleSendSelectionToRex(anchor, targetBlock)
                }
                onAddReviewComment={handleAddReviewCommentDraft}
                onChange={(val) => handleEditorChange(activeTab.id, val)}
                onSave={() => void saveTab(activeTab.id)}
                onChangeViewMode={(mode) => changeViewMode(activeTab.id, mode)}
                onOpenRelativeLink={(href) =>
                  void handleOpenRelativeLink(
                    activeTab.id,
                    activeTab.host,
                    activeTab.path,
                    activeTab.rootPath,
                    href
                  )
                }
                onOpenExternalLink={(href) => void OpenWithDefaultApp(href)}
                onNotify={pushToast}
              />
            ) : activeTab.kind === "html" || activeTab.kind === "web" ? null : activeTab.kind ===
              "svg" ? (
              <HtmlPreview
                key={`${activeTab.id}::${activeTab.path}`}
                kind="svg"
                host={activeTab.host}
                filePath={activeTab.path}
                rootPath={activeTab.rootPath}
                fileName={activeTab.name}
                content={activeTab.content}
                localUrl={activeTab.localUrl}
                reloadNonce={activeTab.reloadNonce}
                viewMode={activeTab.viewMode}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                hidden={false}
                canGoBack={activeTab.historyIndex > 0}
                canGoForward={activeTab.historyIndex < activeTab.history.length - 1}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                availableBlocks={availableBlocks}
                reviewComments={activeTabReviewComments}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(targetBlock) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, undefined, {
                    targetBlock,
                  })
                }
                onSendSelectionToRex={(anchor, targetBlock) =>
                  void handleSendSelectionToRex(anchor, targetBlock)
                }
                onAddReviewComment={handleAddReviewCommentDraft}
                onBack={() => void navigateTabHistory(activeTab.id, -1)}
                onForward={() => void navigateTabHistory(activeTab.id, 1)}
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
                key={`${activeTab.id}::${activeTab.path}`}
                host={activeTab.host}
                filePath={activeTab.path}
                rootPath={activeTab.rootPath}
                fileName={activeTab.name}
                localUrl={activeTab.localUrl}
                size={activeTab.size}
                reloadNonce={activeTab.reloadNonce}
                defaultRenderer={settings.defaultPdfRenderer as "pdfjs" | "native"}
                isRemote={!!activeTab.host}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                availableBlocks={availableBlocks}
                onSendToRex={(targetBlock) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, undefined, {
                    targetBlock,
                  })
                }
                onSendSelectionToRex={(anchor, targetBlock) =>
                  void handleSendSelectionToRex(anchor, targetBlock)
                }
                onAddReviewComment={handleAddReviewCommentDraft}
              />
            ) : activeTab.kind === "image" ||
              activeTab.kind === "video" ||
              activeTab.kind === "audio" ? (
              <MediaViewer
                key={`${activeTab.id}::${activeTab.path}`}
                kind={activeTab.kind}
                name={activeTab.name}
                localUrl={activeTab.localUrl}
                size={activeTab.size}
                reloadNonce={activeTab.reloadNonce}
                defaultCheckerboard={settings.imageCheckerboard}
                isRemote={!!activeTab.host}
              />
            ) : (
              <CodeEditor
                key={`${activeTab.id}::${activeTab.path}`}
                value={activeTab.content}
                fileName={activeTab.name}
                host={activeTab.host}
                filePath={activeTab.path}
                rootPath={activeTab.rootPath}
                settings={settings}
                isLightTheme={lightMode}
                jumpToLine={activeTab.jumpToLine}
                jumpToLineNonce={activeTab.jumpToLineNonce}
                osName={rexState.os}
                hasTargetRexBlock={availableBlocks.length > 0}
                targetRexBlock={effectiveTargetBlock}
                availableBlocks={availableBlocks}
                reviewComments={activeTabReviewComments}
                onToggleWordWrap={toggleWordWrap}
                onCopyRelativePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "relative")
                }
                onCopyAbsolutePath={() =>
                  void handleCopyPath(activeTab.path, activeTab.rootPath, "absolute")
                }
                onSendToRex={(targetBlock) =>
                  void handleSendToRex(activeTab.host, activeTab.path, activeTab.rootPath, undefined, {
                    targetBlock,
                  })
                }
                onSendSelectionToRex={(anchor, targetBlock) =>
                  void handleSendSelectionToRex(anchor, targetBlock)
                }
                onAddReviewComment={handleAddReviewCommentDraft}
                onChange={(val) => handleEditorChange(activeTab.id, val)}
                onSave={() => void saveTab(activeTab.id)}
              />
            )}
          </div>

          {/* Batched Inline Review Comments Queue Bar / Drawer */}
          <ReviewQueueBar
            comments={reviewComments}
            availableBlocks={availableBlocks}
            targetRexBlock={effectiveTargetBlock}
            onJumpToComment={handleJumpToReviewComment}
            onUpdateComment={(id, body) =>
              setReviewComments((prev) => prev.map((c) => (c.id === id ? { ...c, body } : c)))
            }
            onDeleteComment={(id) =>
              setReviewComments((prev) => prev.filter((c) => c.id !== id))
            }
            onClearAll={() => setReviewComments([])}
            onSendReview={(targetBlock, clearAfter) =>
              void handleSendReviewBatch(targetBlock, clearAfter)
            }
          />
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
        compareAnchor={compareAnchor}
        activeTabCompareTarget={activeTabCompareTarget}
        onClose={() => setContextMenu(null)}
        onOpen={(host, p, r, forceSrc) => void openFile(host, p, r, forceSrc)}
        onOpenDiff={(p, r) => void openFileDiff(p, r, { preview: false })}
        onSelectForCompare={(anchor) => {
          setCompareAnchor(anchor);
          pushToast(`Selected ${anchor.name} for compare`, "info");
        }}
        onCompareWith={(base, target) => void openCompareFiles(base, target)}
        onOpenInNewWindow={(host, p, r) => void openFileInNewWindow(host, p, r)}
        onSendToRex={(host, p, r, targetBlock) =>
          void handleSendToRex(host, p, r, undefined, { targetBlock })
        }
        onOpenInRex={(host, sessionId, cwd) => void handleOpenInRex(host, sessionId, cwd)}
        onOpenFolderWorkspace={(host, dirPath, name) =>
          void handleCreateWorkspace({
            scope: { kind: "folder", host, path: dirPath },
            name,
            color: "",
            theme: "",
          })
        }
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
        compareAnchor={compareAnchor}
        onClose={() => setTabContextMenu(null)}
        onKeepOpen={pinTab}
        onMoveToNewWindow={(tabId) => void detachTabToNewWindow(tabId, 0, 0)}
        onToggleDiffMode={toggleTabDiffMode}
        onSelectForCompare={(anchor) => {
          setCompareAnchor(anchor);
          pushToast(`Selected ${anchor.name} for compare`, "info");
        }}
        onCompareWith={(base, target) => void openCompareFiles(base, target)}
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
        workspace={
          settingsWorkspaceId
            ? ((workspacesState.workspaces ?? []).find((w) => w.id === settingsWorkspaceId) ??
              currentWorkspace)
            : currentWorkspace
        }
        onUpdateWorkspace={(req) => void handleUpdateWorkspace(req)}
        onRemoveWorkspace={(wsId) => void handleRemoveWorkspace(wsId)}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsInitialTab(undefined);
          setSettingsWorkspaceId(null);
          refreshAgentIntegrationStatus();
        }}
        onUpdate={updateSettings}
        onToggleRemoteHost={handleToggleRemoteHost}
        onReset={handleResetSettings}
      />

      {/* Workspace Switcher Popover (Mod+Shift+W) */}
      <WorkspaceSwitcher
        open={workspaceSwitcherOpen}
        anchorLeft={workspaceSwitcherAnchor.left}
        anchorTop={workspaceSwitcherAnchor.top}
        osName={rexState.os}
        currentWorkspaceId={effectiveWorkspaceId}
        workspacesState={workspacesState}
        sessions={rexState.sessions ?? []}
        hosts={rexState.hosts ?? []}
        manualRoots={manualRoots}
        onClose={() => {
          setWorkspaceSwitcherOpen(false);
        }}
        onFocusMain={() => void handleFocusMain()}
        onOpenWorkspace={(wsId) => void handleOpenWorkspace(wsId)}
        onRemoveWorkspace={(wsId) => void handleRemoveWorkspace(wsId)}
        onCreateWorkspace={(req) => void handleCreateWorkspace(req)}
        onPickFolderWorkspace={() => void handlePickFolderWorkspace()}
        onCustomizeWorkspace={(wsId) => openWorkspaceSettings(wsId)}
        onWorkspaceContextMenu={(e, ws, isOpen) => {
          setContextMenu(null);
          setTabContextMenu(null);
          setWorkspaceMenu({
            kind: "portal",
            x: e.clientX,
            y: e.clientY,
            workspace: ws,
            isOpen,
          });
        }}
        onReopenLastSet={() => void handleReopenLastWorkspaceSet()}
      />

      {/* Context menu for Main workspace portal buttons & session headers */}
      <WorkspaceContextMenu
        menu={workspaceMenu}
        onClose={() => setWorkspaceMenu(null)}
        onOpenWorkspace={(wsId) => void handleOpenWorkspace(wsId)}
        onCloseWorkspaceWindow={(wsId) => void handleCloseWorkspaceWindow(wsId)}
        onCustomizeWorkspace={(wsId) => openWorkspaceSettings(wsId)}
        onRemoveWorkspace={(wsId) => void handleRemoveWorkspace(wsId)}
        onCreateSessionWorkspace={(s: RexSession) =>
          void handleCreateWorkspace({
            scope: {
              kind: "session",
              host: s.host || "",
              sessionId: s.sessionId,
              sessionLabel: s.label || "",
            },
            name: s.label || s.sessionId.slice(0, 12),
            color: "",
            theme: "",
          })
        }
        onCreateHostWorkspace={(host: string) =>
          void handleCreateWorkspace({
            scope: { kind: "host", host },
            name: host || "Local",
            color: "",
            theme: "",
          })
        }
      />

      {/* Inline Review Comment Composer Modal */}
      <ReviewCommentComposer
        draft={pendingCommentDraft}
        osName={rexState.os}
        onCancel={() => setPendingCommentDraft(null)}
        onSubmit={handleSubmitReviewComment}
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
