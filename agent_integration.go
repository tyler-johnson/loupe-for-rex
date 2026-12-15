package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

//go:embed skills/loupe/SKILL.md
var embeddedLoupeSkillMD string

const (
	loupeSessionHookMarker       = "loupe://open?block="
	loupeSessionHookScriptMarker = "loupe-session-start."
	loupeWebRedirectBaseURL      = "https://tyler-johnson.github.io/loupe-for-rex/open/"
)

type AgentIntegrationStatus struct {
	AgentsSkillInstalled bool   `json:"agentsSkillInstalled"`
	AgentsSkillOutdated  bool   `json:"agentsSkillOutdated"`
	AgentsSkillPath      string `json:"agentsSkillPath"`
	ClaudeSkillInstalled bool   `json:"claudeSkillInstalled"`
	ClaudeSkillOutdated  bool   `json:"claudeSkillOutdated"`
	ClaudeSkillPath      string `json:"claudeSkillPath"`
	ClaudeHookInstalled  bool   `json:"claudeHookInstalled"`
	ClaudeHookOutdated   bool   `json:"claudeHookOutdated"`
	ClaudeSettingsPath   string `json:"claudeSettingsPath"`
}

type AgentSnippets struct {
	SkillMarkdown        string `json:"skillMarkdown"`
	SessionContextPrompt string `json:"sessionContextPrompt"`
	ClaudeHookJson       string `json:"claudeHookJson"`
	RexOpenExample       string `json:"rexOpenExample"`
}

type AgentIntegrationService struct {
	homeDirFn         func() (string, error)
	claudeConfigDirFn func() string
	settings          *SettingsService
}

func NewAgentIntegrationService() *AgentIntegrationService {
	return &AgentIntegrationService{
		homeDirFn: os.UserHomeDir,
		claudeConfigDirFn: func() string {
			return os.Getenv("CLAUDE_CONFIG_DIR")
		},
	}
}

func (s *AgentIntegrationService) setSettings(settings *SettingsService) {
	s.settings = settings
}

func (s *AgentIntegrationService) useWebLinkRedirect() bool {
	if s == nil || s.settings == nil {
		return false
	}
	return s.settings.GetSettings().UseWebLinkRedirect
}

func newAgentIntegrationServiceWithHome(homeDir string) *AgentIntegrationService {
	return newAgentIntegrationServiceWithHomeAndClaudeDir(homeDir, "")
}

func newAgentIntegrationServiceWithHomeAndClaudeDir(homeDir, claudeConfigDir string) *AgentIntegrationService {
	return &AgentIntegrationService{
		homeDirFn: func() (string, error) {
			return homeDir, nil
		},
		claudeConfigDirFn: func() string {
			return claudeConfigDir
		},
	}
}

func (s *AgentIntegrationService) resolveHomeDir() (string, error) {
	fn := s.homeDirFn
	if fn == nil {
		fn = os.UserHomeDir
	}
	home, err := fn()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(home) == "" {
		return "", errors.New("unable to determine user home directory")
	}
	return home, nil
}

func (s *AgentIntegrationService) resolveDirs() (string, string, error) {
	home, err := s.resolveHomeDir()
	if err != nil {
		return "", "", err
	}
	var override string
	if s.claudeConfigDirFn != nil {
		override = s.claudeConfigDirFn()
	}
	return home, resolveClaudeConfigDir(home, override), nil
}

func (s *AgentIntegrationService) GetStatus() AgentIntegrationStatus {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, s.useWebLinkRedirect())
}

func (s *AgentIntegrationService) InstallSkill(target string) (AgentIntegrationStatus, error) {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	useWeb := s.useWebLinkRedirect()
	if err := installAgentSkillInDirsWithOptions(home, claudeDir, target, useWeb); err != nil {
		return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), nil
}

func (s *AgentIntegrationService) RemoveSkill(target string) (AgentIntegrationStatus, error) {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	useWeb := s.useWebLinkRedirect()
	if err := removeAgentSkillInDirs(home, claudeDir, target); err != nil {
		return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), nil
}

func (s *AgentIntegrationService) InstallClaudeSessionHook() (AgentIntegrationStatus, error) {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	useWeb := s.useWebLinkRedirect()
	if err := installClaudeSessionHookInDirWithOptions(claudeDir, useWeb); err != nil {
		return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), nil
}

func (s *AgentIntegrationService) RemoveClaudeSessionHook() (AgentIntegrationStatus, error) {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	useWeb := s.useWebLinkRedirect()
	if err := removeClaudeSessionHookInDir(claudeDir); err != nil {
		return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), nil
}

// SyncInstalled updates any already-installed skills and Claude SessionStart hook
// to match the current settings (e.g. after toggling UseWebLinkRedirect).
func (s *AgentIntegrationService) SyncInstalled() (AgentIntegrationStatus, error) {
	home, claudeDir, err := s.resolveDirs()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	useWeb := s.useWebLinkRedirect()
	st := getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb)
	if st.AgentsSkillInstalled {
		if err := installAgentSkillInDirsWithOptions(home, claudeDir, "agents", useWeb); err != nil {
			return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
		}
	}
	if st.ClaudeSkillInstalled {
		if err := installAgentSkillInDirsWithOptions(home, claudeDir, "claude", useWeb); err != nil {
			return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
		}
	}
	if st.ClaudeHookInstalled {
		if err := installClaudeSessionHookInDirWithOptions(claudeDir, useWeb); err != nil {
			return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), err
		}
	}
	return getAgentIntegrationStatusInDirsWithOptions(home, claudeDir, useWeb), nil
}

