package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type AppSettings struct {
	// Editor
	WordWrap            bool   `json:"wordWrap"`
	EditorFontSize      int    `json:"editorFontSize"`
	TabSize             int    `json:"tabSize"`
	InsertSpaces        bool   `json:"insertSpaces"`
	ShowLineNumbers     bool   `json:"showLineNumbers"`
	HighlightActiveLine bool   `json:"highlightActiveLine"`
	AutoCloseBrackets   bool   `json:"autoCloseBrackets"`
	ShowFoldGutter      bool   `json:"showFoldGutter"`
	EditorFontFamily    string `json:"editorFontFamily"`

	// Appearance & UI
	Theme               string `json:"theme"`           // legacy/derived effective theme string
	ColorScheme         string `json:"colorScheme"`     // system | light | dark
	DarkTheme           string `json:"darkTheme"`       // any dark ThemeId
	LightTheme          string `json:"lightTheme"`      // any light ThemeId
	SidebarPosition     string `json:"sidebarPosition"` // left | right
	SidebarOpen         bool   `json:"sidebarOpen"`
	SidebarWidth        int    `json:"sidebarWidth"`
	PinnedCollapsed     bool   `json:"pinnedCollapsed"`
	PinnedHeight        int    `json:"pinnedHeight"`
	UIScale             int      `json:"uiScale"` // 92 (Small) | 100 (Medium) | 110 (Large)
	ShowHiddenByDefault bool     `json:"showHiddenByDefault"`
	HideDotfiles        bool     `json:"hideDotfiles"`
	GroupBySession      bool     `json:"groupBySession"`
	ExcludedFiles       []string `json:"excludedFiles"`

	// Viewers & Preview
	MarkdownFontSize     int    `json:"markdownFontSize"`
	DefaultMarkdownView  string `json:"defaultMarkdownView"`  // preview | split | source
	DefaultHtmlView      string `json:"defaultHtmlView"`      // preview | source
	DefaultPdfRenderer   string `json:"defaultPdfRenderer"`   // pdfjs | native
	ImageCheckerboard    bool   `json:"imageCheckerboard"`
	AutoReloadCleanFiles bool   `json:"autoReloadCleanFiles"`

	// Rex Integration
	DefaultRexPathFormat      string   `json:"defaultRexPathFormat"` // at | relative | absolute
	AppendTrailingSpaceOnSend bool     `json:"appendTrailingSpaceOnSend"`
	HiddenRemoteHosts         []string `json:"hiddenRemoteHosts"`
	UseWebLinkRedirect        bool     `json:"useWebLinkRedirect"`

	// Updates
	CheckForUpdates bool `json:"checkForUpdates"`

	// Workspaces
	RestoreWorkspaceWindows bool `json:"restoreWorkspaceWindows"`
}

func defaultExcludedFiles() []string {
	return []string{".git", ".DS_Store", "Thumbs.db", "desktop.ini"}
}

func defaultAppSettings() AppSettings {
	return AppSettings{
		WordWrap:                  true,
		EditorFontSize:            14,
		TabSize:                   2,
		InsertSpaces:              true,
		ShowLineNumbers:           true,
		HighlightActiveLine:       true,
		AutoCloseBrackets:         true,
		ShowFoldGutter:            true,
		EditorFontFamily:          `"JetBrains Mono", "Cascadia Code", "SF Mono", Menlo, Consolas, ui-monospace, monospace`,
		Theme:                     "dark",
		ColorScheme:               "system",
		DarkTheme:                 "dark",
		LightTheme:                "light",
		SidebarPosition:           "left",
		SidebarOpen:               true,
		SidebarWidth:              290,
		PinnedCollapsed:           false,
		PinnedHeight:              190,
		UIScale:                   100,
		ShowHiddenByDefault:       false,
		HideDotfiles:              false,
		GroupBySession:            false,
		ExcludedFiles:             defaultExcludedFiles(),
		MarkdownFontSize:          15,
		DefaultMarkdownView:       "preview",
		DefaultHtmlView:           "preview",
		DefaultPdfRenderer:        "pdfjs",
		ImageCheckerboard:         true,
		AutoReloadCleanFiles:      true,
		DefaultRexPathFormat:      "at",
		AppendTrailingSpaceOnSend: true,
		HiddenRemoteHosts:         []string{},
		UseWebLinkRedirect:        true,
		CheckForUpdates:           true,
		RestoreWorkspaceWindows:   true,
	}
}

