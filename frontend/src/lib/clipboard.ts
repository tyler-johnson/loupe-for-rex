import { Clipboard } from "@wailsio/runtime";

/**
 * Reads plain text from the system clipboard.
 * Uses Wails v3 native Clipboard.Text() as primary to avoid WebView2 / WKWebView
 * permission prompts, falling back to navigator.clipboard.readText().
 */
export async function readClipboardText(): Promise<string> {
  try {
    const text = await Clipboard.Text();
    if (typeof text === "string") {
      return text;
    }
  } catch {
    // Fall back to Web Clipboard API (e.g., browser dev mode without Wails runtime).
  }

  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // Clipboard read unavailable or denied.
  }

  return "";
}

/**
 * Writes plain text to the system clipboard.
 * Uses Wails v3 native Clipboard.SetText() as primary to avoid WebView permission
 * prompts, falling back to navigator.clipboard.writeText().
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await Clipboard.SetText(text);
    return true;
  } catch {
    // Fall back to Web Clipboard API.
  }

  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Final legacy fallback using a hidden textarea.
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