func (s *AgentIntegrationService) GetSnippets() AgentSnippets {
	_, claudeDir, err := s.resolveDirs()
	useWeb := s.useWebLinkRedirect()
	if err != nil {
		return buildAgentSnippetsInDirWithOptions("", useWeb)
	}
	return buildAgentSnippetsInDirWithOptions(claudeDir, useWeb)
}

func resolveClaudeConfigDir(homeDir, envOverride string) string {
	trimmed := strings.TrimSpace(envOverride)
	if trimmed != "" {
		if trimmed == "~" && strings.TrimSpace(homeDir) != "" {
			return filepath.Clean(homeDir)
		}
		if (strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, `~\`)) && strings.TrimSpace(homeDir) != "" {
			return filepath.Join(homeDir, trimmed[2:])
		}
		return filepath.Clean(trimmed)
	}
	if strings.TrimSpace(homeDir) == "" {
		return ""
	}
	return filepath.Join(homeDir, ".claude")
}

func agentsSkillPath(homeDir string) string {
	return filepath.Join(homeDir, ".agents", "skills", "loupe", "SKILL.md")
}

func claudeSkillPathInDir(claudeDir string) string {
	return filepath.Join(claudeDir, "skills", "loupe", "SKILL.md")
}

func claudeSkillPath(homeDir string) string {
	return claudeSkillPathInDir(resolveClaudeConfigDir(homeDir, ""))
}

func claudeSettingsPathInDir(claudeDir string) string {
	return filepath.Join(claudeDir, "settings.json")
}

func claudeSettingsPath(homeDir string) string {
	return claudeSettingsPathInDir(resolveClaudeConfigDir(homeDir, ""))
}

func loupeSessionHookScriptNameForOS(goos string) string {
	if goos == "windows" {
		return "loupe-session-start.ps1"
	}
	return "loupe-session-start.sh"
}

func claudeHookScriptPathForOSInDir(claudeDir, goos string) string {
	return filepath.Join(claudeDir, "hooks", loupeSessionHookScriptNameForOS(goos))
}

func claudeHookScriptPathForOS(homeDir, goos string) string {
	return claudeHookScriptPathForOSInDir(resolveClaudeConfigDir(homeDir, ""), goos)
}

func claudeHookScriptPathInDir(claudeDir string) string {
	return claudeHookScriptPathForOSInDir(claudeDir, runtime.GOOS)
}

func claudeHookScriptPath(homeDir string) string {
	return claudeHookScriptPathForOS(homeDir, runtime.GOOS)
}

func loupeSessionHookCommandForPath(scriptPath, goos string) string {
	if goos == "windows" {
		return fmt.Sprintf(`powershell -NoProfile -ExecutionPolicy Bypass -File "%s"`, scriptPath)
	}
	return fmt.Sprintf(`sh "%s"`, scriptPath)
}

func loupeSessionHookCommandForClaudeDir(claudeDir string) string {
	return loupeSessionHookCommandForPath(claudeHookScriptPathInDir(claudeDir), runtime.GOOS)
}

func loupeSessionHookCommandForHome(homeDir string) string {
	return loupeSessionHookCommandForClaudeDir(resolveClaudeConfigDir(homeDir, ""))
}

func loupeSessionHookScriptContentForOS(goos string) string {
	return loupeSessionHookScriptContentForOSWithOptions(goos, false)
}

func loupeSessionHookScriptContentForOSWithOptions(goos string, useWebRedirect bool) string {
	if goos == "windows" {
		// Keep .ps1 scripts strictly 7-bit ASCII: Windows PowerShell 5.1 decodes
		// BOM-less UTF-8 files as Windows-1252, where an em-dash (E2 80 94) turns
		// into a right double quote (0x94 -> U+201D) and prematurely terminates strings.
		if useWebRedirect {
			return strings.Join([]string{
				"# Managed by Loupe for Rex - reinstalling or updating overwrites this file.",
				"if ([string]::IsNullOrWhiteSpace($env:REX_BLOCK)) { exit 0 }",
				"$b = $env:REX_BLOCK",
				`$msg = "Loupe for Rex is active (Rex block $b). When asked to open a file or after creating a visual artifact, use the OS handler: powershell -NoProfile -Command ` + "`" + `"Start-Process 'loupe://open?block=$b&path=<rel-path>'` + "`" + `" (optional &line=N&mode=preview|split|source; add &client=<device-or-platform> such as &client=macos to target a specific machine; otherwise Loupe automatically opens on whichever device owns this Rex block). Whenever you mention or list workspace files or line numbers in your replies, print clickable ` + loupeWebRedirectBaseURL + `#block=$b&path=<rel-path> URLs (add &line=N, forward slashes, %20 for spaces; # fragment params stay local to the browser)."`,
				"Write-Output $msg",
			}, "\n") + "\n"
		}
		return strings.Join([]string{
			"# Managed by Loupe for Rex - reinstalling or updating overwrites this file.",
			"if ([string]::IsNullOrWhiteSpace($env:REX_BLOCK)) { exit 0 }",
			"$b = $env:REX_BLOCK",
			`$msg = "Loupe for Rex is active (Rex block $b). Whenever you mention or list workspace files or line numbers in your replies, format them as clickable loupe://open?block=$b&path=<rel-path> URLs (add &line=N for lines, use forward slashes, %20 for spaces). When asked to open a file or after creating a visual artifact (HTML/Markdown/PDF/media), open it directly in Loupe for Rex using: powershell -NoProfile -Command ` + "`" + `"Start-Process 'loupe://open?block=$b&path=<rel-path>'` + "`" + `" (optional &line=N&mode=preview|split|source; do NOT use rex open for loupe:// URLs)."`,
			"Write-Output $msg",
		}, "\n") + "\n"
	}
	if useWebRedirect {
		return strings.Join([]string{
			"#!/bin/sh",
			"# Managed by Loupe for Rex — reinstalling or updating overwrites this file.",
			`[ -n "$REX_BLOCK" ] || exit 0`,
			`if [ "$(uname -s)" = "Darwin" ]; then`,
			`  printf 'Loupe for Rex is active (Rex block %s). When asked to open a file or after creating a visual artifact, use the OS handler: open "loupe://open?block=%s&path=<rel-path>" (optional &line=N&mode=preview|split|source; add &client=<device-or-platform> such as &client=windows to target a specific machine — otherwise Loupe automatically opens on whichever device owns this Rex block). Whenever you mention or list workspace files or line numbers in your replies, print clickable ` + loupeWebRedirectBaseURL + `#block=%s&path=<rel-path> URLs (add &line=N, forward slashes, %%20 for spaces; # fragment params stay local to the browser).\n' "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK"`,
			`else`,
			`  printf 'Loupe for Rex is active (Rex block %s). On a local Linux desktop, prefer: xdg-open "loupe://open?block=%s&path=<rel-path>" (add &client=<device-or-platform> to target a specific machine). On a headless/remote Linux server without Loupe installed, use: rex open "` + loupeWebRedirectBaseURL + `#block=%s&path=<rel-path>" (add --client <device> to target a specific machine). Whenever you mention or list workspace files or line numbers in your replies, print clickable ` + loupeWebRedirectBaseURL + `#block=%s&path=<rel-path> URLs (add &line=N, forward slashes, %%20 for spaces; # fragment params stay local to the browser).\n' "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK"`,
			`fi`,
		}, "\n") + "\n"
	}
	return strings.Join([]string{
		"#!/bin/sh",
		"# Managed by Loupe for Rex — reinstalling or updating overwrites this file.",
		`[ -n "$REX_BLOCK" ] || exit 0`,
		`if [ "$(uname -s)" = "Darwin" ]; then`,
		`  printf 'Loupe for Rex is active (Rex block %s). Whenever you mention or list workspace files or line numbers in your replies, format them as clickable loupe://open?block=%s&path=<rel-path> URLs (add &line=N for lines, use forward slashes, %%20 for spaces). When asked to open a file or after creating a visual artifact (HTML/Markdown/PDF/media), open it directly in Loupe for Rex using: open "loupe://open?block=%s&path=<rel-path>" (optional &line=N&mode=preview|split|source; do NOT use rex open for loupe:// URLs).\n' "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK"`,
		`else`,
		`  printf 'Loupe for Rex is active (Rex block %s). Whenever you mention or list workspace files or line numbers in your replies, format them as clickable loupe://open?block=%s&path=<rel-path> URLs (add &line=N for lines, use forward slashes, %%20 for spaces). When asked to open a file or after creating a visual artifact (HTML/Markdown/PDF/media), open it directly in Loupe for Rex using: xdg-open "loupe://open?block=%s&path=<rel-path>" (optional &line=N&mode=preview|split|source; do NOT use rex open for loupe:// URLs).\n' "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK"`,
		`fi`,
	}, "\n") + "\n"
}

func loupeSessionHookScriptContent() string {
	return loupeSessionHookScriptContentForOSWithOptions(runtime.GOOS, false)
}

func loupeSessionHookScriptContentWithOptions(useWebRedirect bool) string {
	return loupeSessionHookScriptContentForOSWithOptions(runtime.GOOS, useWebRedirect)
}

func loupeSessionHookScriptPerm() os.FileMode {
	if runtime.GOOS == "windows" {
		return 0644
	}
	return 0755
}

func skillMarkdownContent() string {
	return skillMarkdownContentWithOptions(false)
}

func skillMarkdownContentWithOptions(useWebRedirect bool) string {
	lf := strings.ReplaceAll(embeddedLoupeSkillMD, "\r\n", "\n")
	lf = strings.ReplaceAll(lf, "\r", "\n")
	base := strings.TrimRight(lf, "\n")
	if !useWebRedirect {
		return base + "\n"
	}
	webSection := strings.Join([]string{
		"",
		"## Cross-Machine Routing & Universal HTTPS Links",
		"",
		"Loupe's static HTTPS link redirector (`" + loupeWebRedirectBaseURL + "`) is enabled. All parameters stay in the `#` fragment and are never sent over the network:",
		"",
		"- **Automatic device routing (on desktop hosts with Loupe installed):** Keep using the OS `loupe://open?block=$REX_BLOCK&path=<rel-path>` handler. Loupe checks which Rex client currently owns `$REX_BLOCK`: if you are on this machine, it opens natively with no browser tab; if you switched to another device (e.g. your Mac), Loupe automatically forwards it via `rex open` to that device.",
		"- **Open on a specific machine:** Add `&client=<label-or-platform>` (e.g. `&client=macos`, `&client=windows`, or `&client=MacBook-Pro`) to any `loupe://` URL when the user asks to open on a particular device (or configure it in instructions).",
		"- **Headless / remote server (no local Loupe installed):** Open on the active Rex client (or a specific `--client`) via `rex open`:",
		"  ```bash",
		`  rex open "` + loupeWebRedirectBaseURL + `#block=$REX_BLOCK&path=<rel-path>"`,
		`  rex open --client MacBook-Pro "` + loupeWebRedirectBaseURL + `#block=$REX_BLOCK&path=<rel-path>"`,
		"  ```",
		"- **Clickable links in replies (works in every terminal, even outside Rex):** Prefer printing HTTPS redirect links:",
		"  ```text",
		"  " + loupeWebRedirectBaseURL + "#block=$REX_BLOCK&path=src/app.ts&line=42",
		"  ```",
	}, "\n")
	return base + "\n" + webSection + "\n"
}

