import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  GutterMarker,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { oneDark } from "@codemirror/theme-one-dark";
import { MergeView, getChunks, unifiedMergeView } from "@codemirror/merge";
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  FileCode2,
  FoldVertical,
  MessageSquarePlus,
  Rows3,
  UnfoldVertical,
} from "lucide-react";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import type { GitDiffMode, ReviewComment, SelectionAnchor, TargetRexBlock } from "../../types";
import { loadLanguageForFile } from "../../lib/editorLanguages";
import { isMacOS } from "../../lib/platform";
import { markEditorViewActive, runEditorEditAction } from "../../lib/editActions";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";
import { DiffBaseBar } from "./DiffBaseBar";

interface CodeDiffViewerProps {
  host: string;
  filePath: string;
  rootPath: string;
  fileName: string;
  original: string;
  modified: string;
  mode: GitDiffMode;
  baseLabel: string;
  modifiedLabel?: string;
  activeBaseRef: string;
  availableRefs?: string[];
  compareName?: string;
  oldRelPath?: string;
  readOnly?: boolean;
  loading?: boolean;
  settings: AppSettings;
  isLightTheme: boolean;
  osName: string;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  hasTargetRexBlock: boolean;
  targetRexBlock: TargetRexBlock | null;
  availableBlocks: TargetRexBlock[];
  reviewComments?: ReviewComment[];
  onChange?: (nextValue: string) => void;
  onSave?: () => void;
  onChangeMode?: (mode: "working" | "staged" | "branch") => void;
  onChangeBaseRef?: (baseRef: string) => void;
  onRefresh?: () => void;
  onCopyRelativePath?: () => void;
  onCopyAbsolutePath?: () => void;
  onSendToRex?: (targetBlock: TargetRexBlock) => void;
  onSendSelectionToRex?: (anchor: SelectionAnchor, targetBlock: TargetRexBlock) => void;
  onAddReviewComment?: (anchor: SelectionAnchor) => void;
}

class DiffCommentGutterMarker extends GutterMarker {
  constructor(
    private readonly lineNo: number,
    private readonly hasComment: boolean,
    private readonly onClickLine: (lineNo: number) => void
  ) {
    super();
  }

  toDOM() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `loupe-gutter-plus${this.hasComment ? " has-comment" : ""}`;
    btn.title = `Add review comment on line ${this.lineNo}`;
    btn.textContent = this.hasComment ? "•" : "+";
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onClickLine(this.lineNo);
    });
    return btn;
  }

  eq(other: GutterMarker): boolean {
    return (
      other instanceof DiffCommentGutterMarker &&
      other.lineNo === this.lineNo &&
      other.hasComment === this.hasComment
    );
  }
}

function buildDiffChromeTheme(settings: AppSettings, isLight: boolean): Extension {
  return [
    isLight ? syntaxHighlighting(defaultHighlightStyle, { fallback: true }) : oneDark,
    EditorView.theme(
      {
        "&": {
          backgroundColor: "var(--bg-base)",
          color: "var(--text-primary)",
          fontSize: `${settings.editorFontSize}px !important`,
          fontFamily: `${settings.editorFontFamily} !important`,
        },
        ".cm-scroller": {
          fontFamily: `${settings.editorFontFamily} !important`,
        },
        ".cm-content": {
          caretColor: "var(--accent)",
          padding: "8px 0",
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "var(--accent)",
        },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
          backgroundColor: "var(--cm-selection)",
        },
      },
      { dark: !isLight }
    ),
  ];
}

interface DiffCtxMenuState {
  x: number;
  y: number;
  view: EditorView;
  side: "original" | "modified";
  anchor: SelectionAnchor;
  hasSelection: boolean;
}

interface PillState {
  x: number;
  y: number;
  anchor: SelectionAnchor;
}

