import { useEffect, useMemo, useRef, useState } from "react";
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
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
  Replace,
  Scissors,
  Search,
  Send,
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
import type { TargetRexBlock } from "../../types";
import { AgentIcon } from "../AgentIcon";
import { MenuPopup, type PopupMenuEntry } from "../MenuPopup";

export interface EditorFileContextProps {
  osName?: string;
  hasTargetRexBlock?: boolean;
  targetRexBlock?: TargetRexBlock | null;
  onToggleWordWrap?: () => void;
  onCopyRelativePath?: () => void;
  onCopyAbsolutePath?: () => void;
  onSendToRex?: (mode: "at" | "relative" | "absolute") => void;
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
    }
  | {
      kind: "input";
      x: number;
      y: number;
      input: HTMLInputElement | HTMLTextAreaElement;
      hasSelection: boolean;
    };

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
  settings,
  isLightTheme,
  readOnly = false,
  jumpToLine,
  jumpToLineNonce,
  osName = "",
  hasTargetRexBlock = false,
  targetRexBlock = null,
  onToggleWordWrap,
  onCopyRelativePath,
  onCopyAbsolutePath,
  onSendToRex,
  onChange,
  onSave,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const settingsCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const suppressChangeRef = useRef(false);
  const lastAppliedJumpNonceRef = useRef<number>(0);

  const [ctxMenu, setCtxMenu] = useState<EditorContextMenuState | null>(null);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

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
    ]);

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
        langCompartmentRef.current.of([]),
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
    let cancelled = false;
    loadLanguageForFile(fileName)
      .then((resolved) => {
        if (cancelled) return;
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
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

    if (onCopyRelativePath || onCopyAbsolutePath || onSendToRex) {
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
      if (onSendToRex) {
        const targetTitle = targetRexBlock
          ? targetRexBlock.title || targetRexBlock.blockLabel
          : "";
        const targetSession = targetRexBlock
          ? targetRexBlock.host
            ? `${targetRexBlock.host} / ${targetRexBlock.sessionLabel}`
            : targetRexBlock.sessionLabel
          : "";
        const sendSubmenu: PopupMenuEntry[] = [
          ...(targetRexBlock
            ? [
                {
                  type: "header" as const,
                  label: targetTitle,
                  sublabel: targetSession,
                  title: `${targetTitle} · ${targetSession}`,
                  icon: <AgentIcon app={targetRexBlock.app} className="w-3.5 h-3.5 shrink-0" />,
                },
                { type: "separator" as const },
              ]
            : []),
          {
            type: "item",
            label: "@relative/path",
            monoLabel: true,
            accentLabel: true,
            onSelect: () => onSendToRex("at"),
          },
          {
            type: "item",
            label: "relative/path",
            monoLabel: true,
            onSelect: () => onSendToRex("relative"),
          },
          {
            type: "item",
            label: "absolute/path",
            monoLabel: true,
            onSelect: () => onSendToRex("absolute"),
          },
        ];
        items.push({
          type: "item",
          label: "Send to Rex",
          icon: <Send className="w-3.5 h-3.5 text-[var(--accent)]" />,
          disabled: !hasTargetRexBlock,
          submenu: sendSubmenu,
        });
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
    onToggleWordWrap,
    onCopyRelativePath,
    onCopyAbsolutePath,
    onSendToRex,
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
    setCtxMenu({
      kind: "editor",
      x: e.clientX,
      y: e.clientY,
      hasSelection: hasEditorSelection(view),
    });
  };

  return (
    <div
      ref={containerRef}
      onContextMenu={handleContextMenu}
      className="w-full h-full overflow-hidden"
    >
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