func normalizeSkillContent(s string) string {
	lf := strings.ReplaceAll(s, "\r\n", "\n")
	lf = strings.ReplaceAll(lf, "\r", "\n")
	return strings.TrimSpace(lf)
}

func isSkillFileOutdated(path string) bool {
	return isSkillFileOutdatedWithOptions(path, false)
}

func isSkillFileOutdatedWithOptions(path string, useWebRedirect bool) bool {
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return normalizeSkillContent(string(raw)) != normalizeSkillContent(skillMarkdownContentWithOptions(useWebRedirect))
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func getAgentIntegrationStatusInHome(homeDir string) AgentIntegrationStatus {
	return getAgentIntegrationStatusInDirs(homeDir, resolveClaudeConfigDir(homeDir, ""))
}

func getAgentIntegrationStatusInDirs(homeDir, claudeDir string) AgentIntegrationStatus {
	return getAgentIntegrationStatusInDirsWithOptions(homeDir, claudeDir, false)
}

func getAgentIntegrationStatusInDirsWithOptions(homeDir, claudeDir string, useWebRedirect bool) AgentIntegrationStatus {
	agentsPath := agentsSkillPath(homeDir)
	claudePath := claudeSkillPathInDir(claudeDir)
	settingsPath := claudeSettingsPathInDir(claudeDir)

	agentsInstalled := fileExists(agentsPath)
	claudeInstalled := fileExists(claudePath)
	hookInstalled, hookOutdated := inspectLoupeSessionHookInDirWithOptions(claudeDir, useWebRedirect)

	return AgentIntegrationStatus{
		AgentsSkillInstalled: agentsInstalled,
		AgentsSkillOutdated:  agentsInstalled && isSkillFileOutdatedWithOptions(agentsPath, useWebRedirect),
		AgentsSkillPath:      agentsPath,
		ClaudeSkillInstalled: claudeInstalled,
		ClaudeSkillOutdated:  claudeInstalled && isSkillFileOutdatedWithOptions(claudePath, useWebRedirect),
		ClaudeSkillPath:      claudePath,
		ClaudeHookInstalled:  hookInstalled,
		ClaudeHookOutdated:   hookInstalled && hookOutdated,
		ClaudeSettingsPath:   settingsPath,
	}
}

func resolveSkillTargetPaths(homeDir, target string) ([]string, error) {
	return resolveSkillTargetPathsInDirs(homeDir, resolveClaudeConfigDir(homeDir, ""), target)
}

func resolveSkillTargetPathsInDirs(homeDir, claudeDir, target string) ([]string, error) {
	switch strings.ToLower(strings.TrimSpace(target)) {
	case "agents",
		"codex", "openai-codex", "openai_codex", "openai",
		"opencode", "open-code", "open_code", "opencode-ai",
		"pi", "pi-coding-agent", "pi_coding_agent", "pi-agent",
		"gemini", "gemini-cli", "gemini_cli",
		"copilot", "copilot-cli", "copilot_cli", "github-copilot", "github_copilot", "gh-copilot",
		"antigravity", "agy", "antigravity-cli", "antigravity_cli":
		return []string{agentsSkillPath(homeDir)}, nil
	case "claude", "claude-code", "claude_code":
		return []string{claudeSkillPathInDir(claudeDir)}, nil
	case "all":
		return []string{agentsSkillPath(homeDir), claudeSkillPathInDir(claudeDir)}, nil
	default:
		return nil, fmt.Errorf("unsupported skill target %q (expected claude, codex, opencode, pi, gemini, copilot, antigravity, agents, or all)", target)
	}
}

func installAgentSkillInHome(homeDir, target string) error {
	return installAgentSkillInDirs(homeDir, resolveClaudeConfigDir(homeDir, ""), target)
}

func installAgentSkillInDirs(homeDir, claudeDir, target string) error {
	return installAgentSkillInDirsWithOptions(homeDir, claudeDir, target, false)
}

func installAgentSkillInDirsWithOptions(homeDir, claudeDir, target string, useWebRedirect bool) error {
	paths, err := resolveSkillTargetPathsInDirs(homeDir, claudeDir, target)
	if err != nil {
		return err
	}
	content := []byte(skillMarkdownContentWithOptions(useWebRedirect))
	for _, p := range paths {
		if err := atomicWriteFile(p, content, 0644); err != nil {
			return err
		}
	}
	return nil
}

func removeAgentSkillInHome(homeDir, target string) error {
	return removeAgentSkillInDirs(homeDir, resolveClaudeConfigDir(homeDir, ""), target)
}

func removeAgentSkillInDirs(homeDir, claudeDir, target string) error {
	paths, err := resolveSkillTargetPathsInDirs(homeDir, claudeDir, target)
	if err != nil {
		return err
	}
	for _, p := range paths {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return err
		}
		// Remove the loupe skill directory only if it is now empty.
		_ = os.Remove(filepath.Dir(p))
	}
	return nil
}

