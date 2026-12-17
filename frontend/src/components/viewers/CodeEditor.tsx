import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorState, Compartment, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  ViewPlugin,
  type ViewUpdate,
  gutter,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
} from "@codemirror/language";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  ClipboardPaste,
  Copy,
  FileCode2,
  MessageSquareCode,
  MessageSquarePlus,
  Replace,
  Scissors,
  Search,
  TextSelect,
  WrapText,
} from "lucide-react";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import { loadLanguageForFile } from "../../lib/editorLanguages";
import { isMacOS } from "../../lib/platform";
import {
  hasEditorSelection,
  hasInputSelection,
  isTextInputElement,
  markEditorViewActive,
  openReplaceInView,
  registerEditorView,
  runEditorEditAction,
  runInputEditAction,
  unregisterEditorView,
} from "../../lib/editActions";
import type { ReviewComment, SelectionAnchor, TargetRexBlock } from "../../types";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";
import { buildSendToRexPopupEntry } from "../SendToRexMenu";
import { SelectionPill } from "../SelectionPill";

export interface EditorFileContextProps {
  host?: string;
  filePath?: string;
  rootPath?: string;
  osName?: string;
  hasTargetRexBlock?: boolean;
  targetRexBlock?: TargetRexBlock | null;
  availableBlocks?: TargetRexBlock[];
  reviewComments?: ReviewComment[];
  onToggleWordWrap?: () => void;
  onCopyRelativePath?: () => void;
  onCopyAbsolutePath?: () => void;
  onSendToRex?: (targetBlock: TargetRexBlock) => void;
  onSendSelectionToRex?: (anchor: SelectionAnchor, targetBlock: TargetRexBlock) => void;
  onAddReviewComment?: (anchor: SelectionAnchor) => void;
}

interface CodeEditorProps extends EditorFileContextProps {
  value: string;
  fileName: string;
  settings: AppSettings;
  isLightTheme: boolean;
  readOnly?: boolean;
  jumpToLine?: number;
  jumpToLineNonce?: number;
  onChange: (nextValue: string) => void;
  onSave: () => void;
}

type EditorContextMenuState =
  | {
      kind: "editor";
      x: number;
      y: number;
      hasSelection: boolean;
      anchor?: SelectionAnchor;
    }
  | {
      kind: "input";
      x: number;
      y: number;
      input: HTMLInputElement | HTMLTextAreaElement;
      hasSelection: boolean;
    };

class EditorCommentGutterMarker extends GutterMarker {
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
      other instanceof EditorCommentGutterMarker &&
      other.lineNo === this.lineNo &&
      other.hasComment === this.hasComment
    );
  }
}

const patchAddLineDeco = Decoration.line({ class: "loupe-patch-add" });
const patchDelLineDeco = Decoration.line({ class: "loupe-patch-del" });
const patchHunkLineDeco = Decoration.line({ class: "loupe-patch-hunk" });

function buildPatchLineDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      const text = line.text;
      if (text.startsWith("@@")) {
        builder.add(line.from, line.from, patchHunkLineDeco);
      } else if (text.startsWith("+") && !text.startsWith("+++")) {
        builder.add(line.from, line.from, patchAddLineDeco);
      } else if (text.startsWith("-") && !text.startsWith("---")) {
        builder.add(line.from, line.from, patchDelLineDeco);
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const patchDiffLinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildPatchLineDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildPatchLineDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

function buildLoupeChromeTheme(isLight: boolean) {
  return EditorView.theme(
    {
      "&": {
        backgroundColor: "var(--bg-base)",
        color: "var(--text-primary)",
        height: "100%",
      },
      ".cm-content": {
        caretColor: "var(--accent)",
        padding: "12px 0",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--accent)",
      },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: "var(--cm-selection)",
      },
      ".cm-foldPlaceholder": {
        backgroundColor: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-secondary)",
      },
    },
    { dark: !isLight }
  );
}

function buildDynamicEditorExtensions(settings: AppSettings, isLight: boolean) {
  const exts = [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(settings.insertSpaces ? " ".repeat(settings.tabSize) : "\t"),
    isLight ? syntaxHighlighting(defaultHighlightStyle, { fallback: true }) : oneDark,
    buildLoupeChromeTheme(isLight),
    EditorView.theme({
      "&": {
        fontSize: `${settings.editorFontSize}px !important`,
        fontFamily: `${settings.editorFontFamily} !important`,
      },
      ".cm-scroller": {
        fontFamily: `${settings.editorFontFamily} !important`,
      },
    }),
  ];

  if (settings.wordWrap) {
    exts.push(EditorView.lineWrapping);
  }
  if (settings.showLineNumbers) {
    exts.push(lineNumbers());
    if (settings.highlightActiveLine) {
      exts.push(highlightActiveLineGutter());
    }
  }
  if (settings.highlightActiveLine) {
    exts.push(highlightActiveLine());
  }
  if (settings.showFoldGutter) {
    exts.push(foldGutter());
  }
  if (settings.autoCloseBrackets) {
    exts.push(closeBrackets());
  }

  return exts;
}

