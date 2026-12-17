import type {
  ManualRoot,
  RexSession,
  RexState,
  WorkspaceProfile,
  WorkspaceScope,
} from "../../bindings/loupe-for-rex/models";
import type { TargetRexBlock } from "../types";

export const MAIN_WORKSPACE_ID = "main";

export type WorkspaceColorId = "none" | "blue" | "purple" | "green" | "amber" | "rose" | "teal";

export interface WorkspaceColorMeta {
  id: WorkspaceColorId;
  label: string;
  dot: string;
  bar: string;
  soft: string;
  border: string;
}

export const WORKSPACE_COLORS: WorkspaceColorMeta[] = [
  {
    id: "none",
    label: "None",
    dot: "var(--text-muted)",
    bar: "transparent",
    soft: "transparent",
    border: "var(--border-card)",
  },
  {
    id: "blue",
    label: "Blue",
    dot: "#5b8af5",
    bar: "#5b8af5",
    soft: "rgba(91, 138, 245, 0.14)",
    border: "rgba(91, 138, 245, 0.42)",
  },
  {
    id: "purple",
    label: "Purple",
    dot: "#a78bfa",
    bar: "#a78bfa",
    soft: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.42)",
  },
  {
    id: "green",
    label: "Green",
    dot: "#34d399",
    bar: "#34d399",
    soft: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.42)",
  },
  {
    id: "amber",
    label: "Amber",
    dot: "#f59e0b",
    bar: "#f59e0b",
    soft: "rgba(245, 158, 11, 0.15)",
    border: "rgba(245, 158, 11, 0.45)",
  },
  {
    id: "rose",
    label: "Rose",
    dot: "#f43f5e",
    bar: "#f43f5e",
    soft: "rgba(244, 63, 94, 0.14)",
    border: "rgba(244, 63, 94, 0.42)",
  },
  {
    id: "teal",
    label: "Teal",
    dot: "#2dd4bf",
    bar: "#2dd4bf",
    soft: "rgba(45, 212, 191, 0.14)",
    border: "rgba(45, 212, 191, 0.42)",
  },
];

export function getWorkspaceColorMeta(color?: string): WorkspaceColorMeta {
  const found = WORKSPACE_COLORS.find((c) => c.id === color);
  return found ?? WORKSPACE_COLORS[0];
}

export function normalizeWorkspacePath(p: string, host: string, osName: string): string {
  const trimmed = (p || "").trim();
  if (!trimmed) return "";
  let slashed = trimmed.replace(/\\/g, "/");
  while (slashed.length > 1 && slashed.endsWith("/")) {
    if (slashed.length === 3 && /^[a-zA-Z]:\/$/.test(slashed)) {
      break;
    }
    slashed = slashed.slice(0, -1);
  }
  const isWin = (!host && osName === "windows") || /^[a-zA-Z]:(\/|$)/.test(slashed);
  return isWin ? slashed.toLowerCase() : slashed;
}

export function pathEqualsInWorkspace(
  a: string,
  b: string,
  host: string,
  osName: string
): boolean {
  const na = normalizeWorkspacePath(a, host, osName);
  const nb = normalizeWorkspacePath(b, host, osName);
  return na !== "" && na === nb;
}

export function pathWithinWorkspace(
  dirPath: string,
  candidatePath: string,
  host: string,
  osName: string
): boolean {
  const normDir = normalizeWorkspacePath(dirPath, host, osName);
  const normCand = normalizeWorkspacePath(candidatePath, host, osName);
  if (!normDir || !normCand) return false;
  if (normCand === normDir) return true;
  if (normDir === "/") return normCand.startsWith("/");
  if (normDir.endsWith("/")) return normCand.startsWith(normDir);
  return normCand.startsWith(normDir + "/");
}

export function sessionMatchesScope(
  session: Pick<RexSession, "host" | "sessionId" | "label">,
  scope: WorkspaceScope
): boolean {
  if (scope.kind !== "session") return false;
  if ((session.host || "") !== (scope.host || "")) return false;
  if (scope.sessionId && session.sessionId === scope.sessionId) return true;
  if (
    scope.sessionLabel &&
    session.label &&
    session.label.toLowerCase() === scope.sessionLabel.toLowerCase()
  ) {
    return true;
  }
  if (
    scope.sessionLabel &&
    session.sessionId &&
    session.sessionId.toLowerCase() === scope.sessionLabel.toLowerCase()
  ) {
    return true;
  }
  return false;
}

export function findFolderWorkspace(
  workspaces: WorkspaceProfile[],
  host: string,
  dirPath: string,
  osName: string
): WorkspaceProfile | undefined {
  const h = host || "";
  return workspaces.find(
    (ws) =>
      ws.scope.kind === "folder" &&
      (ws.scope.host || "") === h &&
      pathEqualsInWorkspace(ws.scope.path || "", dirPath, h, osName)
  );
}

export function findHostWorkspace(
  workspaces: WorkspaceProfile[],
  host: string
): WorkspaceProfile | undefined {
  const h = host || "";
  return workspaces.find(
    (ws) => ws.scope.kind === "host" && (ws.scope.host || "") === h
  );
}

export function findSessionWorkspace(
  workspaces: WorkspaceProfile[],
  session: Pick<RexSession, "host" | "sessionId" | "label">
): WorkspaceProfile | undefined {
  return workspaces.find((ws) => sessionMatchesScope(session, ws.scope));
}