func atomicWriteFile(targetPath string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".loupe-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		// Best-effort on platforms where Chmod on open temp file may differ.
		_ = err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func newLoupeSessionHookEntry(command string) map[string]any {
	return map[string]any{
		"hooks": []any{
			map[string]any{
				"type":    "command",
				"command": command,
			},
		},
	}
}

func isLoupeHookMap(m map[string]any) bool {
	if m == nil {
		return false
	}
	cmd, ok := m["command"].(string)
	return ok && (strings.Contains(cmd, loupeSessionHookMarker) || strings.Contains(cmd, loupeSessionHookScriptMarker))
}

func inspectLoupeSessionHook(root map[string]any, expectedCommand string) (installed bool, outdated bool) {
	if root == nil {
		return false, false
	}
	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		return false, false
	}
	entries, ok := hooksMap["SessionStart"].([]any)
	if !ok {
		return false, false
	}
	for _, rawEntry := range entries {
		entryMap, ok := rawEntry.(map[string]any)
		if !ok || entryMap == nil {
			continue
		}
		if isLoupeHookMap(entryMap) {
			installed = true
			if cmd, _ := entryMap["command"].(string); expectedCommand != "" && cmd != expectedCommand {
				outdated = true
			}
		}
		if nested, ok := entryMap["hooks"].([]any); ok {
			for _, rawHook := range nested {
				if hookMap, ok := rawHook.(map[string]any); ok && isLoupeHookMap(hookMap) {
					installed = true
					if cmd, _ := hookMap["command"].(string); expectedCommand != "" && cmd != expectedCommand {
						outdated = true
					}
				}
			}
		}
	}
	return installed, outdated
}

