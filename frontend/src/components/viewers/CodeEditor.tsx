import { useEffect, useRef } from "react";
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
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { oneDark } from "@codemirror/theme-one-dark";
import type { AppSettings } from "../../../bindings/loupe-for-rex/models";
import { loadLanguageForFile } from "../../lib/editorLanguages";

interface CodeEditorProps {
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
      ".cm-panels": {
        backgroundColor: "var(--bg-panel)",
        color: "var(--text-primary)",
        borderTop: "1px solid var(--border-subtle)",
        borderBottom: "1px solid var(--border-subtle)",
      },
      ".cm-search input": {
        backgroundColor: "var(--bg-base)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-strong)",
        borderRadius: "4px",
        padding: "2px 6px",
      },
      ".cm-search button": {
        backgroundColor: "var(--bg-elevated)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-strong)",
        borderRadius: "4px",
        padding: "2px 8px",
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

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        drawSelection(),
        rectangularSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        langCompartmentRef.current.of([]),
        readOnlyCompartmentRef.current.of(EditorState.readOnly.of(readOnly)),
        settingsCompartmentRef.current.of(buildDynamicEditorExtensions(settings, isLightTheme)),
        saveKeymap,
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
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

    return () => {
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
    view.focus();
  }, [jumpToLine, jumpToLineNonce, value]);

  return <div ref={containerRef} className="w-full h-full overflow-hidden" />;
}
