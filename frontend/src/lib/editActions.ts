import { EditorView } from "@codemirror/view";
import { redo, selectAll, toggleComment, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { readClipboardText, writeClipboardText } from "./clipboard";

export type EditAction =
  | "edit.undo"
  | "edit.redo"
  | "edit.cut"
  | "edit.copy"
  | "edit.paste"
  | "edit.select-all"
  | "edit.find"
  | "edit.replace"
  | "edit.toggle-comment";

export const DISMISS_MENUS_EVENT = "loupe:dismiss-menus";

/**
 * Broadcasts a global dismissal signal so any open Loupe menu (top-bar dropdown
 * or floating context menu) closes immediately — e.g. when clicking inside a
 * same-origin iframe.
 */
export function dismissAllLoupeMenus(): void {
  window.dispatchEvent(new CustomEvent(DISMISS_MENUS_EVENT));
}

type TextInputElement = HTMLInputElement | HTMLTextAreaElement;

const registeredViews = new Set<EditorView>();
let activeEditorView: EditorView | null = null;
let lastEditableElement: HTMLElement | null = null;
let lastFocusKind: "input" | "editor" | "other" = "other";
let activePreviewIframe: HTMLIFrameElement | null = null;
let activePreviewContainer: HTMLElement | null = null;
let trackingInitialized = false;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function isTextInputElement(el: Element | null): el is TextInputElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has((el.type || "text").toLowerCase());
  }
  return false;
}

function isStandaloneContentEditable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable && !el.closest(".cm-editor");
}

function findEditorViewForElement(el: Element | null): EditorView | null {
  if (!el) return null;
  for (const view of registeredViews) {
    if (view.dom.contains(el)) {
      return view;
    }
  }
  return null;
}

/**
 * Tracks focus transitions globally so clicking a custom menu bar item or
 * context menu item still knows which input or CodeMirror view had focus.
 */
export function initEditTargetTracking(): () => void {
  if (trackingInitialized) {
    return () => {};
  }
  trackingInitialized = true;

  const handleFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    if (isTextInputElement(target) || isStandaloneContentEditable(target)) {
      lastEditableElement = target;
      lastFocusKind = "input";
      // If focused inside a CodeMirror search input, also remember its parent EditorView
      // so Find / Replace / Toggle Comment commands still reach that editor.
      const owningView = findEditorViewForElement(target);
      if (owningView) {
        activeEditorView = owningView;
      }
      return;
    }

    const owningView = findEditorViewForElement(target);
    if (owningView) {
      activeEditorView = owningView;
      lastFocusKind = "editor";
      return;
    }
  };

  document.addEventListener("focusin", handleFocusIn, true);

  return () => {
    document.removeEventListener("focusin", handleFocusIn, true);
    trackingInitialized = false;
  };
}

export function registerEditorView(view: EditorView): void {
  registeredViews.add(view);
  activeEditorView = view;
}

export function unregisterEditorView(view: EditorView): void {
  registeredViews.delete(view);
  if (activeEditorView === view) {
    activeEditorView = null;
    for (const candidate of registeredViews) {
      if (candidate.dom.isConnected) {
        activeEditorView = candidate;
      }
    }
  }
}

export function markEditorViewActive(view: EditorView): void {
  registeredViews.add(view);
  activeEditorView = view;
  lastFocusKind = "editor";
}

export function getActiveEditorView(): EditorView | null {
  const focused = document.activeElement;
  const focusedView = findEditorViewForElement(focused);
  if (focusedView && focusedView.dom.isConnected) {
    return focusedView;
  }
  if (activeEditorView && activeEditorView.dom.isConnected) {
    return activeEditorView;
  }
  for (const candidate of registeredViews) {
    if (candidate.dom.isConnected) {
      return candidate;
    }
  }
  return null;
}

export function registerPreviewIframe(iframe: HTMLIFrameElement): void {
  activePreviewIframe = iframe;
}

export function unregisterPreviewIframe(iframe: HTMLIFrameElement): void {
  if (activePreviewIframe === iframe) {
    activePreviewIframe = null;
  }
}

export function registerPreviewContainer(container: HTMLElement): void {
  activePreviewContainer = container;
}

export function unregisterPreviewContainer(container: HTMLElement): void {
  if (activePreviewContainer === container) {
    activePreviewContainer = null;
  }
}

export function markPreviewActive(): void {
  lastFocusKind = "other";
}