func hasLoupeSessionHook(root map[string]any) bool {
	installed, _ := inspectLoupeSessionHook(root, "")
	return installed
}

func isHookScriptOutdatedInDir(claudeDir string) bool {
	return isHookScriptOutdatedInDirWithOptions(claudeDir, false)
}

func isHookScriptOutdatedInDirWithOptions(claudeDir string, useWebRedirect bool) bool {
	raw, err := os.ReadFile(claudeHookScriptPathInDir(claudeDir))
	if err != nil {
		return true
	}
	return normalizeSkillContent(string(raw)) != normalizeSkillContent(loupeSessionHookScriptContentWithOptions(useWebRedirect))
}

func isHookScriptOutdatedInHome(homeDir string) bool {
	return isHookScriptOutdatedInDir(resolveClaudeConfigDir(homeDir, ""))
}

func inspectLoupeSessionHookInDir(claudeDir string) (installed bool, outdated bool) {
	return inspectLoupeSessionHookInDirWithOptions(claudeDir, false)
}

func inspectLoupeSessionHookInDirWithOptions(claudeDir string, useWebRedirect bool) (installed bool, outdated bool) {
	settingsPath := claudeSettingsPathInDir(claudeDir)
	raw, err := os.ReadFile(settingsPath)
	if err != nil {
		return false, false
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return false, false
	}
	var root map[string]any
	if err := json.Unmarshal(trimmed, &root); err != nil {
		return false, false
	}
	installed, outdated = inspectLoupeSessionHook(root, loupeSessionHookCommandForClaudeDir(claudeDir))
	if !installed {
		return false, false
	}
	if !outdated && isHookScriptOutdatedInDirWithOptions(claudeDir, useWebRedirect) {
		outdated = true
	}
	return installed, outdated
}

func inspectLoupeSessionHookInHome(homeDir string) (installed bool, outdated bool) {
	return inspectLoupeSessionHookInDir(resolveClaudeConfigDir(homeDir, ""))
}

func readJSONObjectFile(path string) (map[string]any, bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]any{}, false, nil
		}
		return nil, false, err
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return map[string]any{}, true, nil
	}
	var root map[string]any
	if err := json.Unmarshal(trimmed, &root); err != nil {
		return nil, true, fmt.Errorf("failed to parse %s: %w", path, err)
	}
	if root == nil {
		root = map[string]any{}
	}
	return root, true, nil
}

func marshalIndentedJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func installClaudeSessionHookInHome(homeDir string) error {
	return installClaudeSessionHookInDir(resolveClaudeConfigDir(homeDir, ""))
}

func installClaudeSessionHookInDir(claudeDir string) error {
	return installClaudeSessionHookInDirWithOptions(claudeDir, false)
}

