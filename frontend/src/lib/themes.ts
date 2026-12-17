export type ColorScheme = "system" | "light" | "dark";

export type DarkThemeId =
  | "dark"
  | "catppuccin-mocha"
  | "tokyo-night"
  | "nord"
  | "gruvbox-dark"
  | "rose-pine"
  | "dracula"
  | "one-dark"
  | "kanagawa"
  | "everforest-dark"
  | "solarized-dark"
  | "monokai-pro";

export type LightThemeId =
  | "light"
  | "solarized-light"
  | "catppuccin-latte"
  | "rose-pine-dawn"
  | "github-light"
  | "tokyo-night-day"
  | "nord-light"
  | "gruvbox-light"
  | "one-light"
  | "kanagawa-lotus"
  | "everforest-light"
  | "ayu-light";

export type ConcreteThemeId = DarkThemeId | LightThemeId;
export type ThemeId = "system" | ConcreteThemeId;

export interface ThemeMeta {
  id: ConcreteThemeId;
  label: string;
  kind: "dark" | "light";
  swatches: [string, string, string]; // [bg, surface, accent]
}

export const DARK_THEMES: ThemeMeta[] = [
  {
    id: "dark",
    label: "Obsidian Dark",
    kind: "dark",
    swatches: ["#0f1115", "#161920", "#5b8af5"],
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
    id: "dracula",
    label: "Dracula",
    kind: "dark",
    swatches: ["#282a36", "#21222c", "#bd93f9"],
  },
  {
    id: "one-dark",
    label: "One Dark Pro",
    kind: "dark",
    swatches: ["#282c34", "#21252b", "#61afef"],
  },
  {
    id: "kanagawa",
    label: "Kanagawa",
    kind: "dark",
    swatches: ["#1f1f28", "#16161d", "#7e9cd8"],
  },
  {
    id: "everforest-dark",
    label: "Everforest Dark",
    kind: "dark",
    swatches: ["#2d353b", "#232a2e", "#a7c080"],
  },
  {
    id: "solarized-dark",
    label: "Solarized Dark",
    kind: "dark",
    swatches: ["#002b36", "#073642", "#2aa198"],
  },
  {
    id: "monokai-pro",
    label: "Monokai Pro",
    kind: "dark",
    swatches: ["#2d2a2e", "#221f22", "#ffd866"],
  },
];

export const LIGHT_THEMES: ThemeMeta[] = [
  {
    id: "light",
    label: "Daylight Light",
    kind: "light",
    swatches: ["#ffffff", "#f3f5f8", "#3b6ae0"],
  },
  {
    id: "catppuccin-latte",
    label: "Catppuccin Latte",
    kind: "light",
    swatches: ["#eff1f5", "#e6e9ef", "#8839ef"],
  },
  {
    id: "tokyo-night-day",
    label: "Tokyo Night Day",
    kind: "light",
    swatches: ["#e1e2e7", "#d5d6db", "#2e7de9"],
  },
  {
    id: "nord-light",
    label: "Nord Snow",
    kind: "light",
    swatches: ["#eceff4", "#e5e9f0", "#5e81ac"],
  },
  {
    id: "gruvbox-light",
    label: "Gruvbox Light",
    kind: "light",
    swatches: ["#fbf1c7", "#f2e5bc", "#b57614"],
  },
  {
    id: "rose-pine-dawn",
    label: "Rosé Pine Dawn",
    kind: "light",
    swatches: ["#faf4ed", "#f2e9e1", "#d7827e"],
  },
  {
    id: "github-light",
    label: "GitHub Light",
    kind: "light",
    swatches: ["#ffffff", "#f6f8fa", "#0969da"],
  },
  {
    id: "one-light",
    label: "Atom One Light",
    kind: "light",
    swatches: ["#fafafa", "#f0f0f1", "#4078f2"],
  },
  {
    id: "kanagawa-lotus",
    label: "Kanagawa Lotus",
    kind: "light",
    swatches: ["#f2ecbc", "#e7dba0", "#4d699b"],
  },
  {
    id: "everforest-light",
    label: "Everforest Light",
    kind: "light",
    swatches: ["#fdf6e3", "#f4f0d9", "#8da101"],
  },
  {
    id: "solarized-light",
    label: "Solarized Light",
    kind: "light",
    swatches: ["#fdf6e3", "#eee8d5", "#268bd2"],
  },
  {
    id: "ayu-light",
    label: "Ayu Light",
    kind: "light",
    swatches: ["#fcfcfc", "#f3f4f5", "#fa8d3e"],
  },
];

export const THEMES: ThemeMeta[] = [...DARK_THEMES, ...LIGHT_THEMES];

export function colorSchemeLabel(scheme: string): string {
  switch (scheme) {
    case "light":
      return "Light";
    case "dark":
      return "Dark";
    default:
      return "System";
  }
}

export function themeLabelById(id: string): string {
  return THEMES.find((t) => t.id === id)?.label ?? id;
}

export function resolveEffectiveTheme(
  colorScheme: string,
  darkTheme: string,
  lightTheme: string,
  systemPrefersDark: boolean
): ConcreteThemeId {
  const useLight =
    colorScheme === "light" || (colorScheme !== "dark" && !systemPrefersDark);
  if (useLight) {
    const found = LIGHT_THEMES.find((t) => t.id === lightTheme);
    return (found ? found.id : "light") as LightThemeId;
  }
  const found = DARK_THEMES.find((t) => t.id === darkTheme);
  return (found ? found.id : "dark") as DarkThemeId;
}

export function isLightTheme(effectiveTheme: ConcreteThemeId): boolean {
  return LIGHT_THEMES.some((t) => t.id === effectiveTheme);
}