export function CodeDiffViewer({
  host,
  filePath,
  rootPath,
  fileName,
  original,
  modified,
  mode,
  baseLabel,
  modifiedLabel,
  activeBaseRef,
  availableRefs = [],
  compareName,
  oldRelPath,
  readOnly = false,
  loading = false,
  settings,
  isLightTheme,
  osName,
  jumpToLine,
  jumpToLineNonce,
  hasTargetRexBlock,
  targetRexBlock,
  availableBlocks,
  reviewComments = [],
  onChange,
  onSave,
  onChangeMode,
  onChangeBaseRef,
  onRefresh,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onSendSelectionToRex,
  onAddReviewComment,
}: CodeDiffViewerProps) {
  const [layout, setLayout] = useState<"split" | "unified">("split");
  const [collapseUnchanged, setCollapseUnchanged] = useState(true);
  const [hunkCount, setHunkCount] = useState(0);
  const [currentHunkIdx, setCurrentHunkIdx] = useState(0);
  const [ctxMenu, setCtxMenu] = useState<DiffCtxMenuState | null>(null);
  const [pill, setPill] = useState<PillState | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mergeViewRef = useRef<MergeView | null>(null);
  const unifiedViewRef = useRef<EditorView | null>(null);
  const langCompartmentA = useRef(new Compartment());
  const langCompartmentB = useRef(new Compartment());
  const suppressChangeRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onAddReviewCommentRef = useRef(onAddReviewComment);
  const lastJumpNonceRef = useRef(0);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onAddReviewCommentRef.current = onAddReviewComment;

  const commentedLinesSet = useMemo(() => {
    const s = new Set<number>();
    for (const c of reviewComments) {
      if (c.startLine && c.startLine > 0) s.add(c.startLine);
    }
    return s;
  }, [reviewComments]);
  const commentedLinesRef = useRef(commentedLinesSet);
  commentedLinesRef.current = commentedLinesSet;

  const buildSelectionAnchor = useCallback(
    (view: EditorView, side: "original" | "modified", explicitLine?: number): SelectionAnchor => {
      const sel = view.state.selection.main;
      if (!explicitLine && sel.from !== sel.to) {
        const startLine = view.state.doc.lineAt(sel.from).number;
        const endPos = sel.to > sel.from ? sel.to - 1 : sel.to;
        const endLine = view.state.doc.lineAt(endPos).number;
        const selectedText = view.state.sliceDoc(sel.from, sel.to);
        return {
          host,
          path: filePath,
          rootPath,
          fileName,
          selectedText,
          startLine,
          endLine,
          diffSide: side,
          diffBaseLabel: side === "original" ? baseLabel : undefined,
        };
      }
      const lineNum = explicitLine ?? view.state.doc.lineAt(sel.head).number;
      const clampedLine = Math.max(1, Math.min(lineNum, view.state.doc.lines));
      const lineObj = view.state.doc.line(clampedLine);
      return {
        host,
        path: filePath,
        rootPath,
        fileName,
        selectedText: lineObj.text,
        startLine: clampedLine,
        endLine: clampedLine,
        diffSide: side,
        diffBaseLabel: side === "original" ? baseLabel : undefined,
      };
    },
    [host, filePath, rootPath, fileName, baseLabel]
  );

  const buildSelectionAnchorRef = useRef(buildSelectionAnchor);
  buildSelectionAnchorRef.current = buildSelectionAnchor;

  const refreshHunkCount = useCallback(() => {
    if (mergeViewRef.current) {
      const count = mergeViewRef.current.chunks.length;
      setHunkCount(count);
      setCurrentHunkIdx((prev) => (count === 0 ? 0 : Math.min(prev, count - 1)));
      return;
    }
    if (unifiedViewRef.current) {
      const chunks = getChunks(unifiedViewRef.current.state)?.chunks ?? [];
      setHunkCount(chunks.length);
      setCurrentHunkIdx((prev) => (chunks.length === 0 ? 0 : Math.min(prev, chunks.length - 1)));
      return;
    }
    setHunkCount(0);
    setCurrentHunkIdx(0);
  }, []);

  const jumpToHunk = useCallback((delta: -1 | 1) => {
    if (mergeViewRef.current) {
      const chunks = mergeViewRef.current.chunks;
      if (chunks.length === 0) return;
      setCurrentHunkIdx((prev) => {
        const nextIdx = (prev + delta + chunks.length) % chunks.length;
        const chunk = chunks[nextIdx];
        const targetView = mergeViewRef.current?.b;
        if (targetView && chunk) {
          const pos = Math.min(chunk.fromB, targetView.state.doc.length);
          targetView.dispatch({
            selection: { anchor: pos },
            effects: EditorView.scrollIntoView(pos, { y: "center" }),
          });
        }
        return nextIdx;
      });
      return;
    }

    if (unifiedViewRef.current) {
      const chunks = getChunks(unifiedViewRef.current.state)?.chunks ?? [];
      if (chunks.length === 0) return;
      setCurrentHunkIdx((prev) => {
        const nextIdx = (prev + delta + chunks.length) % chunks.length;
        const chunk = chunks[nextIdx];
        const targetView = unifiedViewRef.current;
        if (targetView && chunk) {
          const pos = Math.min(chunk.fromB, targetView.state.doc.length);
          targetView.dispatch({
            selection: { anchor: pos },
            effects: EditorView.scrollIntoView(pos, { y: "center" }),
          });
        }
        return nextIdx;
      });
    }
  }, []);

  // Build / rebuild the CodeMirror MergeView or Unified MergeView when layout/collapse/original/theme changes.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = "";
    setPill(null);
    setCtxMenu(null);

    const makeCommentGutter = (side: "original" | "modified") =>
      gutter({
        class: "cm-loupe-comment-gutter",
        lineMarker(view, line) {
          const lineNo = view.state.doc.lineAt(line.from).number;
          const hasComment = side === "modified" && commentedLinesRef.current.has(lineNo);
          return new DiffCommentGutterMarker(lineNo, hasComment, (ln) => {
            if (!onAddReviewCommentRef.current) return;
            const anchor = buildSelectionAnchorRef.current(view, side, ln);
            onAddReviewCommentRef.current(anchor);
          });
        },
        initialSpacer() {
          return new DiffCommentGutterMarker(0, false, () => {});
        },
      });

    const makeInteractiveHandlers = (side: "original" | "modified") =>
      EditorView.domEventHandlers({
        focus: (_ev, view) => {
          markEditorViewActive(view);
        },
        mousedown: (_ev, view) => {
          markEditorViewActive(view);
          setPill(null);
        },
        mouseup: (ev, view) => {
          window.requestAnimationFrame(() => {
            const sel = view.state.selection.main;
            if (sel.from === sel.to) {
              setPill(null);
              return;
            }
            const text = view.state.sliceDoc(sel.from, sel.to);
            if (!text.trim()) {
              setPill(null);
              return;
            }
            const coords = view.coordsAtPos(sel.to);
            setPill({
              x: coords ? (coords.left + coords.right) / 2 : ev.clientX,
              y: coords ? coords.top : ev.clientY,
              anchor: buildSelectionAnchorRef.current(view, side),
            });
          });
        },
        contextmenu: (ev, view) => {
          ev.preventDefault();
          ev.stopPropagation();
          markEditorViewActive(view);
          setPill(null);
          const sel = view.state.selection.main;
          const hasSelection = sel.from !== sel.to && view.state.sliceDoc(sel.from, sel.to).trim().length > 0;
          let explicitLine: number | undefined;
          if (!hasSelection) {
            const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
            if (pos !== null) {
              explicitLine = view.state.doc.lineAt(pos).number;
            }
          }
          setCtxMenu({
            x: ev.clientX,
            y: ev.clientY,
            view,
            side,
            anchor: buildSelectionAnchorRef.current(view, side, explicitLine),
            hasSelection,
          });
        },
      });

    const sharedBaseExts: Extension[] = [
      EditorState.tabSize.of(settings.tabSize),
      indentUnit.of(settings.insertSpaces ? " ".repeat(settings.tabSize) : "\t"),
      drawSelection(),
      bracketMatching(),
      highlightSelectionMatches(),
      search({ top: true }),
      buildDiffChromeTheme(settings, isLightTheme),
      ...(settings.wordWrap ? [EditorView.lineWrapping] : []),
      ...(settings.showLineNumbers ? [lineNumbers()] : []),
      ...(settings.highlightActiveLine
        ? [highlightActiveLine(), ...(settings.showLineNumbers ? [highlightActiveLineGutter()] : [])]
        : []),
    ];

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
    ]);

    const collapseCfg = collapseUnchanged ? { margin: 3, minSize: 4 } : undefined;

    if (layout === "split") {
      const mv = new MergeView({
        parent: el,
        collapseUnchanged: collapseCfg,
        highlightChanges: true,
        gutter: true,
        a: {
          doc: original,
          extensions: [
            ...sharedBaseExts,
            EditorState.readOnly.of(true),
            EditorView.editable.of(false),
            langCompartmentA.current.of([]),
            makeCommentGutter("original"),
            makeInteractiveHandlers("original"),
            keymap.of([...defaultKeymap, ...searchKeymap]),
          ],
        },
        b: {
          doc: modified,
          extensions: [
            ...sharedBaseExts,
            history(),
            indentOnInput(),
            EditorState.readOnly.of(readOnly),
            langCompartmentB.current.of([]),
            makeCommentGutter("modified"),
            makeInteractiveHandlers("modified"),
            saveKeymap,
            keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !suppressChangeRef.current && !readOnly) {
                onChangeRef.current?.(update.state.doc.toString());
              }
              if (update.docChanged) {
                window.requestAnimationFrame(refreshHunkCount);
              }
            }),
          ],
        },
      });
      mergeViewRef.current = mv;
      unifiedViewRef.current = null;
      refreshHunkCount();

      let cancelled = false;
      void loadLanguageForFile(fileName)
        .then((resolved) => {
          if (cancelled || mergeViewRef.current !== mv) return;
          mv.a.dispatch({ effects: langCompartmentA.current.reconfigure(resolved.extension) });
          mv.b.dispatch({ effects: langCompartmentB.current.reconfigure(resolved.extension) });
        })
        .catch(() => {});

      return () => {
        cancelled = true;
        mv.destroy();
        if (mergeViewRef.current === mv) mergeViewRef.current = null;
      };
    }

    // Unified inline merge view
    const uv = new EditorView({
      parent: el,
      state: EditorState.create({
        doc: modified,
        extensions: [
          ...sharedBaseExts,
          history(),
          indentOnInput(),
          EditorState.readOnly.of(readOnly),
          langCompartmentB.current.of([]),
          unifiedMergeView({
            original,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
            collapseUnchanged: collapseCfg,
          }),
          makeCommentGutter("modified"),
          makeInteractiveHandlers("modified"),
          saveKeymap,
          keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !suppressChangeRef.current && !readOnly) {
              onChangeRef.current?.(update.state.doc.toString());
            }
            if (update.docChanged) {
              window.requestAnimationFrame(refreshHunkCount);
            }
          }),
        ],
      }),
    });
    unifiedViewRef.current = uv;
    mergeViewRef.current = null;
    refreshHunkCount();

    let cancelled = false;
    void loadLanguageForFile(fileName)
      .then((resolved) => {
        if (cancelled || unifiedViewRef.current !== uv) return;
        uv.dispatch({ effects: langCompartmentB.current.reconfigure(resolved.extension) });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      uv.destroy();
      if (unifiedViewRef.current === uv) unifiedViewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    layout,
    collapseUnchanged,
    original,
    readOnly,
    isLightTheme,
    fileName,
    settings.wordWrap,
    settings.editorFontSize,
    settings.tabSize,
    settings.insertSpaces,
    settings.showLineNumbers,
    settings.highlightActiveLine,
    settings.editorFontFamily,
    refreshHunkCount,
  ]);

  // Sync external modified text updates without rebuilding the whole MergeView.
  useEffect(() => {
    const view = mergeViewRef.current?.b ?? unifiedViewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === modified) return;
    suppressChangeRef.current = true;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: modified },
    });
    suppressChangeRef.current = false;
    refreshHunkCount();
  }, [modified, refreshHunkCount]);

  // Jump to requested line on the modified side.
  useEffect(() => {
    if (!jumpToLine || jumpToLine < 1 || !jumpToLineNonce) return;
    if (lastJumpNonceRef.current === jumpToLineNonce) return;
    const view = mergeViewRef.current?.b ?? unifiedViewRef.current;
    if (!view || view.state.doc.lines < 1) return;
    const clamped = Math.max(1, Math.min(jumpToLine, view.state.doc.lines));
    const lineInfo = view.state.doc.line(clamped);
    lastJumpNonceRef.current = jumpToLineNonce;
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    view.focus();
  }, [jumpToLine, jumpToLineNonce, layout]);

  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];
    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.hasSelection,
        onSelect: () => {
          void runEditorEditAction(ctxMenu.view, "edit.copy");
        },
      },
    ];

    if (onAddReviewComment) {
      items.push({
        type: "item",
        label: ctxMenu.hasSelection
          ? "Add Review Comment on Selection"
          : `Add Review Comment on Line ${ctxMenu.anchor.startLine ?? 1}`,
        icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
        onSelect: () => onAddReviewComment(ctxMenu.anchor),
      });
    }

    if (onSendSelectionToRex || onSendToRex) {
      items.push({ type: "separator" });
      if (onSendSelectionToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: ctxMenu.hasSelection
              ? "Send Selection to Rex"
              : `Send Line :L${ctxMenu.anchor.startLine ?? 1} to Rex`,
            onSelectBlock: (block) => onSendSelectionToRex(ctxMenu.anchor, block),
          })
        );
      } else if (onSendToRex) {
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            onSelectBlock: onSendToRex,
          })
        );
      }
    }

    if (onCopyRelativePath || onCopyAbsolutePath) {
      items.push({ type: "separator" });
      if (onCopyRelativePath) {
        items.push({
          type: "item",
          label: "Copy Relative Path",
          icon: <FileCode2 className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onCopyRelativePath,
        });
      }
      if (onCopyAbsolutePath) {
        items.push({
          type: "item",
          label: "Copy Absolute Path",
          icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: onCopyAbsolutePath,
        });
      }
    }

    return items;
  }, [
    ctxMenu,
    mac,
    availableBlocks,
    targetRexBlock,
    hasTargetRexBlock,
    onAddReviewComment,
    onSendSelectionToRex,
    onSendToRex,
    onCopyRelativePath,
    onCopyAbsolutePath,
  ]);

  const rightLabel =
    modifiedLabel || (mode === "staged" ? "Staged Index (Read-Only)" : readOnly ? "Read-Only" : "Working Tree");

  return (
    <div className="flex flex-col h-full w-full bg-[var(--bg-base)] overflow-hidden">
      <DiffBaseBar
        mode={mode}
        baseLabel={baseLabel}
        activeBaseRef={activeBaseRef}
        availableRefs={availableRefs}
        compareName={compareName}
        oldRelPath={oldRelPath}
        loading={loading}
        onChangeMode={onChangeMode}
        onChangeBaseRef={onChangeBaseRef}
        onRefresh={onRefresh}
        rightSlot={
          <>
            {/* Hunk navigation */}
            <div className="flex items-center gap-0.5 text-xs">
              <button
                type="button"
                disabled={hunkCount === 0}
                onClick={() => jumpToHunk(-1)}
                title="Previous change hunk"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <span className="px-1 font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
                {hunkCount === 0 ? "No diffs" : `${currentHunkIdx + 1} / ${hunkCount}`}
              </span>
              <button
                type="button"
                disabled={hunkCount === 0}
                onClick={() => jumpToHunk(1)}
                title="Next change hunk"
                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="h-4 w-px bg-[var(--border-subtle)]" />

            {/* Collapse unchanged toggle */}
            <button
              type="button"
              onClick={() => setCollapseUnchanged((v) => !v)}
              title={collapseUnchanged ? "Expand all unchanged lines" : "Collapse unchanged context"}
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors cursor-pointer ${
                collapseUnchanged
                  ? "bg-[var(--bg-active)] text-[var(--text-heading)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {collapseUnchanged ? (
                <FoldVertical className="w-3.5 h-3.5" />
              ) : (
                <UnfoldVertical className="w-3.5 h-3.5" />
              )}
              <span className="hidden md:inline">Collapse</span>
            </button>

            {/* Split vs Unified toggle */}
            <div className="flex items-center rounded bg-[var(--bg-base)] border border-[var(--border-subtle)] p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setLayout("split")}
                className={`flex items-center gap-1 px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  layout === "split"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Columns2 className="w-3 h-3" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={() => setLayout("unified")}
                className={`flex items-center gap-1 px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  layout === "unified"
                    ? "bg-[var(--bg-active)] text-[var(--text-heading)] font-medium"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Rows3 className="w-3 h-3" />
                <span>Unified</span>
              </button>
            </div>
          </>
        }
      />

      {/* Side headers in split mode */}
      {layout === "split" && (
        <div className="grid grid-cols-2 h-7 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11.5px] font-mono text-[var(--text-secondary)] shrink-0 select-none">
          <div className="px-3 flex items-center gap-2 border-r border-[var(--border-subtle)] truncate">
            <span className="w-2 h-2 rounded-full bg-[#f87171] shrink-0" />
            <span className="truncate">Before · {compareName || baseLabel}</span>
          </div>
          <div className="px-3 flex items-center gap-2 truncate">
            <span className="w-2 h-2 rounded-full bg-[#4ade80] shrink-0" />
            <span className="truncate">After · {rightLabel}</span>
          </div>
        </div>
      )}

      <div ref={containerRef} className="flex-1 min-h-0 overflow-hidden relative" />

      {pill && onSendSelectionToRex && onAddReviewComment && (
        <SelectionPill
          x={pill.x}
          y={pill.y}
          anchor={pill.anchor}
          availableBlocks={availableBlocks}
          targetRexBlock={targetRexBlock}
          hasTargetRexBlock={hasTargetRexBlock}
          onSendSelection={onSendSelectionToRex}
          onAddComment={onAddReviewComment}
          onDismiss={() => setPill(null)}
        />
      )}

      {ctxMenu && (
        <MenuPopup
          x={ctxMenu.x}
          y={ctxMenu.y}
          width={268}
          entries={menuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