export function filterBlocksForWorkspace(
  allBlocks: TargetRexBlock[],
  scope: WorkspaceScope,
  workspaces: WorkspaceProfile[],
  openWorkspaceIds: Set<string>,
  workspacePinnedRoots: ManualRoot[],
  osName: string
): TargetRexBlock[] {
  if (scope.kind === "folder") {
    const scopeHost = scope.host || "";
    const scopePath = scope.path || "";
    return allBlocks.filter((b) => {
      if (b.host === scopeHost && b.cwd && pathWithinWorkspace(scopePath, b.cwd, scopeHost, osName)) {
        return true;
      }
      if (!b.host && b.cwd) {
        return workspacePinnedRoots.some((m) => pathWithinWorkspace(m.path, b.cwd, "", osName));
      }
      return false;
    });
  }

  if (scope.kind === "host") {
    const scopeHost = scope.host || "";
    return allBlocks.filter((b) => {
      if (b.host === scopeHost) return true;
      if (!b.host && b.cwd) {
        return workspacePinnedRoots.some((m) => pathWithinWorkspace(m.path, b.cwd, "", osName));
      }
      return false;
    });
  }

  if (scope.kind === "session") {
    const scopeHost = scope.host || "";
    return allBlocks.filter((b) => {
      if (
        b.host === scopeHost &&
        ((scope.sessionId && b.sessionId === scope.sessionId) ||
          (scope.sessionLabel &&
            b.sessionLabel.toLowerCase() === scope.sessionLabel.toLowerCase()))
      ) {
        return true;
      }
      if (!b.host && b.cwd) {
        return workspacePinnedRoots.some((m) => pathWithinWorkspace(m.path, b.cwd, "", osName));
      }
      return false;
    });
  }

  // Main ("all"): exclude blocks claimed by currently OPEN scoped workspaces.
  const openScoped = workspaces.filter((ws) => openWorkspaceIds.has(ws.id));
  if (openScoped.length === 0) return allBlocks;

  return allBlocks.filter((b) => {
    for (const ws of openScoped) {
      const wsHost = ws.scope.host || "";
      if (ws.scope.kind === "folder") {
        if (b.host === wsHost && b.cwd && pathWithinWorkspace(ws.scope.path || "", b.cwd, wsHost, osName)) {
          return false;
        }
      } else if (ws.scope.kind === "session") {
        if (
          b.host === wsHost &&
          ((ws.scope.sessionId && b.sessionId === ws.scope.sessionId) ||
            (ws.scope.sessionLabel &&
              b.sessionLabel.toLowerCase() === ws.scope.sessionLabel.toLowerCase()))
        ) {
          return false;
        }
      } else if (ws.scope.kind === "host") {
        if (b.host === wsHost) {
          return false;
        }
      }
    }
    return true;
  });
}

export function scopeSummaryLabel(scope: WorkspaceScope): string {
  switch (scope.kind) {
    case "all":
      return "All unclaimed folders & sessions";
    case "folder":
      return scope.host ? `${scope.host} · ${scope.path || ""}` : scope.path || "";
    case "host":
      return scope.host ? `Remote host · ${scope.host}` : "Local host";
    case "session": {
      const lbl = scope.sessionLabel || scope.sessionId || "Session";
      return scope.host ? `${scope.host} · Session ${lbl}` : `Session · ${lbl}`;
    }
    default:
      return "";
  }
}

export interface WorkspaceStatusBanner {
  tone: "warning" | "info";
  title: string;
  detail: string;
  actionKind: "refresh" | "enable-host";
  actionLabel: string;
  hostToEnable?: string;
}

export function getWorkspaceStatusBanner(
  scope: WorkspaceScope,
  rexState: RexState
): WorkspaceStatusBanner | null {
  if (scope.kind === "all") return null;

  if ((scope.kind === "host" || scope.kind === "folder") && scope.host) {
    const matchedHost = (rexState.hosts ?? []).find((h) => h.label === scope.host);
    if (matchedHost && !matchedHost.enabled) {
      return {
        tone: "warning",
        title: `Remote host "${scope.host}" is hidden`,
        detail: "Re-enable this remote host to browse files and send paths to Rex.",
        actionKind: "enable-host",
        actionLabel: "Enable Host",
        hostToEnable: scope.host,
      };
    }
    if (!rexState.connecting && (!matchedHost || (!matchedHost.connected && !matchedHost.connecting))) {
      return {
        tone: "warning",
        title: `Remote host "${scope.host}" is disconnected`,
        detail: matchedHost?.error || "Waiting for Rex connection to this remote machine.",
        actionKind: "refresh",
        actionLabel: "Reconnect",
      };
    }
  }

  if (scope.kind === "session") {
    if (scope.host) {
      const matchedHost = (rexState.hosts ?? []).find((h) => h.label === scope.host);
      if (matchedHost && !matchedHost.enabled) {
        return {
          tone: "warning",
          title: `Remote host "${scope.host}" is hidden`,
          detail: "Re-enable this remote host to reconnect to this session.",
          actionKind: "enable-host",
          actionLabel: "Enable Host",
          hostToEnable: scope.host,
        };
      }
    }
    const foundSession = (rexState.sessions ?? []).some((s) => sessionMatchesScope(s, scope));
    if (!rexState.connecting && !foundSession) {
      const label = scope.sessionLabel || scope.sessionId || "this session";
      return {
        tone: "info",
        title: rexState.connected
          ? `Rex session "${label}" is not active`
          : "Rex is not connected",
        detail: rexState.connected
          ? "Start or reattach the session in Rex, or return this workspace to Main."
          : "Reconnect to Rex or return this workspace to Main.",
        actionKind: "refresh",
        actionLabel: "Refresh Rex",
      };
    }
  }

  return null;
}

export function workspaceScopeDisplayKind(scope: WorkspaceScope): string {
  switch (scope.kind) {
    case "folder":
      return scope.host ? "Remote Folder" : "Folder";
    case "host":
      return scope.host ? "Remote Host" : "Local Host";
    case "session":
      return "Rex Session";
    default:
      return "Main";
  }
}
