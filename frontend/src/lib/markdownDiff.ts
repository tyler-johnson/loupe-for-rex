import { diffLines, diffWordsWithSpace } from "diff";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface MarkdownBlock {
  kind: "fence" | "table" | "heading" | "list" | "blockquote" | "hr" | "paragraph";
  raw: string;
}

/**
 * Splits a Markdown document into coarse structural blocks so rendered rich diffs
 * preserve headings, lists, tables, callouts, and fenced code blocks cleanly.
 */
function splitMarkdownBlocks(src: string): MarkdownBlock[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const buf = [line];
      i++;
      while (i < lines.length) {
        buf.push(lines[i]);
        const closeRe = new RegExp(`^\\s*${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
        i++;
        if (closeRe.test(buf[buf.length - 1])) {
          break;
        }
      }
      blocks.push({ kind: "fence", raw: buf.join("\n") });
      continue;
    }

    // Heading (# ...)
    if (/^\s{0,3}#{1,6}\s+/.test(line)) {
      blocks.push({ kind: "heading", raw: line });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: "hr", raw: line });
      i++;
      continue;
    }

    // Blockquote / Callout
    if (/^\s{0,3}>/.test(line)) {
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() !== "" && /^\s{0,3}>/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ kind: "blockquote", raw: buf.join("\n") });
      continue;
    }

    // GFM Table (header row with | followed by separator row)
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const buf = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ kind: "table", raw: buf.join("\n") });
      continue;
    }

    // List item block (keep contiguous list items together)
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() !== "") {
        if (
          /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]) ||
          /^\s{2,}/.test(lines[i])
        ) {
          buf.push(lines[i]);
          i++;
        } else {
          break;
        }
      }
      blocks.push({ kind: "list", raw: buf.join("\n") });
      continue;
    }

    // Paragraph
    const buf = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s{0,3}#{1,6}\s+/.test(lines[i]) &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
      !/^\s{0,3}>/.test(lines[i]) &&
      !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "paragraph", raw: buf.join("\n") });
  }

  return blocks;
}

function diffInlineText(oldText: string, newText: string): string {
  const parts = diffWordsWithSpace(oldText, newText);
  return parts
    .map((part) => {
      if (part.added) {
        return `<ins class="loupe-diff-ins">${part.value}</ins>`;
      }
      if (part.removed) {
        return `<del class="loupe-diff-del">${part.value}</del>`;
      }
      return part.value;
    })
    .join("");
}

function diffCodeFence(oldBlock: string, newBlock: string): string {
  const stripFence = (b: string) => {
    const lines = b.split("\n");
    const first = lines[0] ?? "";
    const lang = first.replace(/^\s*(?:`{3,}|~{3,})/, "").trim();
    const inner = lines.slice(1);
    if (inner.length > 0 && /^\s*(?:`{3,}|~{3,})\s*$/.test(inner[inner.length - 1])) {
      inner.pop();
    }
    return { lang, body: inner.join("\n") };
  };

  const a = stripFence(oldBlock);
  const b = stripFence(newBlock);
  const lineDiffs = diffLines(a.body, b.body);
  const rows: string[] = [];

  for (const part of lineDiffs) {
    const rawLines = part.value.replace(/\n$/, "").split("\n");
    if (part.value === "") continue;
    for (const line of rawLines) {
      const escaped = escapeHtml(line);
      if (part.added) {
        rows.push(`<span class="loupe-diff-code-line loupe-diff-code-add">+ ${escaped}</span>`);
      } else if (part.removed) {
        rows.push(`<span class="loupe-diff-code-line loupe-diff-code-del">- ${escaped}</span>`);
      } else {
        rows.push(`<span class="loupe-diff-code-line">  ${escaped}</span>`);
      }
    }
  }

  const langBadge = b.lang || a.lang;
  return `<div class="loupe-md-diff-code">${
    langBadge ? `<div class="loupe-md-diff-code-lang">${escapeHtml(langBadge)}</div>` : ""
  }<pre><code>${rows.join("\n")}</code></pre></div>`;
}

function diffTableBlock(oldTable: string, newTable: string): string {
  const oldLines = oldTable.split("\n");
  const newLines = newTable.split("\n");
  if (oldLines.length < 2 || newLines.length < 2) {
    return `<div class="loupe-md-diff-removed">\n\n${oldTable}\n\n</div>\n\n<div class="loupe-md-diff-added">\n\n${newTable}\n\n</div>`;
  }

  const splitCells = (row: string) => {
    const trimmed = row.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((c) => c.trim());
  };

  const oldCols = splitCells(oldLines[0]).length;
  const newCols = splitCells(newLines[0]).length;
  if (oldCols !== newCols) {
    return `<div class="loupe-md-diff-removed">\n\n${oldTable}\n\n</div>\n\n<div class="loupe-md-diff-added">\n\n${newTable}\n\n</div>`;
  }

  const oldBody = oldLines.slice(2);
  const newBody = newLines.slice(2);
  const headerCellsOld = splitCells(oldLines[0]);
  const headerCellsNew = splitCells(newLines[0]);
  const mergedHeader =
    "| " +
    headerCellsNew.map((cell, i) => diffInlineText(headerCellsOld[i] ?? "", cell)).join(" | ") +
    " |";

  const outRows: string[] = [mergedHeader, newLines[1]];
  const rowDiffs = diffLines(oldBody.join("\n") + (oldBody.length ? "\n" : ""), newBody.join("\n") + (newBody.length ? "\n" : ""));

  for (let i = 0; i < rowDiffs.length; i++) {
    const cur = rowDiffs[i];
    const next = rowDiffs[i + 1];
    const curRows = cur.value.replace(/\n$/, "").split("\n").filter(Boolean);

    if (cur.removed && next && next.added) {
      const nextRows = next.value.replace(/\n$/, "").split("\n").filter(Boolean);
      const paired = Math.min(curRows.length, nextRows.length);
      for (let p = 0; p < paired; p++) {
        const aCells = splitCells(curRows[p]);
        const bCells = splitCells(nextRows[p]);
        const merged = bCells.map((bc, cIdx) => diffInlineText(aCells[cIdx] ?? "", bc));
        outRows.push("| " + merged.join(" | ") + " |");
      }
      for (let r = paired; r < curRows.length; r++) {
        const cells = splitCells(curRows[r]).map((c) => `<del class="loupe-diff-del">${c}</del>`);
        outRows.push("| " + cells.join(" | ") + " |");
      }
      for (let a = paired; a < nextRows.length; a++) {
        const cells = splitCells(nextRows[a]).map((c) => `<ins class="loupe-diff-ins">${c}</ins>`);
        outRows.push("| " + cells.join(" | ") + " |");
      }
      i++;
      continue;
    }

    if (cur.removed) {
      for (const r of curRows) {
        const cells = splitCells(r).map((c) => `<del class="loupe-diff-del">${c}</del>`);
        outRows.push("| " + cells.join(" | ") + " |");
      }
    } else if (cur.added) {
      for (const a of curRows) {
        const cells = splitCells(a).map((c) => `<ins class="loupe-diff-ins">${c}</ins>`);
        outRows.push("| " + cells.join(" | ") + " |");
      }
    } else {
      outRows.push(...curRows);
    }
  }

  return outRows.join("\n");
}

function diffListBlock(oldList: string, newList: string): string {
  const lineDiffs = diffLines(oldList + "\n", newList + "\n");
  const out: string[] = [];

  const splitMarker = (line: string): { prefix: string; body: string } => {
    const m = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)(.*)$/);
    if (m) return { prefix: m[1], body: m[2] };
    const indent = line.match(/^(\s*)(.*)$/);
    return { prefix: indent ? indent[1] : "", body: indent ? indent[2] : line };
  };

  for (let i = 0; i < lineDiffs.length; i++) {
    const cur = lineDiffs[i];
    const next = lineDiffs[i + 1];
    const curLines = cur.value.replace(/\n$/, "").split("\n");
    if (cur.value === "") continue;

    if (cur.removed && next && next.added) {
      const nextLines = next.value.replace(/\n$/, "").split("\n");
      const paired = Math.min(curLines.length, nextLines.length);
      for (let p = 0; p < paired; p++) {
        const a = splitMarker(curLines[p]);
        const b = splitMarker(nextLines[p]);
        out.push(`${b.prefix}${diffInlineText(a.body, b.body)}`);
      }
      for (let r = paired; r < curLines.length; r++) {
        const a = splitMarker(curLines[r]);
        out.push(`${a.prefix}<del class="loupe-diff-del">${a.body}</del>`);
      }
      for (let aIdx = paired; aIdx < nextLines.length; aIdx++) {
        const b = splitMarker(nextLines[aIdx]);
        out.push(`${b.prefix}<ins class="loupe-diff-ins">${b.body}</ins>`);
      }
      i++;
      continue;
    }

    if (cur.removed) {
      for (const line of curLines) {
        const a = splitMarker(line);
        out.push(`${a.prefix}<del class="loupe-diff-del">${a.body}</del>`);
      }
    } else if (cur.added) {
      for (const line of curLines) {
        const b = splitMarker(line);
        out.push(`${b.prefix}<ins class="loupe-diff-ins">${b.body}</ins>`);
      }
    } else {
      out.push(...curLines);
    }
  }

  return out.join("\n");
}

function diffHeading(oldH: string, newH: string): string {
  const mOld = oldH.match(/^(\s{0,3}#{1,6}\s+)(.*)$/);
  const mNew = newH.match(/^(\s{0,3}#{1,6}\s+)(.*)$/);
  if (!mOld || !mNew) return diffInlineText(oldH, newH);
  return `${mNew[1]}${diffInlineText(mOld[2], mNew[2])}`;
}

function diffBlockquote(oldQ: string, newQ: string): string {
  const stripQ = (s: string) =>
    s
      .split("\n")
      .map((l) => l.replace(/^\s{0,3}>\s?/, ""))
      .join("\n");
  const merged = diffInlineText(stripQ(oldQ), stripQ(newQ));
  return merged
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

function diffPairedBlocks(oldB: MarkdownBlock, newB: MarkdownBlock): string {
  if (oldB.kind === "fence" && newB.kind === "fence") {
    return diffCodeFence(oldB.raw, newB.raw);
  }
  if (oldB.kind === "table" && newB.kind === "table") {
    return diffTableBlock(oldB.raw, newB.raw);
  }
  if (oldB.kind === "list" && newB.kind === "list") {
    return diffListBlock(oldB.raw, newB.raw);
  }
  if (oldB.kind === "heading" && newB.kind === "heading") {
    return diffHeading(oldB.raw, newB.raw);
  }
  if (oldB.kind === "blockquote" && newB.kind === "blockquote") {
    return diffBlockquote(oldB.raw, newB.raw);
  }
  if (oldB.kind === "paragraph" && newB.kind === "paragraph") {
    return diffInlineText(oldB.raw, newB.raw);
  }
  return `<div class="loupe-md-diff-removed">\n\n${oldB.raw}\n\n</div>\n\n<div class="loupe-md-diff-added">\n\n${newB.raw}\n\n</div>`;
}

export interface RichMarkdownDiffResult {
  markdown: string;
  addedBlocks: number;
  removedBlocks: number;
  modifiedBlocks: number;
}

/**
 * Produces a rich Markdown string annotated with `<ins class="loupe-diff-ins">`,
 * `<del class="loupe-diff-del">`, and block wrappers so ReactMarkdown renders full
 * formatted headings, lists, tables, callouts, and links with inline red/green diffs.
 */
export function buildRichMarkdownDiff(original: string, modified: string): RichMarkdownDiffResult {
  if (original === modified) {
    return { markdown: modified, addedBlocks: 0, removedBlocks: 0, modifiedBlocks: 0 };
  }

  const oldBlocks = splitMarkdownBlocks(original);
  const newBlocks = splitMarkdownBlocks(modified);

  // Align blocks using a lightweight LCS / diffLines over serialized block tokens
  const SEP = "\n\x1e\n";
  const oldTokens = oldBlocks.map((b) => b.raw.replace(/\n/g, "\x1f"));
  const newTokens = newBlocks.map((b) => b.raw.replace(/\n/g, "\x1f"));
  const blockDiffs = diffLines(
    oldTokens.length ? oldTokens.join("\n") + "\n" : "",
    newTokens.length ? newTokens.join("\n") + "\n" : ""
  );

  const out: string[] = [];
  let addedBlocks = 0;
  let removedBlocks = 0;
  let modifiedBlocks = 0;

  let oldIdx = 0;
  let newIdx = 0;

  for (let i = 0; i < blockDiffs.length; i++) {
    const cur = blockDiffs[i];
    const next = blockDiffs[i + 1];
    const curCount = cur.count ?? 0;

    if (cur.removed && next && next.added) {
      const nextCount = next.count ?? 0;
      const paired = Math.min(curCount, nextCount);
      for (let p = 0; p < paired; p++) {
        out.push(diffPairedBlocks(oldBlocks[oldIdx + p], newBlocks[newIdx + p]));
        modifiedBlocks++;
      }
      for (let r = paired; r < curCount; r++) {
        out.push(`<div class="loupe-md-diff-removed">\n\n${oldBlocks[oldIdx + r].raw}\n\n</div>`);
        removedBlocks++;
      }
      for (let a = paired; a < nextCount; a++) {
        out.push(`<div class="loupe-md-diff-added">\n\n${newBlocks[newIdx + a].raw}\n\n</div>`);
        addedBlocks++;
      }
      oldIdx += curCount;
      newIdx += nextCount;
      i++;
      continue;
    }

    if (cur.removed) {
      for (let r = 0; r < curCount; r++) {
        out.push(`<div class="loupe-md-diff-removed">\n\n${oldBlocks[oldIdx + r].raw}\n\n</div>`);
        removedBlocks++;
      }
      oldIdx += curCount;
    } else if (cur.added) {
      for (let a = 0; a < curCount; a++) {
        out.push(`<div class="loupe-md-diff-added">\n\n${newBlocks[newIdx + a].raw}\n\n</div>`);
        addedBlocks++;
      }
      newIdx += curCount;
    } else {
      for (let u = 0; u < curCount; u++) {
        out.push(newBlocks[newIdx + u].raw);
      }
      oldIdx += curCount;
      newIdx += curCount;
    }
  }

  void SEP;
  return {
    markdown: out.join("\n\n"),
    addedBlocks,
    removedBlocks,
    modifiedBlocks,
  };
}