export function CodeEditor({
  value,
  fileName,
  host = "",
  filePath = "",
  rootPath = "",
  settings,
  isLightTheme,
  readOnly = false,
  jumpToLine,
  jumpToLineNonce,
  osName = "",
  hasTargetRexBlock = false,
  targetRexBlock = null,
  availableBlocks = [],
  reviewComments = [],
  onToggleWordWrap,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onSendSelectionToRex,
  onAddReviewComment,
  onChange,
  onSave,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const settingsCompartmentRef = useRef(new Compartment());
  const patchCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSendSelectionRef = useRef(onSendSelectionToRex);
  const onAddReviewCommentRef = useRef(onAddReviewComment);
  const targetBlockRef = useRef(targetRexBlock);
  const suppressChangeRef = useRef(false);
  const lastAppliedJumpNonceRef = useRef<number>(0);

  const [ctxMenu, setCtxMenu] = useState<EditorContextMenuState | null>(null);
  const [pill, setPill] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSendSelectionRef.current = onSendSelectionToRex;
  onAddReviewCommentRef.current = onAddReviewComment;
  targetBlockRef.current = targetRexBlock;

  const commentedLinesSet = useMemo(() => {
    const s = new Set<number>();
    for (const c of reviewComments) {
      if (c.startLine && c.startLine > 0) s.add(c.startLine);
    }
    return s;
  }, [reviewComments]);
  const commentedLinesRef = useRef(commentedLinesSet);
  commentedLinesRef.current = commentedLinesSet;

  const buildAnchor = useCallback(
    (view: EditorView, explicitLine?: number): SelectionAnchor | undefined => {
      if (!filePath) return undefined;
      const sel = view.state.selection.main;
      if (!explicitLine && sel.from !== sel.to) {
        const startLine = view.state.doc.lineAt(sel.from).number;
        const endPos = sel.to > sel.from ? sel.to - 1 : sel.to;
        const endLine = view.state.doc.lineAt(endPos).number;
        return {
          host,
          path: filePath,
          rootPath,
          fileName,
          selectedText: view.state.sliceDoc(sel.from, sel.to),
          startLine,
          endLine,
        };
      }
      const lineNum = explicitLine ?? view.state.doc.lineAt(sel.head).number;
      const clamped = Math.max(1, Math.min(lineNum, view.state.doc.lines));
      const lineObj = view.state.doc.line(clamped);
      return {
        host,
        path: filePath,
        rootPath,
        fileName,
        selectedText: lineObj.text,
        startLine: clamped,
        endLine: clamped,
      };
    },
    [host, filePath, rootPath, fileName]
  );
  const buildAnchorRef = useRef(buildAnchor);
  buildAnchorRef.current = buildAnchor;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const customKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
      {
        key: "Ctrl-h",
        mac: "Alt-Mod-f",
        scope: "editor search-panel",
        preventDefault: true,
        run: (view) => openReplaceInView(view),
      },
      {
        key: "Mod-Shift-l",
        preventDefault: true,
        run: (view) => {
          const block = targetBlockRef.current;
          const sendSel = onSendSelectionRef.current;
          if (!block || !sendSel) return false;
          const anchor = buildAnchorRef.current(view);
          if (!anchor) return false;
          sendSel(anchor, block);
          return true;
        },
      },
    ]);

    const commentGutterExt = gutter({
      class: "cm-loupe-comment-gutter",
      lineMarker(view, line) {
        if (!onAddReviewCommentRef.current) return null;
        const lineNo = view.state.doc.lineAt(line.from).number;
        return new EditorCommentGutterMarker(
          lineNo,
          commentedLinesRef.current.has(lineNo),
          (ln) => {
            const anchor = buildAnchorRef.current(view, ln);
            if (anchor) onAddReviewCommentRef.current?.(anchor);
          }
        );
      },
      initialSpacer() {
        return new EditorCommentGutterMarker(0, false, () => {});
      },
    });

    const isPatchFile = /\.(diff|patch)$/i.test(fileName);

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        search({ top: true }),
        drawSelection(),
        rectangularSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        commentGutterExt,
        langCompartmentRef.current.of([]),
        patchCompartmentRef.current.of(isPatchFile ? patchDiffLinePlugin : []),
        readOnlyCompartmentRef.current.of(EditorState.readOnly.of(readOnly)),
        settingsCompartmentRef.current.of(buildDynamicEditorExtensions(settings, isLightTheme)),
        customKeymap,
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.domEventHandlers({
          focus: (_event, view) => {
            markEditorViewActive(view);
          },
          mousedown: (_event, view) => {
            markEditorViewActive(view);
            setPill(null);
          },
          mouseup: (event, view) => {
            window.requestAnimationFrame(() => {
              const sel = view.state.selection.main;
              if (sel.from === sel.to || !onSendSelectionRef.current) {
                setPill(null);
                return;
              }
              const text = view.state.sliceDoc(sel.from, sel.to);
              if (!text.trim()) {
                setPill(null);
                return;
              }
              const anchor = buildAnchorRef.current(view);
              if (!anchor) {
                setPill(null);
                return;
              }
              const coords = view.coordsAtPos(sel.to);
              setPill({
                x: coords ? (coords.left + coords.right) / 2 : event.clientX,
                y: coords ? coords.top : event.clientY,
                anchor,
              });
            });
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.focusChanged && update.view.hasFocus) {
            markEditorViewActive(update.view);
          }
          if (update.docChanged && !suppressChangeRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: el,
    });
    viewRef.current = view;
    registerEditorView(view);

    return () => {
      unregisterEditorView(view);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dynamically load & apply grammar from @codemirror/language-data (100+ languages).
  useEffect(() => {
    const view = viewRef.current;
    if (view) {
      const isPatchFile = /\.(diff|patch)$/i.test(fileName);
      view.dispatch({
        effects: patchCompartmentRef.current.reconfigure(isPatchFile ? patchDiffLinePlugin : []),
      });
    }
    let cancelled = false;
    loadLanguageForFile(fileName)
      .then((resolved) => {
        if (cancelled) return;
        const curView = viewRef.current;
        if (!curView) return;
        curView.dispatch({
          effects: langCompartmentRef.current.reconfigure(resolved.extension),
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [fileName]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  // Live reconfigure editor when any setting or light/dark theme changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: settingsCompartmentRef.current.reconfigure(
        buildDynamicEditorExtensions(settings, isLightTheme)
      ),
    });
  }, [
    isLightTheme,
    settings.wordWrap,
    settings.editorFontSize,
    settings.tabSize,
    settings.insertSpaces,
    settings.showLineNumbers,
    settings.highlightActiveLine,
    settings.autoCloseBrackets,
    settings.showFoldGutter,
    settings.editorFontFamily,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    suppressChangeRef.current = true;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
    suppressChangeRef.current = false;
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpToLine || jumpToLine < 1 || !jumpToLineNonce) return;
    if (lastAppliedJumpNonceRef.current === jumpToLineNonce) return;
    const totalLines = view.state.doc.lines;
    if (totalLines < 1) return;
    const clampedLine = Math.max(1, Math.min(jumpToLine, totalLines));
    const lineInfo = view.state.doc.line(clampedLine);
    lastAppliedJumpNonceRef.current = jumpToLineNonce;
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    markEditorViewActive(view);
    view.focus();
  }, [jumpToLine, jumpToLineNonce, value]);

  const mac = isMacOS(osName);

  const menuEntries = useMemo<PopupMenuEntry[]>(() => {
    if (!ctxMenu) return [];

    if (ctxMenu.kind === "input") {
      const targetInput = ctxMenu.input;
      const inputReadOnly = targetInput.readOnly || targetInput.disabled;
      return [
        {
          type: "item",
          label: "Cut",
          shortcut: mac ? "⌘X" : "Ctrl+X",
          icon: <Scissors className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: !ctxMenu.hasSelection || inputReadOnly,
          onSelect: () => void runInputEditAction(targetInput, "edit.cut"),
        },
        {
          type: "item",
          label: "Copy",
          shortcut: mac ? "⌘C" : "Ctrl+C",
          icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: !ctxMenu.hasSelection,
          onSelect: () => void runInputEditAction(targetInput, "edit.copy"),
        },
        {
          type: "item",
          label: "Paste",
          shortcut: mac ? "⌘V" : "Ctrl+V",
          icon: <ClipboardPaste className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          disabled: inputReadOnly,
          onSelect: () => void runInputEditAction(targetInput, "edit.paste"),
        },
        { type: "separator" },
        {
          type: "item",
          label: "Select All",
          shortcut: mac ? "⌘A" : "Ctrl+A",
          icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
          onSelect: () => void runInputEditAction(targetInput, "edit.select-all"),
        },
      ];
    }

    const view = viewRef.current;
    const isReadOnly = readOnly || (view?.state.readOnly ?? false);

    const items: PopupMenuEntry[] = [
      {
        type: "item",
        label: "Cut",
        shortcut: mac ? "⌘X" : "Ctrl+X",
        icon: <Scissors className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.hasSelection || isReadOnly,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.cut");
        },
      },
      {
        type: "item",
        label: "Copy",
        shortcut: mac ? "⌘C" : "Ctrl+C",
        icon: <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: !ctxMenu.hasSelection,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.copy");
        },
      },
      {
        type: "item",
        label: "Paste",
        shortcut: mac ? "⌘V" : "Ctrl+V",
        icon: <ClipboardPaste className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: isReadOnly,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.paste");
        },
      },
      { type: "separator" },
      {
        type: "item",
        label: "Select All",
        shortcut: mac ? "⌘A" : "Ctrl+A",
        icon: <TextSelect className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.select-all");
        },
      },
      {
        type: "item",
        label: "Find",
        shortcut: mac ? "⌘F" : "Ctrl+F",
        icon: <Search className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.find");
        },
      },
      {
        type: "item",
        label: "Find and Replace",
        shortcut: mac ? "⌥⌘F" : "Ctrl+H",
        icon: <Replace className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: isReadOnly,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.replace");
        },
      },
      {
        type: "item",
        label: "Toggle Line Comment",
        shortcut: mac ? "⌘/" : "Ctrl+/",
        icon: <MessageSquareCode className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        disabled: isReadOnly,
        onSelect: () => {
          if (viewRef.current) void runEditorEditAction(viewRef.current, "edit.toggle-comment");
        },
      },
    ];

    if (onToggleWordWrap) {
      items.push({
        type: "item",
        label: "Word Wrap",
        shortcut: mac ? "⌥Z" : "Alt+Z",
        icon: <WrapText className="w-3.5 h-3.5 text-[var(--text-secondary)]" />,
        checked: settings.wordWrap,
        onSelect: onToggleWordWrap,
      });
    }

    if (onCopyRelativePath || onCopyAbsolutePath || onSendToRex || onSendSelectionToRex || onAddReviewComment) {
      items.push({ type: "separator" });
      if (onAddReviewComment && ctxMenu.anchor) {
        const anchor = ctxMenu.anchor;
        items.push({
          type: "item",
          label: ctxMenu.hasSelection
            ? "Add Review Comment on Selection"
            : `Add Review Comment on Line ${anchor.startLine ?? 1}`,
          icon: <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />,
          onSelect: () => onAddReviewComment(anchor),
        });
      }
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
      if (ctxMenu.hasSelection && onSendSelectionToRex && ctxMenu.anchor) {
        const anchor = ctxMenu.anchor;
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: "Send Selection to Rex",
            onSelectBlock: (block) => onSendSelectionToRex(anchor, block),
          })
        );
      } else if (onSendSelectionToRex && ctxMenu.anchor && ctxMenu.anchor.startLine) {
        const anchor = ctxMenu.anchor;
        items.push(
          buildSendToRexPopupEntry({
            availableBlocks,
            targetRexBlock,
            hasTargetRexBlock,
            label: `Send Line :L${anchor.startLine} to Rex`,
            onSelectBlock: (block) =>
              onSendSelectionToRex({ ...anchor, selectedText: "" }, block),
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

    return items;
  }, [
    ctxMenu,
    mac,
    readOnly,
    settings.wordWrap,
    hasTargetRexBlock,
    targetRexBlock,
    availableBlocks,
    onToggleWordWrap,
    onCopyRelativePath,
    onCopyAbsolutePath,
    onSendToRex,
    onSendSelectionToRex,
    onAddReviewComment,
  ]);

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.target instanceof Element ? e.target : null;
    if (target && isTextInputElement(target)) {
      setCtxMenu({
        kind: "input",
        x: e.clientX,
        y: e.clientY,
        input: target,
        hasSelection: hasInputSelection(target),
      });
      return;
    }

    markEditorViewActive(view);
    setPill(null);
    const hasSel = hasEditorSelection(view);
    let explicitLine: number | undefined;
    if (!hasSel) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos !== null) {
        explicitLine = view.state.doc.lineAt(pos).number;
      }
    }
    setCtxMenu({
      kind: "editor",
      x: e.clientX,
      y: e.clientY,
      hasSelection: hasSel,
      anchor: buildAnchor(view, explicitLine),
    });
  };

  return (
    <div
      ref={containerRef}
      onContextMenu={handleContextMenu}
      className="w-full h-full overflow-hidden"
    >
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
          width={260}
          entries={menuEntries}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