func sanitizeSettings(s AppSettings) AppSettings {
	def := defaultAppSettings()

	if s.EditorFontSize < 10 || s.EditorFontSize > 28 {
		s.EditorFontSize = def.EditorFontSize
	}
	if s.TabSize != 2 && s.TabSize != 4 && s.TabSize != 8 {
		s.TabSize = def.TabSize
	}
	if s.EditorFontFamily == "" {
		s.EditorFontFamily = def.EditorFontFamily
	}
	if !isValidColorScheme(s.ColorScheme) {
		s.ColorScheme = def.ColorScheme
	}
	if !isValidDarkThemeID(s.DarkTheme) {
		s.DarkTheme = def.DarkTheme
	}
	if !isValidLightThemeID(s.LightTheme) {
		s.LightTheme = def.LightTheme
	}
	switch s.ColorScheme {
	case "light":
		s.Theme = s.LightTheme
	case "dark":
		s.Theme = s.DarkTheme
	default:
		s.Theme = "system"
	}
	switch s.SidebarPosition {
	case "left", "right":
	default:
		s.SidebarPosition = def.SidebarPosition
	}
	if s.SidebarWidth < 200 || s.SidebarWidth > 640 {
		s.SidebarWidth = def.SidebarWidth
	}
	if s.PinnedHeight < 72 || s.PinnedHeight > 800 {
		s.PinnedHeight = def.PinnedHeight
	}
	switch {
	case s.UIScale <= 0:
		s.UIScale = def.UIScale
	case s.UIScale < 96:
		s.UIScale = 92
	case s.UIScale > 105:
		s.UIScale = 110
	default:
		s.UIScale = 100
	}
	if s.MarkdownFontSize < 12 || s.MarkdownFontSize > 24 {
		s.MarkdownFontSize = def.MarkdownFontSize
	}
	switch s.DefaultMarkdownView {
	case "preview", "split", "source":
	default:
		s.DefaultMarkdownView = def.DefaultMarkdownView
	}
	switch s.DefaultHtmlView {
	case "preview", "source":
	default:
		s.DefaultHtmlView = def.DefaultHtmlView
	}
	switch s.DefaultPdfRenderer {
	case "pdfjs", "native":
	default:
		s.DefaultPdfRenderer = def.DefaultPdfRenderer
	}
	switch s.DefaultRexPathFormat {
	case "at", "relative", "absolute":
	default:
		s.DefaultRexPathFormat = def.DefaultRexPathFormat
	}
	s.ExcludedFiles = sanitizeExcludedFiles(s.ExcludedFiles)
	s.HiddenRemoteHosts = sanitizeStringSlice(s.HiddenRemoteHosts)
	return s
}