function setNativeInputValue(el: TextInputElement, nextValue: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function supportsSelectionRange(el: TextInputElement): boolean {
  try {
    return el.selectionStart !== null && el.selectionEnd !== null;
  } catch {
    return false;
  }
}

export function hasInputSelection(el: TextInputElement): boolean {
  if (supportsSelectionRange(el)) {
    return (el.selectionEnd ?? 0) > (el.selectionStart ?? 0);
  }
  return el.value.length > 0;
}

export async function runInputEditAction(
  el: TextInputElement,
  action: "edit.undo" | "edit.redo" | "edit.cut" | "edit.copy" | "edit.paste" | "edit.select-all"
): Promise<boolean> {
  if (!el.isConnected) return false;
  el.focus();

  const canSelectRange = supportsSelectionRange(el);
  const start = canSelectRange ? (el.selectionStart ?? el.value.length) : 0;
  const end = canSelectRange ? (el.selectionEnd ?? el.value.length) : el.value.length;

  switch (action) {
    case "edit.undo":
      return document.execCommand("undo");
    case "edit.redo":
      return document.execCommand("redo");
    case "edit.select-all":
      el.select();
      return true;
    case "edit.copy": {
      const selected = canSelectRange ? el.value.slice(start, end) : el.value;
      if (!selected) return false;
      return writeClipboardText(selected);
    }
    case "edit.cut": {
      const selected = canSelectRange ? el.value.slice(start, end) : el.value;
      if (!selected) return false;
      await writeClipboardText(selected);
      if (el.readOnly || el.disabled) return true;
      const nextValue = canSelectRange
        ? el.value.slice(0, start) + el.value.slice(end)
        : "";
      setNativeInputValue(el, nextValue);
      if (canSelectRange) {
        try {
          el.setSelectionRange(start, start);
        } catch {
          // ignore unsupported input types
        }
      }
      return true;
    }
    case "edit.paste": {
      if (el.readOnly || el.disabled) return false;
      const clipText = await readClipboardText();
      if (!clipText) return false;
      const nextValue = canSelectRange
        ? el.value.slice(0, start) + clipText + el.value.slice(end)
        : clipText;
      setNativeInputValue(el, nextValue);
      if (canSelectRange) {
        const caret = start + clipText.length;
        try {
          el.setSelectionRange(caret, caret);
        } catch {
          // ignore unsupported input types
        }
      }
      return true;
    }
  }
}

export function openFindInView(view: EditorView): boolean {
  openSearchPanel(view);
  const focusSearch = () => {
    const input = view.dom.querySelector<HTMLInputElement>('.cm-search input[name="search"]');
    if (input) {
      input.focus();
      input.select();
    }
  };
  focusSearch();
  requestAnimationFrame(focusSearch);
  return true;
}

export function openReplaceInView(view: EditorView): boolean {
  openSearchPanel(view);
  const focusReplace = () => {
    const replaceInput = view.dom.querySelector<HTMLInputElement>(
      '.cm-search input[name="replace"]'
    );
    const target =
      replaceInput ?? view.dom.querySelector<HTMLInputElement>('.cm-search input[name="search"]');
    if (target) {
      target.focus();
      target.select();
    }
  };
  focusReplace();
  requestAnimationFrame(focusReplace);
  return true;
}

export function hasEditorSelection(view: EditorView): boolean {
  return view.state.selection.ranges.some((r) => !r.empty);
}

export async function runEditorEditAction(view: EditorView, action: EditAction): Promise<boolean> {
  if (!view.dom.isConnected) return false;

  switch (action) {
    case "edit.undo":
      view.focus();
      return undo(view);
    case "edit.redo":
      view.focus();
      return redo(view);
    case "edit.copy": {
      const selected = view.state.selection.ranges
        .filter((r) => !r.empty)
        .map((r) => view.state.sliceDoc(r.from, r.to))
        .join("\n");
      if (!selected) return false;
      return writeClipboardText(selected);
    }
    case "edit.cut": {
      const selected = view.state.selection.ranges
        .filter((r) => !r.empty)
        .map((r) => view.state.sliceDoc(r.from, r.to))
        .join("\n");
      if (!selected) return false;
      await writeClipboardText(selected);
      if (view.state.readOnly) return true;
      view.dispatch({
        ...view.state.replaceSelection(""),
        userEvent: "delete.cut",
        scrollIntoView: true,
      });
      view.focus();
      return true;
    }
    case "edit.paste": {
      if (view.state.readOnly) return false;
      const clipText = await readClipboardText();
      if (!clipText) return false;
      view.dispatch({
        ...view.state.replaceSelection(clipText),
        userEvent: "input.paste",
        scrollIntoView: true,
      });
      view.focus();
      return true;
    }
    case "edit.select-all":
      selectAll(view);
      view.focus();
      return true;
    case "edit.find":
      return openFindInView(view);
    case "edit.replace":
      return openReplaceInView(view);
    case "edit.toggle-comment":
      if (view.state.readOnly) return false;
      view.focus();
      return toggleComment(view);
  }
}

export function selectAllInContainer(container: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel) return false;
  const range = document.createRange();
  range.selectNodeContents(container);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export function selectAllInIframe(iframe: HTMLIFrameElement): boolean {
  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc?.body || !win) return false;
    const sel = win.getSelection();
    if (!sel) return false;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch {
    return false;
  }
}

