export type ThemeId =
  | "system"
  | "dark"
  | "light"
  | "catppuccin-mocha"
  | "tokyo-night"
  | "nord"
  | "gruvbox-dark"
  | "rose-pine"
  | "solarized-light";

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  kind: "system" | "dark" | "light";
  swatches: [string, string, string]; // [bg, surface, accent]
}

export const THEMES: ThemeMeta[] = [
  {
    id: "system",
    label: "System",
    kind: "system",
    swatches: ["#0f1115", "#f6f7f9", "#5b8af5"],
  },
  {
    id: "dark",
    label: "Obsidian Dark",
    kind: "dark",
    swatches: ["#0f1115", "#161920", "#5b8af5"],
  },
  {
    id: "light",
    label: "Daylight Light",
    kind: "light",
    swatches: ["#ffffff", "#f3f5f8", "#3b6ae0"],
  },
  {
    id: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    kind: "dark",
    swatches: ["#1e1e2e", "#181825", "#cba6f7"],
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    kind: "dark",
    swatches: ["#1a1b26", "#16161e", "#7aa2f7"],
  },
  {
    id: "nord",
    label: "Nord",
    kind: "dark",
    swatches: ["#2e3440", "#272c36", "#88c0d0"],
  },
  {
    id: "gruvbox-dark",
    label: "Gruvbox Dark",
    kind: "dark",
    swatches: ["#1d2021", "#282828", "#fabd2f"],
  },
  {
    id: "rose-pine",
    label: "Rosé Pine",
    kind: "dark",
    swatches: ["#191724", "#1f1d2e", "#ebbcba"],
  },
  {
    id: "solarized-light",
    label: "Solarized Light",
    kind: "light",
    swatches: ["#fdf6e3", "#eee8d5", "#268bd2"],
  },
];

export function resolveEffectiveTheme(themeId: string, systemPrefersDark: boolean): Exclude<ThemeId, "system"> {
  if (themeId === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  const found = THEMES.find((t) => t.id === themeId && t.id !== "system");
  return (found ? found.id : "dark") as Exclude<ThemeId, "system">;
}

export function isLightTheme(effectiveTheme: Exclude<ThemeId, "system">): boolean {
  return effectiveTheme === "light" || effectiveTheme === "solarized-light";
}
