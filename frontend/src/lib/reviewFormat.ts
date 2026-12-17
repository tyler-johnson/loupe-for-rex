import type { GitDiffMode, ReviewComment, SelectionAnchor } from "../types";

export interface ParsedDeepLinkBase {
  mode: "working" | "staged" | "branch";
  baseRef: string;
}

export function parseDeepLinkBase(rawBase?: string): ParsedDeepLinkBase {
  const trimmed = (rawBase ?? "").trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === "head" || lower === "working") {
    return { mode: "working", baseRef: "" };
  }
  if (lower === "staged" || lower === "index") {
    return { mode: "staged", baseRef: "" };
  }
  if (lower === "branch" || lower === "merge-base") {
    return { mode: "branch", baseRef: "" };
  }
  return { mode: "branch", baseRef: trimmed };
}

export function inferFenceLanguage(fileName: string): string {
  const lower = (fileName.split(/[\\/]/).pop() || fileName).toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = lower.slice(dot + 1);
  const map: Record<string, string> = {
    ts: "ts",
    tsx: "tsx",
    mts: "ts",
    cts: "ts",
    js: "js",
    jsx: "jsx",
    mjs: "js",
    cjs: "js",
    go: "go",
    py: "python",
    rs: "rust",
    rb: "ruby",
    java: "java",
    kt: "kotlin",
    cs: "csharp",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    c: "c",
    h: "cpp",
    hpp: "cpp",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    toml: "toml",
    xml: "xml",
    svg: "xml",
    md: "markdown",
    mdx: "markdown",
    sh: "bash",
    bash: "bash",
    zsh: "zsh",
    ps1: "powershell",
    sql: "sql",
    diff: "diff",
    patch: "diff",
    lua: "lua",
    swift: "swift",
    php: "php",
  };
  return map[ext] || "";
}

export function formatLineAnchorSuffix(
  startLine?: number,
  endLine?: number,
  page?: number,
  heading?: string,
  diffSide?: "original" | "modified",
  diffBaseLabel?: string
): string {
  let suffix = "";
  if (startLine && startLine > 0) {
    if (endLine && endLine > startLine) {
      suffix = `:L${startLine}-L${endLine}`;
    } else {
      suffix = `:L${startLine}`;
    }
  }
  const tags: string[] = [];
  if (page && page > 0) {
    tags.push(`p.${page}`);
  }
  if (heading) {
    tags.push(`§ ${heading}`);
  }
  if (diffSide === "original") {
    tags.push(diffBaseLabel ? `before: ${diffBaseLabel}` : "before");
  }
  if (tags.length > 0) {
    suffix += ` (${tags.join(", ")})`;
  }
  return suffix;
}

export function isCodeLikeFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith(".md") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".pdf") ||
    lower.endsWith(".txt")
  ) {
    return false;
  }
  return true;
}

export function formatSelectionPayload(formattedPath: string, anchor: SelectionAnchor): string {
  const linePart = formatLineAnchorSuffix(
    anchor.startLine,
    anchor.endLine,
    anchor.page,
    anchor.heading,
    anchor.diffSide,
    anchor.diffBaseLabel
  );
  // Insert :Lstart-Lend inside quotes if formattedPath is quoted like @"my file.ts" -> @"my file.ts":L1-L5
  const header = `${formattedPath}${linePart}`;
  const rawSelection = anchor.selectedText.replace(/\r\n/g, "\n").trimEnd();
  if (!rawSelection.trim()) {
    return header;
  }

  // Cap very long selections gently so terminal paste remains clean
  const lines = rawSelection.split("\n");
  const capped =
    lines.length > 80
      ? [...lines.slice(0, 80), `... (${lines.length - 80} more lines truncated)`].join("\n")
      : rawSelection;

  if (isCodeLikeFile(anchor.fileName)) {
    const lang = inferFenceLanguage(anchor.fileName);
    const fence = capped.includes("```") ? "````" : "```";
    return `${header}\n${fence}${lang}\n${capped}\n${fence}\n`;
  }

  const quoted = capped
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return `${header}\n${quoted}\n`;
}

export interface FormattedReviewItem {
  comment: ReviewComment;
  formattedPath: string;
}

