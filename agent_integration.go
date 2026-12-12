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
	homeDirFn func() (string, error)
}

func NewAgentIntegrationService() *AgentIntegrationService {
	return &AgentIntegrationService{
		homeDirFn: os.UserHomeDir,
	}
}

func newAgentIntegrationServiceWithHome(homeDir string) *AgentIntegrationService {
	return &AgentIntegrationService{
		homeDirFn: func() (string, error) {
			return homeDir, nil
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

func (s *AgentIntegrationService) GetStatus() AgentIntegrationStatus {
	home, err := s.resolveHomeDir()
	if err != nil {
		return AgentIntegrationStatus{}
	}
	return getAgentIntegrationStatusInHome(home)
}

func (s *AgentIntegrationService) InstallSkill(target string) (AgentIntegrationStatus, error) {
	home, err := s.resolveHomeDir()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	if err := installAgentSkillInHome(home, target); err != nil {
		return getAgentIntegrationStatusInHome(home), err
	}
	return getAgentIntegrationStatusInHome(home), nil
}

func (s *AgentIntegrationService) RemoveSkill(target string) (AgentIntegrationStatus, error) {
	home, err := s.resolveHomeDir()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	if err := removeAgentSkillInHome(home, target); err != nil {
		return getAgentIntegrationStatusInHome(home), err
	}
	return getAgentIntegrationStatusInHome(home), nil
}

func (s *AgentIntegrationService) InstallClaudeSessionHook() (AgentIntegrationStatus, error) {
	home, err := s.resolveHomeDir()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	if err := installClaudeSessionHookInHome(home); err != nil {
		return getAgentIntegrationStatusInHome(home), err
	}
	return getAgentIntegrationStatusInHome(home), nil
}

func (s *AgentIntegrationService) RemoveClaudeSessionHook() (AgentIntegrationStatus, error) {
	home, err := s.resolveHomeDir()
	if err != nil {
		return AgentIntegrationStatus{}, err
	}
	if err := removeClaudeSessionHookInHome(home); err != nil {
		return getAgentIntegrationStatusInHome(home), err
	}
	return getAgentIntegrationStatusInHome(home), nil
}

func (s *AgentIntegrationService) GetSnippets() AgentSnippets {
	home, err := s.resolveHomeDir()
	if err != nil {
		return buildAgentSnippets("")
	}
	return buildAgentSnippets(home)
}

func agentsSkillPath(homeDir string) string {
	return filepath.Join(homeDir, ".agents", "skills", "loupe", "SKILL.md")
}

func claudeSkillPath(homeDir string) string {
	return filepath.Join(homeDir, ".claude", "skills", "loupe", "SKILL.md")
}

func claudeSettingsPath(homeDir string) string {
	return filepath.Join(homeDir, ".claude", "settings.json")
}

func loupeSessionHookScriptNameForOS(goos string) string {
	if goos == "windows" {
		return "loupe-session-start.ps1"
	}
	return "loupe-session-start.sh"
}

func claudeHookScriptPathForOS(homeDir, goos string) string {
	return filepath.Join(homeDir, ".claude", "hooks", loupeSessionHookScriptNameForOS(goos))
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

func loupeSessionHookCommandForHome(homeDir string) string {
	return loupeSessionHookCommandForPath(claudeHookScriptPath(homeDir), runtime.GOOS)
}

func loupeSessionHookScriptContentForOS(goos string) string {
	if goos == "windows" {
		return strings.Join([]string{
			"# Managed by Loupe for Rex — reinstalling or updating overwrites this file.",
			"if ([string]::IsNullOrWhiteSpace($env:REX_BLOCK)) { exit 0 }",
			"$b = $env:REX_BLOCK",
			`$msg = "Loupe for Rex is active (Rex block $b). Whenever you mention or list workspace files or line numbers in your replies, format them as clickable loupe://open?block=$b&path=<rel-path> URLs (add &line=N for lines, use forward slashes, %20 for spaces). When asked to open a file or after creating a visual artifact (HTML/Markdown/PDF/media), open it directly with: rex open ` + "`" + `"loupe://open?block=$b&path=<rel-path>` + "`" + `" (optional &line=N&mode=preview|split|source)."`,
			"Write-Output $msg",
		}, "\n") + "\n"
	}
	return strings.Join([]string{
		"#!/bin/sh",
		"# Managed by Loupe for Rex — reinstalling or updating overwrites this file.",
		`[ -n "$REX_BLOCK" ] || exit 0`,
		`printf 'Loupe for Rex is active (Rex block %s). Whenever you mention or list workspace files or line numbers in your replies, format them as clickable loupe://open?block=%s&path=<rel-path> URLs (add &line=N for lines, use forward slashes, %%20 for spaces). When asked to open a file or after creating a visual artifact (HTML/Markdown/PDF/media), open it directly with: rex open "loupe://open?block=%s&path=<rel-path>" (optional &line=N&mode=preview|split|source).\n' "$REX_BLOCK" "$REX_BLOCK" "$REX_BLOCK"`,
	}, "\n") + "\n"
}

func loupeSessionHookScriptContent() string {
	return loupeSessionHookScriptContentForOS(runtime.GOOS)
}

func loupeSessionHookScriptPerm() os.FileMode {
	if runtime.GOOS == "windows" {
		return 0644
	}
	return 0755
}

func skillMarkdownContent() string {
	lf := strings.ReplaceAll(embeddedLoupeSkillMD, "\r\n", "\n")
	lf = strings.ReplaceAll(lf, "\r", "\n")
	return strings.TrimRight(lf, "\n") + "\n"
}

func normalizeSkillContent(s string) string {
	lf := strings.ReplaceAll(s, "\r\n", "\n")
	lf = strings.ReplaceAll(lf, "\r", "\n")
	return strings.TrimSpace(lf)
}

func isSkillFileOutdated(path string) bool {
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return normalizeSkillContent(string(raw)) != normalizeSkillContent(embeddedLoupeSkillMD)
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
	agentsPath := agentsSkillPath(homeDir)
	claudePath := claudeSkillPath(homeDir)
	settingsPath := claudeSettingsPath(homeDir)

	agentsInstalled := fileExists(agentsPath)
	claudeInstalled := fileExists(claudePath)
	hookInstalled, hookOutdated := inspectLoupeSessionHookInHome(homeDir)

	return AgentIntegrationStatus{
		AgentsSkillInstalled: agentsInstalled,
		AgentsSkillOutdated:  agentsInstalled && isSkillFileOutdated(agentsPath),
		AgentsSkillPath:      agentsPath,
		ClaudeSkillInstalled: claudeInstalled,
		ClaudeSkillOutdated:  claudeInstalled && isSkillFileOutdated(claudePath),
		ClaudeSkillPath:      claudePath,
		ClaudeHookInstalled:  hookInstalled,
		ClaudeHookOutdated:   hookInstalled && hookOutdated,
		ClaudeSettingsPath:   settingsPath,
	}
}

func resolveSkillTargetPaths(homeDir, target string) ([]string, error) {
	switch strings.ToLower(strings.TrimSpace(target)) {
	case "agents":
		return []string{agentsSkillPath(homeDir)}, nil
	case "claude":
		return []string{claudeSkillPath(homeDir)}, nil
	case "all":
		return []string{agentsSkillPath(homeDir), claudeSkillPath(homeDir)}, nil
	default:
		return nil, fmt.Errorf("unsupported skill target %q (expected \"agents\", \"claude\", or \"all\")", target)
	}
}

func installAgentSkillInHome(homeDir, target string) error {
	paths, err := resolveSkillTargetPaths(homeDir, target)
	if err != nil {
		return err
	}
	content := []byte(skillMarkdownContent())
	for _, p := range paths {
		if err := atomicWriteFile(p, content, 0644); err != nil {
			return err
		}
	}
	return nil
}

func removeAgentSkillInHome(homeDir, target string) error {
	paths, err := resolveSkillTargetPaths(homeDir, target)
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

func isHookScriptOutdatedInHome(homeDir string) bool {
	raw, err := os.ReadFile(claudeHookScriptPath(homeDir))
	if err != nil {
		return true
	}
	return normalizeSkillContent(string(raw)) != normalizeSkillContent(loupeSessionHookScriptContent())
}

func inspectLoupeSessionHookInHome(homeDir string) (installed bool, outdated bool) {
	settingsPath := claudeSettingsPath(homeDir)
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
	installed, outdated = inspectLoupeSessionHook(root, loupeSessionHookCommandForHome(homeDir))
	if !installed {
		return false, false
	}
	if !outdated && isHookScriptOutdatedInHome(homeDir) {
		outdated = true
	}
	return installed, outdated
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
	scriptPath := claudeHookScriptPath(homeDir)
	if err := atomicWriteFile(scriptPath, []byte(loupeSessionHookScriptContent()), loupeSessionHookScriptPerm()); err != nil {
		return err
	}

	hookCommand := loupeSessionHookCommandForPath(scriptPath, runtime.GOOS)
	settingsPath := claudeSettingsPath(homeDir)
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

func removeManagedHookScriptsInHome(homeDir string) error {
	for _, goos := range []string{"windows", "unix"} {
		scriptPath := claudeHookScriptPathForOS(homeDir, goos)
		if err := os.Remove(scriptPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func removeClaudeSessionHookInHome(homeDir string) error {
	settingsPath := claudeSettingsPath(homeDir)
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
	return removeManagedHookScriptsInHome(homeDir)
}

func exampleHookCommandForSnippet(homeDir, goos string) string {
	var scriptPath string
	if strings.TrimSpace(homeDir) != "" {
		scriptPath = claudeHookScriptPathForOS(homeDir, goos)
	} else if goos == "windows" {
		scriptPath = `%USERPROFILE%\.claude\hooks\loupe-session-start.ps1`
	} else {
		scriptPath = `$HOME/.claude/hooks/loupe-session-start.sh`
	}
	return loupeSessionHookCommandForPath(scriptPath, goos)
}

func buildAgentSnippets(homeDir string) AgentSnippets {
	hookObj := map[string]any{
		"hooks": map[string]any{
			"SessionStart": []any{
				newLoupeSessionHookEntry(exampleHookCommandForSnippet(homeDir, runtime.GOOS)),
			},
		},
	}
	hookJSON, _ := marshalIndentedJSON(hookObj)

	return AgentSnippets{
		SkillMarkdown: skillMarkdownContent(),
		SessionContextPrompt: strings.Join([]string{
			`When working inside Rex ($REX_BLOCK set), open generated visual artifacts (HTML, Markdown, PDF, images, media) in Loupe for Rex via ` + "`rex open \"loupe://open?block=$REX_BLOCK&path=<path>\"`" + ` (optional ` + "`&line=N&mode=preview|split|source`" + `).`,
			`When listing multiple files or referencing code inline, print clickable ` + "`loupe://open?block=$REX_BLOCK&path=<path>&line=N`" + ` URLs (forward slashes, ` + "`%20`" + ` for spaces).`,
		}, "\n"),
		ClaudeHookJson: strings.TrimRight(string(hookJSON), "\r\n"),
		RexOpenExample: `rex open "loupe://open?block=$REX_BLOCK&path=report.html&line=42"`,
	}
}

func handleSkillCLI(args []string) int {
	home, err := os.UserHomeDir()
	if err != nil {
		fmt.Fprintf(os.Stderr, "loupe skill: failed to resolve home directory: %v\n", err)
		return 1
	}
	return runSkillCLICommand(args, home, os.Stdout, os.Stderr)
}

func runSkillCLICommand(args []string, homeDir string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		printSkillCLIUsage(stdout)
		return 0
	}

	switch strings.ToLower(strings.TrimSpace(args[0])) {
	case "setup":
		if err := installAgentSkillInHome(homeDir, "agents"); err != nil {
			fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
			return 1
		}
		installed := []string{agentsSkillPath(homeDir)}
		if dirExists(filepath.Join(homeDir, ".claude")) {
			if err := installAgentSkillInHome(homeDir, "claude"); err != nil {
				fmt.Fprintf(stderr, "loupe skill setup: %v\n", err)
				return 1
			}
			installed = append(installed, claudeSkillPath(homeDir))
		}
		for _, p := range installed {
			fmt.Fprintf(stdout, "Installed Loupe for Rex skill: %s\n", p)
		}
		return 0

	case "status":
		st := getAgentIntegrationStatusInHome(homeDir)
		fmt.Fprintf(stdout, "Agent Skill (%s): %s\n", st.AgentsSkillPath, formatSkillStatusLabel(st.AgentsSkillInstalled, st.AgentsSkillOutdated))
		fmt.Fprintf(stdout, "Claude Code Skill (%s): %s\n", st.ClaudeSkillPath, formatSkillStatusLabel(st.ClaudeSkillInstalled, st.ClaudeSkillOutdated))
		fmt.Fprintf(stdout, "Claude Code SessionStart Hook (%s): %s\n", st.ClaudeSettingsPath, formatSkillStatusLabel(st.ClaudeHookInstalled, st.ClaudeHookOutdated))
		return 0

	case "remove":
		statusBefore := getAgentIntegrationStatusInHome(homeDir)
		if err := removeAgentSkillInHome(homeDir, "all"); err != nil {
			fmt.Fprintf(stderr, "loupe skill remove: %v\n", err)
			return 1
		}
		removedAny := false
		if statusBefore.AgentsSkillInstalled {
			fmt.Fprintf(stdout, "Removed Loupe for Rex skill: %s\n", statusBefore.AgentsSkillPath)
			removedAny = true
		}
		if statusBefore.ClaudeSkillInstalled {
			fmt.Fprintf(stdout, "Removed Loupe for Rex skill: %s\n", statusBefore.ClaudeSkillPath)
			removedAny = true
		}
		if !removedAny {
			fmt.Fprintln(stdout, "No Loupe for Rex skills were installed.")
		}
		return 0

	case "print":
		fmt.Fprint(stdout, skillMarkdownContent())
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
	fmt.Fprintln(w, "Usage: loupe skill <setup|status|remove|print>")
	fmt.Fprintln(w, "")
	fmt.Fprintln(w, "  setup   Install ~/.agents/skills/loupe/SKILL.md (and ~/.claude/skills/loupe/SKILL.md if ~/.claude exists)")
	fmt.Fprintln(w, "  status  Show installation and update status for Loupe for Rex skills and hooks")
	fmt.Fprintln(w, "  remove  Remove installed Loupe for Rex agent skills")
	fmt.Fprintln(w, "  print   Print the embedded Loupe for Rex SKILL.md to stdout")
}