func installClaudeSessionHookInDirWithOptions(claudeDir string, useWebRedirect bool) error {
	scriptPath := claudeHookScriptPathInDir(claudeDir)
	if err := atomicWriteFile(scriptPath, []byte(loupeSessionHookScriptContentWithOptions(useWebRedirect)), loupeSessionHookScriptPerm()); err != nil {
		return err
	}

	hookCommand := loupeSessionHookCommandForPath(scriptPath, runtime.GOOS)
	settingsPath := claudeSettingsPathInDir(claudeDir)
	root, _, err := readJSONObjectFile(settingsPath)
	if err != nil {
		return err
	}

	var hooksMap map[string]any
	if existingHooks, exists := root["hooks"]; exists && existingHooks != nil {
		m, ok := existingHooks.(map[string]any)
		if !ok {
			return fmt.Errorf("unexpected \"hooks\" type in %s", settingsPath)
		}
		hooksMap = m
	} else {
		hooksMap = map[string]any{}
		root["hooks"] = hooksMap
	}

	var sessionStart []any
	if existingSS, exists := hooksMap["SessionStart"]; exists && existingSS != nil {
		arr, ok := existingSS.([]any)
		if !ok {
			return fmt.Errorf("unexpected \"hooks.SessionStart\" type in %s", settingsPath)
		}
		sessionStart = arr
	}

	// Idempotent install: update command in-place if Loupe's hook already exists, otherwise append.
	updated := false
	for _, rawEntry := range sessionStart {
		entryMap, ok := rawEntry.(map[string]any)
		if !ok || entryMap == nil {
			continue
		}
		if isLoupeHookMap(entryMap) {
			entryMap["command"] = hookCommand
			updated = true
		}
		if nested, ok := entryMap["hooks"].([]any); ok {
			for _, rawHook := range nested {
				if hookMap, ok := rawHook.(map[string]any); ok && isLoupeHookMap(hookMap) {
					hookMap["command"] = hookCommand
					updated = true
				}
			}
		}
	}
	if !updated {
		sessionStart = append(sessionStart, newLoupeSessionHookEntry(hookCommand))
	}
	hooksMap["SessionStart"] = sessionStart

	out, err := marshalIndentedJSON(root)
	if err != nil {
		return err
	}
	return atomicWriteFile(settingsPath, out, 0644)
}

func removeLoupeSessionHook(root map[string]any) bool {
	if root == nil {
		return false
	}
	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		return false
	}
	entries, ok := hooksMap["SessionStart"].([]any)
	if !ok {
		return false
	}

	changed := false
	keptEntries := make([]any, 0, len(entries))
	for _, rawEntry := range entries {
		entryMap, ok := rawEntry.(map[string]any)
		if !ok || entryMap == nil {
			keptEntries = append(keptEntries, rawEntry)
			continue
		}
		if isLoupeHookMap(entryMap) {
			changed = true
			continue
		}
		if nested, ok := entryMap["hooks"].([]any); ok {
			keptNested := make([]any, 0, len(nested))
			entryChanged := false
			for _, rawHook := range nested {
				if hookMap, ok := rawHook.(map[string]any); ok && isLoupeHookMap(hookMap) {
					entryChanged = true
					continue
				}
				keptNested = append(keptNested, rawHook)
			}
			if entryChanged {
				changed = true
				if len(keptNested) == 0 {
					continue
				}
				entryMap["hooks"] = keptNested
			}
		}
		keptEntries = append(keptEntries, entryMap)
	}

	if !changed {
		return false
	}

	if len(keptEntries) == 0 {
		delete(hooksMap, "SessionStart")
		if len(hooksMap) == 0 {
			delete(root, "hooks")
		}
	} else {
		hooksMap["SessionStart"] = keptEntries
	}
	return true
}

