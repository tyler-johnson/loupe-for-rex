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
	Theme               string `json:"theme"`           // system | dark | light | catppuccin-mocha | tokyo-night | nord | gruvbox-dark | rose-pine | solarized-light
	SidebarPosition     string `json:"sidebarPosition"` // left | right
	SidebarOpen         bool   `json:"sidebarOpen"`
	SidebarWidth        int    `json:"sidebarWidth"`
	PinnedCollapsed     bool   `json:"pinnedCollapsed"`
	PinnedHeight        int    `json:"pinnedHeight"`
	UIScale             int    `json:"uiScale"`
	ShowHiddenByDefault bool   `json:"showHiddenByDefault"`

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
		SidebarPosition:           "left",
		SidebarOpen:               true,
		SidebarWidth:              290,
		PinnedCollapsed:           false,
		PinnedHeight:              190,
		UIScale:                   100,
		ShowHiddenByDefault:       false,
		MarkdownFontSize:          15,
		DefaultMarkdownView:       "preview",
		DefaultHtmlView:           "preview",
		DefaultPdfRenderer:        "pdfjs",
		ImageCheckerboard:         true,
		AutoReloadCleanFiles:      true,
		DefaultRexPathFormat:      "at",
		AppendTrailingSpaceOnSend: true,
		HiddenRemoteHosts:         []string{},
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
	switch s.Theme {
	case "system", "dark", "light", "catppuccin-mocha", "tokyo-night", "nord", "gruvbox-dark", "rose-pine", "solarized-light":
	default:
		s.Theme = def.Theme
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
	if s.UIScale < 80 || s.UIScale > 150 {
		s.UIScale = def.UIScale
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
	s.HiddenRemoteHosts = sanitizeStringSlice(s.HiddenRemoteHosts)
	return s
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

func (ss *SettingsService) ServiceStartup(_ context.Context, _ application.ServiceOptions) error {
	ss.load()
	return nil
}

func (ss *SettingsService) GetSettings() AppSettings {
	ss.mu.RLock()
	defer ss.mu.RUnlock()
	return ss.settings
}

func (ss *SettingsService) SaveSettings(next AppSettings) (AppSettings, error) {
	cleaned := sanitizeSettings(next)
	ss.mu.Lock()
	ss.settings = cleaned
	ss.mu.Unlock()

	if err := ss.persist(cleaned); err != nil {
		return cleaned, err
	}
	return cleaned, nil
}

func (ss *SettingsService) ResetSettings() (AppSettings, error) {
	def := defaultAppSettings()
	return ss.SaveSettings(def)
}

func settingsFilePath() string {
	cfgDir, err := os.UserConfigDir()
	if err != nil || cfgDir == "" {
		return ""
	}
	return filepath.Join(cfgDir, "loupe", "settings.json")
}

func (ss *SettingsService) load() {
	p := settingsFilePath()
	if p == "" {
		return
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return
	}
	merged := defaultAppSettings()
	if err := json.Unmarshal(raw, &merged); err != nil {
		return
	}
	ss.mu.Lock()
	ss.settings = sanitizeSettings(merged)
	ss.mu.Unlock()
}

func (ss *SettingsService) persist(s AppSettings) error {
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
