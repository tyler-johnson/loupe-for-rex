import type { Extension } from "@codemirror/state";
import { LanguageDescription, StreamLanguage } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { xml } from "@codemirror/lang-xml";

export interface ResolvedLanguage {
  name: string;
  extension: Extension;
}

// Extra filename / extension aliases for common dev & config files not directly matched by filename.
const EXTRA_LANGUAGE_ALIASES: Record<string, string> = {
  // Shell & dotfiles
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".fish": "shell",
  ".bashrc": "shell",
  ".zshrc": "shell",
  ".profile": "shell",
  ".zprofile": "shell",
  ".gitignore": "shell",
  ".gitattributes": "properties",
  ".dockerignore": "shell",
  ".env": "properties",
  ".editorconfig": "properties",
  ".npmrc": "properties",
  ".ini": "properties",
  ".cfg": "properties",
  ".conf": "properties",
  ".properties": "properties",
  // Windows scripts
  ".ps1": "powershell",
  ".psm1": "powershell",
  ".psd1": "powershell",
  // Config & data
  ".toml": "toml",
  ".lock": "toml",
  ".hcl": "ruby",
  ".tf": "ruby",
  ".tfvars": "ruby",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".jsonc": "json",
  ".json5": "json",
  ".jsonl": "json",
  ".plist": "xml",
  ".svg": "xml",
  ".csproj": "xml",
  ".fsproj": "xml",
  ".vcxproj": "xml",
  ".props": "xml",
  ".targets": "xml",
  // Shaders & game dev
  ".glsl": "c++",
  ".vert": "c++",
  ".frag": "c++",
  ".comp": "c++",
  ".hlsl": "c++",
  ".wgsl": "rust",
  ".gd": "python",
  // Go module files
  ".mod": "go",
  // Misc
  ".mdx": "markdown",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".pyi": "python",
  ".h": "c++",
  ".hpp": "c++",
  ".hh": "c++",
  ".cc": "c++",
  ".cxx": "c++",
  ".mm": "objective-c++",
  ".m": "objective-c",
  ".diff": "diff",
  ".patch": "diff",
  ".proto": "protobuf",
  ".zig": "rust",
  ".lua": "lua",
  ".rb": "ruby",
  ".swift": "swift",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".cs": "c#",
  ".java": "java",
  ".php": "php",
  ".dart": "dart",
  ".rs": "rust",
  ".go": "go",
  ".sql": "sql",
  ".dockerfile": "dockerfile",
};

const EXACT_FILENAMES: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "shell",
  justfile: "shell",
  cmakelists: "cmake",
  "cmakelists.txt": "cmake",
  "go.mod": "go",
  "cargo.lock": "toml",
  ".env": "properties",
  ".gitignore": "shell",
  ".gitattributes": "properties",
  ".editorconfig": "properties",
  ".npmrc": "properties",
  ".prettierrc": "json",
  ".eslintrc": "json",
  ".babelrc": "json",
  ".bashrc": "shell",
  ".zshrc": "shell",
};

function findLanguageDescription(fileName: string): LanguageDescription | null {
  const base = fileName.split(/[\\/]/).pop() || fileName;
  const lower = base.toLowerCase();

  // 1. Exact special filename matches (.env.local, Dockerfile.dev, Makefile, etc.)
  if (lower.startsWith(".env.")) {
    return LanguageDescription.matchLanguageName(languages, "properties", true);
  }
  if (lower.startsWith("dockerfile.") || lower === "dockerfile") {
    return LanguageDescription.matchLanguageName(languages, "dockerfile", true);
  }
  if (EXACT_FILENAMES[lower]) {
    return LanguageDescription.matchLanguageName(languages, EXACT_FILENAMES[lower], true);
  }

  // 2. Official CodeMirror 6 language-data filename matcher (covers 100+ languages!)
  const direct = LanguageDescription.matchFilename(languages, base);
  if (direct) return direct;

  // 3. Extra developer extension aliases
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx >= 0) {
    const ext = lower.slice(dotIdx);
    const alias = EXTRA_LANGUAGE_ALIASES[ext];
    if (alias) {
      return LanguageDescription.matchLanguageName(languages, alias, true);
    }
  }

  return null;
}

export function detectLanguageLabel(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || fileName;
  const lower = base.toLowerCase();

  if (lower.endsWith(".tsx")) return "TSX";
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return "TypeScript";
  if (lower.endsWith(".jsx")) return "JSX";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "JavaScript";
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "Markdown";
  if (lower.endsWith(".json") || lower.endsWith(".jsonc") || lower.endsWith(".json5")) return "JSON";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "HTML";
  if (lower.endsWith(".svg")) return "SVG";
  if (lower.endsWith(".bat") || lower.endsWith(".cmd")) return "Batch";
  if (lower.endsWith(".ps1") || lower.endsWith(".psm1") || lower.endsWith(".psd1")) return "PowerShell";
  if (lower.endsWith(".toml")) return "TOML";
  if (lower.endsWith(".lua")) return "Lua";

  const desc = findLanguageDescription(base);
  return desc ? desc.name : "Plain Text";
}

/**
 * Loads the CodeMirror 6 language extension for any filename on demand.
 * Uses @codemirror/language-data (100+ Lezer & legacy-mode grammars, lazy-loaded per language).
 */
export async function loadLanguageForFile(fileName: string): Promise<ResolvedLanguage> {
  const base = fileName.split(/[\\/]/).pop() || fileName;
  const lower = base.toLowerCase();

  // Fast-path first-class bundled languages + Markdown with nested fenced-code highlighting across all 100+ languages!
  if (lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".markdown")) {
    return { name: "Markdown", extension: markdown({ codeLanguages: languages }) };
  }
  if (lower.endsWith(".tsx")) {
    return { name: "TSX", extension: javascript({ typescript: true, jsx: true }) };
  }
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return { name: "TypeScript", extension: javascript({ typescript: true }) };
  }
  if (lower.endsWith(".jsx")) {
    return { name: "JSX", extension: javascript({ jsx: true }) };
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return { name: "JavaScript", extension: javascript() };
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return { name: "HTML", extension: html() };
  }
  if (lower.endsWith(".css")) {
    return { name: "CSS", extension: css() };
  }
  if (lower.endsWith(".json") || lower.endsWith(".jsonc") || lower.endsWith(".json5") || lower.endsWith(".jsonl")) {
    return { name: "JSON", extension: json() };
  }
  if (lower.endsWith(".xml") || lower.endsWith(".svg") || lower.endsWith(".plist")) {
    return { name: lower.endsWith(".svg") ? "SVG" : "XML", extension: xml() };
  }
  if (lower.endsWith(".bat") || lower.endsWith(".cmd")) {
    const mod = await import("@codemirror/legacy-modes/mode/shell");
    return { name: "Batch", extension: StreamLanguage.define(mod.shell) };
  }

  const desc = findLanguageDescription(base);
  if (desc) {
    try {
      const support = await desc.load();
      return { name: desc.name, extension: support };
    } catch {
      // Fall through to plain text if an optional grammar package isn't installed.
    }
  }

  return { name: "Plain Text", extension: [] };
}
