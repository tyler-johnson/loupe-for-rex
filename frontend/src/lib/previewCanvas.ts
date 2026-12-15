/** Minimum contrast between a page's text and the app theme before the theme is used behind it. */
const MIN_TEXT_CONTRAST = 3;

const sheets = new WeakMap<Document, CSSStyleSheet>();

/** A constructed stylesheet lets us style the previewed page without touching its DOM. */
function getPreviewSheet(win: Window, doc: Document): CSSStyleSheet | null {
  const existing = sheets.get(doc);
  if (existing) return existing;
  try {
    const sheet = new (win as Window & typeof globalThis).CSSStyleSheet();
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    sheets.set(doc, sheet);
    return sheet;
  } catch {
    return null; // WebKit before Safari 16.4
  }
}

/**
 * The opaque background color the page itself sets, or "" if it doesn't set one.
 * Like the browser, <body>'s background only reaches the canvas when <html> has none.
 */
function getPageBackground(win: Window, doc: Document): string {
  let style = win.getComputedStyle(doc.documentElement);
  if (style.backgroundColor === "rgba(0, 0, 0, 0)" && style.backgroundImage === "none" && doc.body) {
    style = win.getComputedStyle(doc.body);
  }
  const color = style.backgroundColor;
  const isOpaque = !color.startsWith("rgba(") && !color.includes("/");
  return isOpaque ? color : "";
}

/** The page's declared `color-scheme`, or "" if it doesn't declare one. */
function getPageColorScheme(win: Window, doc: Document): string {
  const scheme = win.getComputedStyle(doc.documentElement).colorScheme;
  if (scheme && scheme !== "normal") return scheme;
  return doc.querySelector<HTMLMetaElement>('meta[name="color-scheme" i]')?.content ?? "";
}

/** The canvas a browser would use by default: dark only if the page opts in. */
function getBrowserCanvas(win: Window, scheme: string): string {
  const dark = /\bdark\b/i.test(scheme);
  const light = /\blight\b/i.test(scheme);
  const isDark = dark && (!light || win.matchMedia("(prefers-color-scheme: dark)").matches);
  return isDark ? "#1e1e1e" : "#ffffff";
}

function getLuminance(color: string): number {
  // Painting a pixel resolves any CSS color syntax to sRGB.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function getContrast(a: string, b: string): number {
  const [hi, lo] = [getLuminance(a), getLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function paintFrame(iframe: HTMLIFrameElement, color: string) {
  iframe.style.backgroundColor = color;
  iframe.style.setProperty("--page-background", color);
}

/** Pages we can't inspect get the standard white canvas, since most rely on it. */
export function resetPreviewCanvas(iframe: HTMLIFrameElement) {
  paintFrame(iframe, "#ffffff");
}

/**
 * Matches the preview frame and its scrollbar track to the page's own background. Pages that don't
 * set one get the app theme's background, unless their text would be unreadable on it.
 */
export function syncPreviewCanvas(iframe: HTMLIFrameElement, win: Window, doc: Document) {
  const sheet = getPreviewSheet(win, doc);
  sheet?.replaceSync("");

  let canvas = getPageBackground(win, doc);
  let rules = "";
  if (!canvas) {
    const theme = getComputedStyle(document.documentElement);
    const themeBackground = theme.getPropertyValue("--bg-base").trim();
    const scheme = getPageColorScheme(win, doc);
    if (!scheme) {
      // Flip default text, links and form controls to suit the theme.
      rules = `color-scheme: ${theme.colorScheme};`;
      // Transitions are off while measuring so the text color is read at its final value.
      sheet?.replaceSync(`:where(:root) { ${rules} } :root, body { transition: none !important; }`);
    }
    const textColor = win.getComputedStyle(doc.body ?? doc.documentElement).color;
    if (getContrast(textColor, themeBackground) >= MIN_TEXT_CONTRAST) {
      canvas = themeBackground;
    } else {
      canvas = getBrowserCanvas(win, scheme);
      rules = "";
    }
  }

  paintFrame(iframe, canvas);

  // WebKit caches scrollbar styles and only refreshes them when the page's root style changes,
  // so flush the iframe's new style and then change a property inside the page.
  void getComputedStyle(iframe).backgroundColor;
  sheet?.replaceSync(`:where(:root) { --loupe-preview-canvas: ${canvas}; ${rules} }`);
}