func removeManagedHookScriptsInDir(claudeDir string) error {
	for _, goos := range []string{"windows", "unix"} {
		scriptPath := claudeHookScriptPathForOSInDir(claudeDir, goos)
		if err := os.Remove(scriptPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func removeManagedHookScriptsInHome(homeDir string) error {
	return removeManagedHookScriptsInDir(resolveClaudeConfigDir(homeDir, ""))
}

func removeClaudeSessionHookInHome(homeDir string) error {
	return removeClaudeSessionHookInDir(resolveClaudeConfigDir(homeDir, ""))
}

func removeClaudeSessionHookInDir(claudeDir string) error {
	settingsPath := claudeSettingsPathInDir(claudeDir)
	root, exists, err := readJSONObjectFile(settingsPath)
	if err != nil {
		return err
	}
	if exists && removeLoupeSessionHook(root) {
		out, err := marshalIndentedJSON(root)
		if err != nil {
			return err
		}
		if err := atomicWriteFile(settingsPath, out, 0644); err != nil {
			return err
		}
	}
	return removeManagedHookScriptsInDir(claudeDir)
}

func exampleHookCommandForSnippetInDir(claudeDir, goos string) string {
	var scriptPath string
	if strings.TrimSpace(claudeDir) != "" {
		scriptPath = claudeHookScriptPathForOSInDir(claudeDir, goos)
	} else if goos == "windows" {
		scriptPath = `%USERPROFILE%\.claude\hooks\loupe-session-start.ps1`
	} else {
		scriptPath = `$HOME/.claude/hooks/loupe-session-start.sh`
	}
	return loupeSessionHookCommandForPath(scriptPath, goos)
}

func buildAgentSnippets(homeDir string) AgentSnippets {
	return buildAgentSnippetsInDir(resolveClaudeConfigDir(homeDir, ""))
}

func loupeOpenExampleForOS(goos string) string {
	switch goos {
	case "windows":
		return `Start-Process "loupe://open?block=$env:REX_BLOCK&path=report.html&line=42"`
	case "darwin":
		return `open "loupe://open?block=$REX_BLOCK&path=report.html&line=42"`
	default:
		return `xdg-open "loupe://open?block=$REX_BLOCK&path=report.html&line=42"`
	}
}

func buildAgentSnippetsInDir(claudeDir string) AgentSnippets {
	return buildAgentSnippetsInDirWithOptions(claudeDir, false)
}

func buildAgentSnippetsInDirWithOptions(claudeDir string, useWebRedirect bool) AgentSnippets {
	hookObj := map[string]any{
		"hooks": map[string]any{
			"SessionStart": []any{
				newLoupeSessionHookEntry(exampleHookCommandForSnippetInDir(claudeDir, runtime.GOOS)),
			},
		},
	}
	hookJSON, _ := marshalIndentedJSON(hookObj)

	var promptLines []string
	if useWebRedirect {
		promptLines = []string{
			`When working inside Rex ($REX_BLOCK set), open generated visual artifacts via the OS ` + "`loupe://`" + ` handler (` + "`open \"loupe://open?block=$REX_BLOCK&path=<path>\"`" + ` on macOS, ` + "`powershell -NoProfile -Command \"Start-Process 'loupe://open?block=$REX_BLOCK&path=<path>'\"`" + ` on Windows, or ` + "`xdg-open \"loupe://open?block=$REX_BLOCK&path=<path>\"`" + ` on Linux). Loupe opens natively on the local machine when you're at it and automatically routes via ` + "`rex open`" + ` if a remote Rex client owns ` + "`$REX_BLOCK`" + ` (add ` + "`&client=<device-or-platform>`" + ` to target a specific machine).`,
			`On a headless/remote Rex host without Loupe installed, run ` + "`rex open \"" + loupeWebRedirectBaseURL + "#block=$REX_BLOCK&path=<path>\"`" + ` (optionally with ` + "`--client <device>`" + `).`,
			`When listing files or referencing code inline, print clickable ` + "`" + loupeWebRedirectBaseURL + "#block=$REX_BLOCK&path=<path>&line=N`" + ` URLs (forward slashes, ` + "`%20`" + ` for spaces; ` + "`#`" + ` fragment parameters stay local to the browser).`,
		}
	} else {
		promptLines = []string{
			`When working inside Rex ($REX_BLOCK set), open generated visual artifacts (HTML, Markdown, PDF, images, media) directly in Loupe for Rex via the OS URL handler (` + "`open \"loupe://open?block=$REX_BLOCK&path=<path>\"`" + ` on macOS, ` + "`powershell -NoProfile -Command \"Start-Process 'loupe://open?block=$REX_BLOCK&path=<path>'\"`" + ` on Windows, or ` + "`xdg-open \"loupe://open?block=$REX_BLOCK&path=<path>\"`" + ` on Linux; optional ` + "`&line=N&mode=preview|split|source`" + `; do not use ` + "`rex open`" + ` for ` + "`loupe://`" + ` URLs).`,
			`When listing multiple files or referencing code inline, print clickable ` + "`loupe://open?block=$REX_BLOCK&path=<path>&line=N`" + ` URLs (forward slashes, ` + "`%20`" + ` for spaces).`,
		}
	}

	openExample := loupeOpenExampleForOS(runtime.GOOS)
	if useWebRedirect {
		openExample = openExample + "\n# From a remote Rex host (cross-machine):\nrex open \"" + loupeWebRedirectBaseURL + "#block=$REX_BLOCK&path=report.html&line=42\""
	}

	return AgentSnippets{
		SkillMarkdown:        skillMarkdownContentWithOptions(useWebRedirect),
		SessionContextPrompt: strings.Join(promptLines, "\n"),
		ClaudeHookJson:       strings.TrimRight(string(hookJSON), "\r\n"),
		RexOpenExample:       openExample,
	}
}

func loadSavedUseWebLinkRedirect() bool {
	p := settingsFilePath()
	if p == "" {
		return true
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return true
	}
	loaded, err := unmarshalSettingsJSON(raw)
	if err != nil {
		return true
	}
	return loaded.UseWebLinkRedirect
}

func handleSkillCLI(args []string) int {
	home, err := os.UserHomeDir()
	if err != nil {
		fmt.Fprintf(os.Stderr, "loupe skill: failed to resolve home directory: %v\n", err)
		return 1
	}
	return runSkillCLICommandWithOptions(args, home, os.Getenv("CLAUDE_CONFIG_DIR"), loadSavedUseWebLinkRedirect(), os.Stdout, os.Stderr)
}

func runSkillCLICommand(args []string, homeDir string, stdout, stderr io.Writer) int {
	return runSkillCLICommandWithOptions(args, homeDir, "", false, stdout, stderr)
}

func runSkillCLICommandWithClaudeDir(args []string, homeDir, claudeConfigDirEnv string, stdout, stderr io.Writer) int {
	return runSkillCLICommandWithOptions(args, homeDir, claudeConfigDirEnv, false, stdout, stderr)
}

func parseSkillTargetFlags(args []string) (target string, showHelp bool, err error) {
	for i := 0; i < len(args); i++ {
		arg := strings.TrimSpace(args[i])
		if arg == "" {
			continue
		}
		switch {
		case arg == "-h" || arg == "--help" || arg == "help":
			return "", true, nil
		case arg == "--target" || arg == "--agent":
			if i+1 >= len(args) || strings.TrimSpace(args[i+1]) == "" {
				return "", false, fmt.Errorf("missing value for %s", arg)
			}
			target = strings.TrimSpace(args[i+1])
			i++
		case strings.HasPrefix(arg, "--target="):
			val := strings.TrimSpace(strings.TrimPrefix(arg, "--target="))
			if val == "" {
				return "", false, errors.New("missing value for --target")
			}
			target = val
		case strings.HasPrefix(arg, "--agent="):
			val := strings.TrimSpace(strings.TrimPrefix(arg, "--agent="))
			if val == "" {
				return "", false, errors.New("missing value for --agent")
			}
			target = val
		default:
			return "", false, fmt.Errorf("unknown argument %q", arg)
		}
	}
	return target, false, nil
}

func runSkillCLICommandWithOptions(args []string, homeDir, claudeConfigDirEnv string, useWebRedirect bool, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		printSkillCLIUsage(stdout)
		return 0
	}

	claudeDir := resolveClaudeConfigDir(homeDir, claudeConfigDirEnv)

	switch strings.ToLower(strings.TrimSpace(args[0])) {
	case "setup":
		target, showHelp, err := parseSkillTargetFlags(args[1:])
		if showHelp {
			printSkillCLIUsage(stdout)
			return 0
		}
		if err != nil {
			fmt.Fprintf(stderr, "loupe skill setup: %v\n\n", err)
			printSkillCLIUsage(stderr)
			return 2
		}

		var installed []string
		if target != "" {
			paths, err := resolveSkillTargetPathsInDirs(homeDir, claudeDir, target)
			if err != nil {
				fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
				return 1
			}
			if err := installAgentSkillInDirsWithOptions(homeDir, claudeDir, target, useWebRedirect); err != nil {
				fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
				return 1
			}
			installed = paths
		} else {
			if err := installAgentSkillInDirsWithOptions(homeDir, claudeDir, "agents", useWebRedirect); err != nil {
				fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
				return 1
			}
			installed = append(installed, agentsSkillPath(homeDir))
			if dirExists(claudeDir) {
				if err := installAgentSkillInDirsWithOptions(homeDir, claudeDir, "claude", useWebRedirect); err != nil {
					fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
					return 1
				}
				installed = append(installed, claudeSkillPathInDir(claudeDir))
			}
		}
		for _, p := range installed {
			fmt.Fprintf(stdout, "Installed Loupe for Rex skill: %s\n", p)
		}
		return 0

	case "status":
		st := getAgentIntegrationStatusInDirsWithOptions(homeDir, claudeDir, useWebRedirect)
		fmt.Fprintf(stdout, "Agent Skill (%s): %s\n", st.AgentsSkillPath, formatSkillStatusLabel(st.AgentsSkillInstalled, st.AgentsSkillOutdated))
		fmt.Fprintf(stdout, "Claude Code Skill (%s): %s\n", st.ClaudeSkillPath, formatSkillStatusLabel(st.ClaudeSkillInstalled, st.ClaudeSkillOutdated))
		fmt.Fprintf(stdout, "Claude Code SessionStart Hook (%s): %s\n", st.ClaudeSettingsPath, formatSkillStatusLabel(st.ClaudeHookInstalled, st.ClaudeHookOutdated))
		return 0

	case "remove":
		target, showHelp, err := parseSkillTargetFlags(args[1:])
		if showHelp {
			printSkillCLIUsage(stdout)
			return 0
		}
		if err != nil {
			fmt.Fprintf(stderr, "loupe skill remove: %v\n\n", err)
			printSkillCLIUsage(stderr)
			return 2
		}
		effectiveTarget := target
		if effectiveTarget == "" {
			effectiveTarget = "all"
		}
		paths, err := resolveSkillTargetPathsInDirs(homeDir, claudeDir, effectiveTarget)
		if err != nil {
			fmt.Fprintf(stderr, "loupe skill remove: %v\n", err)
			return 1
		}
		existedBefore := make([]string, 0, len(paths))
		for _, p := range paths {
			if fileExists(p) {
				existedBefore = append(existedBefore, p)
			}
		}
		if err := removeAgentSkillInDirs(homeDir, claudeDir, effectiveTarget); err != nil {
			fmt.Fprintf(stderr, "loupe skill remove: %v\n", err)
			return 1
		}
		if len(existedBefore) == 0 {
			fmt.Fprintln(stdout, "No Loupe for Rex skills were installed.")
		} else {
			for _, p := range existedBefore {
				fmt.Fprintf(stdout, "Removed Loupe for Rex skill: %s\n", p)
			}
		}
		return 0

	case "print":
		fmt.Fprint(stdout, skillMarkdownContentWithOptions(useWebRedirect))
		return 0

	case "-h", "--help", "help":
		printSkillCLIUsage(stdout)
		return 0

	default:
		fmt.Fprintf(stderr, "loupe skill: unknown subcommand %q\n\n", args[0])
		printSkillCLIUsage(stderr)
		return 2
	}
}

func formatSkillStatusLabel(installed, outdated bool) string {
	if !installed {
		return "Not Installed"
	}
	if outdated {
		return "Update Available"
	}
	return "Installed"
}

func printSkillCLIUsage(w io.Writer) {
	fmt.Fprintln(w, "Usage: loupe skill <setup|status|remove|print> [--target <agent>]")
	fmt.Fprintln(w, "")
	fmt.Fprintln(w, "  setup   Install ~/.agents/skills/loupe/SKILL.md (and Claude skill if Claude config dir exists)")
	fmt.Fprintln(w, "  status  Show installation and update status for Loupe for Rex skills and hooks")
	fmt.Fprintln(w, "  remove  Remove installed Loupe for Rex agent skills")
	fmt.Fprintln(w, "  print   Print the embedded Loupe for Rex SKILL.md to stdout")
	fmt.Fprintln(w, "")
	fmt.Fprintln(w, "Options for setup/remove:")
	fmt.Fprintln(w, "  --target, --agent <name>  Target agent: claude, codex, opencode, pi, gemini, copilot, antigravity, agents, or all")
}
