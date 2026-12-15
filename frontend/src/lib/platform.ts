export function isMacOS(osName: string): boolean {
  if (osName) {
    return osName === "darwin";
  }
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform);
}

export function modKeyLabel(osName: string): string {
  return isMacOS(osName) ? "⌘" : "Ctrl";
}

export function isModEvent(e: KeyboardEvent | React.KeyboardEvent, osName: string): boolean {
  return isMacOS(osName) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function normalizePathKey(p: string, osName: string): string {
  const cleaned = p.replace(/[\\/]+$/, "");
  return osName === "windows" ? cleaned.toLowerCase() : cleaned;
}

export function scopedPathKey(host: string, p: string, osName: string): string {
  const cleaned = p.replace(/[\\/]+$/, "") || p;
  if (!host) {
    return `::${normalizePathKey(cleaned, osName)}`;
  }
  const isRemoteWin = /^[a-zA-Z]:[\\/]/.test(cleaned);
  return `${host}::${isRemoteWin ? cleaned.toLowerCase() : cleaned}`;
}

export const PINNED_TREE_SCOPE = "pinned";

export function sessionTreeScope(host: string, sessionId: string): string {
  return `session:${host}::${sessionId}`;
}

export function treeNodeKey(scope: string, host: string, dirPath: string, osName: string): string {
  const pathKey = scopedPathKey(host, dirPath, osName);
  return scope ? `${scope}@@${pathKey}` : pathKey;
}

export function formatBytes(bytes: number): string {
  if (bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unitIdx]}`;
}

export function isEditableKind(kind: string): boolean {
  return kind === "text" || kind === "markdown" || kind === "html" || kind === "svg";
}

export function defaultViewModeForKind(kind: string): "preview" | "split" | "source" {
  if (kind === "markdown" || kind === "html" || kind === "svg" || kind === "pdf" || kind === "image" || kind === "video" || kind === "audio") {
    return "preview";
  }
  return "source";
}

export function relativeDisplayPath(fullPath: string, rootPath: string): string {
  if (!rootPath) return fullPath;
  const normFull = fullPath.replace(/\\/g, "/");
  const normRoot = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normFull.toLowerCase().startsWith((normRoot + "/").toLowerCase())) {
    return normFull.slice(normRoot.length + 1);
  }
  return fullPath;
}