function getFocusedOrRecentEditable(): HTMLElement | null {
  const active = document.activeElement;
  if (isTextInputElement(active) || isStandaloneContentEditable(active)) {
    return active;
  }
  if (
    lastFocusKind === "input" &&
    lastEditableElement &&
    lastEditableElement.isConnected &&
    (active === document.body || active === document.documentElement || active === null)
  ) {
    return lastEditableElement;
  }
  return null;
}

/**
 * Universal edit action dispatcher working across:
 * 1. Standard <input>, <textarea>, and [contenteditable="true"] controls
 * 2. Active CodeMirror 6 EditorView instances (standalone, split, or source view)
 * 3. Rendered preview panes (Markdown Preview and same-origin HTML Browser iframe)
 */
export async function executeEditAction(action: EditAction): Promise<boolean> {
  // Editor-only actions always route to the active CodeMirror view (even if focus is inside .cm-search).
  if (action === "edit.find" || action === "edit.replace" || action === "edit.toggle-comment") {
    const view = getActiveEditorView();
    if (!view) return false;
    return runEditorEditAction(view, action);
  }

  // 1. Standard <input> / <textarea> / [contenteditable="true"]
  const editable = getFocusedOrRecentEditable();
  if (editable) {
    if (isTextInputElement(editable)) {
      return runInputEditAction(editable, action);
    }
    editable.focus();
    if (action === "edit.undo") return document.execCommand("undo");
    if (action === "edit.redo") return document.execCommand("redo");
    if (action === "edit.select-all") return selectAllInContainer(editable);
    if (action === "edit.copy") {
      const sel = window.getSelection()?.toString() ?? "";
      return sel ? writeClipboardText(sel) : false;
    }
    if (action === "edit.cut") {
      const sel = window.getSelection()?.toString() ?? "";
      if (!sel) return false;
      await writeClipboardText(sel);
      document.execCommand("delete");
      return true;
    }
    if (action === "edit.paste") {
      const text = await readClipboardText();
      if (!text) return false;
      return document.execCommand("insertText", false, text);
    }
  }

  // 2. Non-editable rendered selection first for Copy if user selected text outside CodeMirror
  if (action === "edit.copy") {
    const activeEl = document.activeElement;
    const focusedInEditor = !!findEditorViewForElement(activeEl);
    if (!focusedInEditor) {
      const winSel = window.getSelection()?.toString() ?? "";
      if (winSel) {
        return writeClipboardText(winSel);
      }
      if (activePreviewIframe?.isConnected) {
        try {
          const iframeSel = activePreviewIframe.contentWindow?.getSelection()?.toString() ?? "";
          if (iframeSel) {
            return writeClipboardText(iframeSel);
          }
        } catch {
          // cross-origin iframe
        }
      }
    }
  }

  // 3. Active CodeMirror 6 EditorView
  const view = getActiveEditorView();
  if (view) {
    // In split view, if user explicitly clicked inside Markdown preview and hit Select All,
    // check whether focus is inside CodeMirror or not.
    const focusedInEditor = !!findEditorViewForElement(document.activeElement);
    if (focusedInEditor || lastFocusKind === "editor" || !activePreviewContainer?.isConnected) {
      return runEditorEditAction(view, action);
    }
  }

  // 4. Non-editable preview pane (Markdown Preview or same-origin HTML Browser iframe)
  if (action === "edit.copy") {
    const winSel = window.getSelection()?.toString() ?? "";
    if (winSel) {
      return writeClipboardText(winSel);
    }
    if (activePreviewIframe?.isConnected) {
      try {
        const iframeSel = activePreviewIframe.contentWindow?.getSelection()?.toString() ?? "";
        if (iframeSel) {
          return writeClipboardText(iframeSel);
        }
      } catch {
        // cross-origin iframe
      }
    }
    return false;
  }

  if (action === "edit.select-all") {
    if (activePreviewContainer?.isConnected) {
      return selectAllInContainer(activePreviewContainer);
    }
    if (activePreviewIframe?.isConnected) {
      return selectAllInIframe(activePreviewIframe);
    }
    return false;
  }

  return false;
}
