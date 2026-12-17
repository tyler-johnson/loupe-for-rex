import type { FileContent, FileEntry } from "../bindings/loupe-for-rex/models";

export type ViewMode = "preview" | "split" | "source";

export type TabKind = FileContent["kind"] | "newtab" | "web";

export interface TabHistoryEntry {
  kind: "newtab" | "web" | "file";
  host: string;
  path: string;
  rootPath: string;
  webUrl?: string;
  hash?: string;
  scrollX: number;
  scrollY: number;
}

export function isPreviewBrowserKind(kind: TabKind): boolean {
  return (
    kind === "newtab" ||
    kind === "web" ||
    kind === "html" ||
    kind === "svg" ||
    kind === "markdown" ||
    kind === "image" ||
    kind === "video" ||
    kind === "audio" ||
    kind === "pdf"
  );
}

export interface TabItem {
  id: string; // stable tab identifier (scoped path key or generated newtab id)
  host: string; // "" for local, host label for remote Rex machine
  path: string;
  rootPath: string;
  name: string;
  ext: string;
  kind: TabKind;
  localUrl: string;
  /** External http(s):// URL when kind === "web". */
  webUrl?: string;
  /** Optional #hash fragment for file-backed preview navigation. */
  hash?: string;
  encoding: string;
  size: number;
  modTime: number;
  isTooLarge: boolean;
  /** Latest saved disk content (for text/md/html/svg). */
  diskContent: string;
  /** Current buffer content in editor. */
  content: string;
  dirty: boolean;
  /** True for VS Code-style transient preview tabs (replaced on next single-click). */
  preview?: boolean;
  viewMode: ViewMode;
  /** Set when disk changes while dirty === true. */
  externalChangePending: boolean;
  /** Incremented to bust iframe/media cache on disk reload. */
  reloadNonce: number;
  /** Optional 1-based line number to jump to in CodeEditor. */
  jumpToLine?: number;
  /** Incremented on every explicit jump-to-line request so repeat jumps trigger cleanly. */
  jumpToLineNonce?: number;
  /** Per-tab browser navigation history stack (Back / Forward + scroll restoration). */
  history: TabHistoryEntry[];
  historyIndex: number;
  /** Incremented to re-apply saved scroll on Back/Forward/Reload. */
  scrollRestoreNonce?: number;
  /** Incremented to focus & select the address bar (e.g. New Tab or Ctrl/Cmd+L). */
  focusAddressNonce?: number;
  loading: boolean;
  error?: string;
}

export interface TargetRexBlock {
  host: string; // "" for local, host label for remote Rex machine
  sessionId: string;
  sessionLabel: string;
  blockId: string;
  blockLabel: string;
  title: string;
  app: string;
  processName: string;
  cwd: string;
  focused: boolean;
}

export function targetBlockKey(b: Pick<TargetRexBlock, "host" | "sessionId" | "blockId">): string {
  return `${b.host}::${b.sessionId}::${b.blockId}`;
}

export interface ContextMenuState {
  x: number;
  y: number;
  host: string;
  sessionId?: string;
  blockId?: string;
  entry: FileEntry;
  rootPath: string;
  defaultRexSubOpen?: boolean;
}

export interface TabContextMenuState {
  x: number;
  y: number;
  tab: TabItem;
  tabIndex: number;
  totalTabs: number;
  hasCleanTabs: boolean;
}

export type PromptDialogState =
  | {
      kind: "new-file";
      parentDir: string;
    }
  | {
      kind: "new-folder";
      parentDir: string;
    }
  | {
      kind: "rename";
      targetPath: string;
      currentName: string;
    }
  | {
      kind: "delete";
      targetPath: string;
      name: string;
      isDir: boolean;
    };

export interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "error";
}