export function formatReviewBatchPayload(items: FormattedReviewItem[]): string {
  if (items.length === 0) return "";
  const lines: string[] = [];
  if (items.length === 1) {
    lines.push("Review comment:");
  } else {
    lines.push(`Review comments (${items.length}):`);
  }
  lines.push("");

  items.forEach(({ comment, formattedPath }, idx) => {
    const anchor = formatLineAnchorSuffix(
      comment.startLine,
      comment.endLine,
      comment.page,
      comment.heading,
      comment.diffSide,
      comment.diffBaseLabel
    );
    const prefix = items.length > 1 ? `${idx + 1}. ` : "- ";
    lines.push(`${prefix}${formattedPath}${anchor}`);

    const snippet = (comment.selectedText ?? "").replace(/\r\n/g, "\n").trim();
    if (snippet) {
      const snipLines = snippet.split("\n");
      const trimmedSnip =
        snipLines.length > 8
          ? [...snipLines.slice(0, 8), `... (+${snipLines.length - 8} lines)`]
          : snipLines;
      for (const sl of trimmedSnip) {
        lines.push(`   > ${sl}`);
      }
    }
    const bodyLines = comment.body.replace(/\r\n/g, "\n").trim().split("\n");
    for (const bl of bodyLines) {
      lines.push(`   ${bl}`);
    }
    lines.push("");
  });

  return lines.join("\n").trimEnd() + "\n";
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, "")
    .replace(/^\s*\d+\.\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface MarkdownSourceLocation {
  startLine?: number;
  endLine?: number;
  heading?: string;
}

/**
 * Best-effort mapper from highlighted rendered Markdown text back to 1-based source line numbers
 * and nearest preceding Markdown heading.
 */
export function mapMarkdownSelectionToLines(
  rawMarkdown: string,
  selectedText: string
): MarkdownSourceLocation {
  const needle = selectedText.replace(/\r\n/g, "\n").trim();
  if (!rawMarkdown || !needle) return {};

  const rawLines = rawMarkdown.replace(/\r\n/g, "\n").split("\n");
  const strippedLines = rawLines.map(stripInlineMarkdown);

  const findNearestHeading = (lineIdx: number): string | undefined => {
    for (let i = Math.min(lineIdx, rawLines.length - 1); i >= 0; i--) {
      const m = rawLines[i].match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
      if (m) {
        return stripInlineMarkdown(m[1]);
      }
    }
    return undefined;
  };

  // 1. Direct substring match in raw markdown
  const rawJoined = rawLines.join("\n");
  const directIdx = rawJoined.indexOf(needle);
  if (directIdx >= 0) {
    const before = rawJoined.slice(0, directIdx);
    const startLine = before.split("\n").length;
    const endLine = startLine + needle.split("\n").length - 1;
    return { startLine, endLine, heading: findNearestHeading(startLine - 1) };
  }

  // 2. Match against stripped lines (handles bold/italic/links/code spans stripped during rendering)
  const needleLines = needle
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (needleLines.length === 0) return {};

  const firstNeedle = needleLines[0];
  const lastNeedle = needleLines[needleLines.length - 1];

  const findLineMatching = (fragment: string, fromIdx: number): number => {
    if (!fragment) return -1;
    const lowerFrag = fragment.toLowerCase();
    for (let i = fromIdx; i < strippedLines.length; i++) {
      if (strippedLines[i].toLowerCase().includes(lowerFrag)) {
        return i;
      }
    }
    // Try shorter prefix if selection spans across wrapped markdown lines
    if (lowerFrag.length > 24) {
      const shortFrag = lowerFrag.slice(0, 24);
      for (let i = fromIdx; i < strippedLines.length; i++) {
        if (strippedLines[i].toLowerCase().includes(shortFrag)) {
          return i;
        }
      }
    }
    return -1;
  };

  const startIdx = findLineMatching(firstNeedle, 0);
  if (startIdx >= 0) {
    let endIdx = startIdx;
    if (needleLines.length > 1) {
      const foundEnd = findLineMatching(lastNeedle, startIdx);
      if (foundEnd >= startIdx) {
        endIdx = foundEnd;
      }
    } else if (firstNeedle.length > strippedLines[startIdx].length + 4) {
      // Single visual paragraph that wraps over multiple raw lines
      let acc = strippedLines[startIdx];
      let j = startIdx + 1;
      while (j < strippedLines.length && strippedLines[j] !== "" && acc.length < firstNeedle.length + 20) {
        acc += " " + strippedLines[j];
        endIdx = j;
        if (acc.toLowerCase().includes(firstNeedle.toLowerCase())) {
          break;
        }
        j++;
      }
    }
    return {
      startLine: startIdx + 1,
      endLine: endIdx + 1,
      heading: findNearestHeading(startIdx),
    };
  }

  return {};
}

export function diffModeLabel(mode: GitDiffMode, baseRef?: string): string {
  switch (mode) {
    case "staged":
      return "Staged vs HEAD";
    case "branch":
      return baseRef ? `vs ${baseRef}` : "vs Branch";
    case "compare":
      return "Compare";
    default:
      return "Working vs HEAD";
  }
}