func sanitizeExcludedFiles(in []string) []string {
	out := []string{}
	seen := make(map[string]struct{}, len(in))
	for _, raw := range in {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func sanitizeStringSlice(in []string) []string {
	out := []string{}
	seen := make(map[string]struct{}, len(in))
	for _, raw := range in {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

type SettingsService struct {
	app      *application.App
	demo     *DemoBackend
	readOnly bool
	loaded   bool
	mu       sync.RWMutex
	settings AppSettings
}

func NewSettingsService() *SettingsService {
	return &SettingsService{
		settings: defaultAppSettings(),
	}
}

func (ss *SettingsService) setApp(app *application.App) {
	ss.app = app
}

func (ss *SettingsService) setDemo(demo *DemoBackend) {
	ss.mu.Lock()
	ss.demo = demo
	if demo != nil {
		ss.settings = demo.InitialSettings()
	}
	ss.mu.Unlock()
}

func (ss *SettingsService) setReadOnly(readOnly bool) {
	ss.mu.Lock()
	ss.readOnly = readOnly
	ss.mu.Unlock()
}

func (ss *SettingsService) ensureLoaded() {
	ss.mu.RLock()
	already := ss.loaded
	demo := ss.demo
	ss.mu.RUnlock()
	if already || demo != nil {
		return
	}
	ss.load()
}

func (ss *SettingsService) ServiceStartup(_ context.Context, _ application.ServiceOptions) error {
	ss.mu.RLock()
	demo := ss.demo
	ss.mu.RUnlock()
	if demo != nil {
		ss.mu.Lock()
		ss.settings = demo.InitialSettings()
		ss.loaded = true
		ss.mu.Unlock()
		return nil
	}
	ss.ensureLoaded()
	return nil
}

func (ss *SettingsService) GetSettings() AppSettings {
	ss.mu.RLock()
	s := ss.settings
	ss.mu.RUnlock()

	s.ExcludedFiles = append([]string{}, s.ExcludedFiles...)
	s.HiddenRemoteHosts = append([]string{}, s.HiddenRemoteHosts...)
	return s
}

func (ss *SettingsService) SaveSettings(next AppSettings) (AppSettings, error) {
	cleaned := sanitizeSettings(next)
	ss.mu.Lock()
	ss.settings = cleaned
	ss.mu.Unlock()

	if err := ss.persist(cleaned); err != nil {
		return cleaned, err
	}
	ss.mu.RLock()
	app := ss.app
	ss.mu.RUnlock()
	if app != nil {
		app.Event.Emit("settings:changed", cleaned)
	}
	return cleaned, nil
}

func (ss *SettingsService) ResetSettings() (AppSettings, error) {
	ss.mu.RLock()
	demo := ss.demo
	ss.mu.RUnlock()
	if demo != nil {
		return ss.SaveSettings(demo.InitialSettings())
	}
	def := defaultAppSettings()
	return ss.SaveSettings(def)
}

func appConfigDir() string {
	cfgDir, err := os.UserConfigDir()
	if err != nil || cfgDir == "" {
		return ""
	}
	return filepath.Join(cfgDir, "loupe")
}

func settingsFilePath() string {
	dir := appConfigDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "settings.json")
}

func applyLegacyThemeToSettings(s *AppSettings, rawTheme string) {
	t := strings.ToLower(strings.TrimSpace(rawTheme))
	switch {
	case t == "system":
		s.ColorScheme = "system"
		s.Theme = "system"
	case isValidLightThemeID(t):
		s.ColorScheme = "light"
		s.LightTheme = t
		s.Theme = t
	case isValidDarkThemeID(t):
		s.ColorScheme = "dark"
		s.DarkTheme = t
		s.Theme = t
	}
}

func unmarshalSettingsJSON(raw []byte) (AppSettings, error) {
	var rawMap map[string]json.RawMessage
	if err := json.Unmarshal(raw, &rawMap); err != nil {
		return defaultAppSettings(), err
	}

	merged := defaultAppSettings()
	if err := json.Unmarshal(raw, &merged); err != nil {
		return defaultAppSettings(), err
	}

	// Migrate legacy settings.json files that only persisted "theme" (before colorScheme/darkTheme/lightTheme).
	if _, hasScheme := rawMap["colorScheme"]; !hasScheme {
		if rawTheme, ok := rawMap["theme"]; ok && strings.TrimSpace(string(rawTheme)) != "null" {
			applyLegacyThemeToSettings(&merged, merged.Theme)
		}
	}

	// Preserve sensible defaults for existing settings.json files that predate "excludedFiles",
	// while respecting an explicit empty array [] when the user cleared all exclusions.
	if rawExcluded, ok := rawMap["excludedFiles"]; !ok || strings.TrimSpace(string(rawExcluded)) == "null" {
		merged.ExcludedFiles = defaultExcludedFiles()
	}

	// Default checkForUpdates to true for existing settings.json files that predate the field,
	// while respecting an explicit false value.
	if rawCheck, ok := rawMap["checkForUpdates"]; !ok || strings.TrimSpace(string(rawCheck)) == "null" {
		merged.CheckForUpdates = true
	}

	// Default useWebLinkRedirect to true for existing settings.json files that predate the field,
	// while respecting an explicit false value.
	if rawRedirect, ok := rawMap["useWebLinkRedirect"]; !ok || strings.TrimSpace(string(rawRedirect)) == "null" {
		merged.UseWebLinkRedirect = true
	}

	// Default restoreWorkspaceWindows to true for existing settings.json files that predate the field,
	// while respecting an explicit false value.
	if rawRestore, ok := rawMap["restoreWorkspaceWindows"]; !ok || strings.TrimSpace(string(rawRestore)) == "null" {
		merged.RestoreWorkspaceWindows = true
	}

	return sanitizeSettings(merged), nil
}

func (ss *SettingsService) load() {
	ss.mu.Lock()
	ss.loaded = true
	ss.mu.Unlock()
	p := settingsFilePath()
	if p == "" {
		return
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return
	}
	loaded, err := unmarshalSettingsJSON(raw)
	if err != nil {
		return
	}
	ss.mu.Lock()
	ss.settings = loaded
	ss.mu.Unlock()
}

func (ss *SettingsService) persist(s AppSettings) error {
	ss.mu.RLock()
	demo := ss.demo
	readOnly := ss.readOnly
	ss.mu.RUnlock()
	if demo != nil || readOnly {
		return nil
	}
	p := settingsFilePath()
	if p == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p, data, 0644)
}
