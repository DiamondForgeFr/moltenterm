// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
)

// The MoltenTerm browser offered to Claude Code at launch (FR-SHELL-037, DS-SHELL-049). mcpServers is not a settings
// key: servers come from ~/.claude.json (user scope, and local scope under projects[<folder>]), the .mcp.json files
// of the folder and its parents (project scope), managed MCP, and --mcp-config, whose servers are added to the
// others (https://code.claude.com/docs/en/mcp). So the run gets a second generated file declaring molten-browser,
// passed with --mcp-config, unless the user already has a server of that name, passed --strict-mcp-config (they chose
// the servers), or their organization's managed-mcp.json has exclusive control. A file that cannot be read is a doubt:
// nothing is added.

const (
	claudeMcpConfigFlag   = "--mcp-config"
	claudeStrictMcpFlag   = "--strict-mcp-config"
	claudeMcpFilePrefix   = "claude-mcp"
	claudeManagedMcpFile  = "managed-mcp.json"
	claudeGlobalConfig    = ".claude.json"
	claudeProjectMcpFile  = ".mcp.json"
	claudeBrowserItemName = "MoltenTerm browser"
	// ~/.claude.json holds the history of every project and grows large: it is searched for the name before it is
	// parsed, and not read past this size.
	maxGlobalConfigBytes = 64 * 1024 * 1024
)

// claudeMcpArgs is what the plan reads of the user's MCP options: the values of every --mcp-config (Commander reads
// `--mcp-config a b` until the next option, and `--mcp-config=a` as one value) and --strict-mcp-config.
type claudeMcpArgs struct {
	configs []string
	strict  bool
}

func parseClaudeMcpArgs(args []string) claudeMcpArgs {
	var rtn claudeMcpArgs
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			break
		}
		if arg == claudeStrictMcpFlag {
			rtn.strict = true
			continue
		}
		if value, ok := strings.CutPrefix(arg, claudeMcpConfigFlag+"="); ok {
			rtn.configs = append(rtn.configs, value)
			continue
		}
		if arg != claudeMcpConfigFlag {
			continue
		}
		for i+1 < len(args) && !isCommanderOption(args[i+1]) {
			i++
			rtn.configs = append(rtn.configs, args[i])
		}
	}
	return rtn
}

func isCommanderOption(arg string) bool {
	return len(arg) > 1 && arg[0] == '-'
}

type claudeMcpDoc struct {
	McpServers map[string]json.RawMessage `json:"mcpServers"`
}

func (d claudeMcpDoc) hasBrowser() bool {
	_, ok := d.McpServers[mcpbrowser.ServerName]
	return ok
}

// claudeBrowserConfigJSON is the generated --mcp-config: one stdio server running MoltenTerm's own molten by its
// absolute path, never one looked up on PATH.
func claudeBrowserConfigJSON(moltenPath string) ([]byte, error) {
	doc := map[string]any{"mcpServers": map[string]any{
		mcpbrowser.ServerName: map[string]any{"type": "stdio", "command": moltenPath, "args": []string{"mcp", "browser"}},
	}}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// planClaudeBrowser returns the --mcp-config file to add, or nil with the reason in Skipped.
func planClaudeBrowser(ctx LaunchContext, managed settingsSource, plan *LaunchPlan) []byte {
	skip := func(reason phrase) []byte {
		plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationBrowser, browserItemPhrase, reason))
		return nil
	}
	if ctx.MoltenPath == "" {
		return skip(browserNotInstalled)
	}
	mcpArgs := parseClaudeMcpArgs(ctx.Args)
	if mcpArgs.strict {
		return skip(say(uimsg.Make("integration.reason.strictmcp", "flag", claudeStrictMcpFlag),
			"you passed "+claudeStrictMcpFlag+": only your own --mcp-config servers run"))
	}
	if reason := managedMcpReason(ctx, managed); reason.english != "" {
		return skip(reason)
	}
	for _, value := range mcpArgs.configs {
		doc, err := readUserMcpConfig(value, ctx.Cwd)
		if err != nil {
			return skip(say(uimsg.Make("integration.reason.mcpconfigunreadable", "file", value), "your --mcp-config "+value+" could not be read"))
		}
		if doc.hasBrowser() {
			return skip(say(uimsg.Make("integration.reason.alreadyyoursmcpconfig"), "already yours, in your --mcp-config"))
		}
	}
	if where, err := claudeBrowserInGlobalConfig(ctx); err != nil || where != "" {
		if err != nil {
			return skip(say(uimsg.TextOf(err), err.Error()))
		}
		return skip(alreadyYours(where))
	}
	if where, err := claudeBrowserInProjectFiles(ctx); err != nil || where != "" {
		if err != nil {
			return skip(say(uimsg.TextOf(err), err.Error()))
		}
		return skip(alreadyYours(where))
	}
	data, err := claudeBrowserConfigJSON(ctx.MoltenPath)
	if err != nil {
		return skip(say(uimsg.Make("integration.reason.browserconfignotwritten"), "the server's configuration could not be written"))
	}
	plan.Added = append(plan.Added, addedItem(molten.IntegrationBrowser, browserItemPhrase))
	return data
}

var (
	browserItemPhrase   = say(uimsg.Make("integration.name.browser"), claudeBrowserItemName)
	browserNotInstalled = say(uimsg.Make("integration.reason.browsernotinstalled"), "MoltenTerm's browser server (molten mcp browser) is not installed")
)

// unreadableFile is the error of a configuration file that could not be read, display: its path as the user knows it.
func unreadableFile(display string) error {
	return uimsg.Errorf(uimsg.Make("integration.reason.fileunreadable", "where", display), "%s could not be read", display)
}

// managedMcpReason: a managed-mcp.json next to the managed settings has exclusive control (Claude Code then ignores
// other servers), and a managed managedMcpServers naming molten-browser is the organization's own.
func managedMcpReason(ctx LaunchContext, managed settingsSource) phrase {
	managedPath := ctx.ManagedSettings
	if managedPath == "" {
		managedPath = molten.ClaudeManagedSettingsPath()
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(managedPath), claudeManagedMcpFile)); err == nil {
		return say(uimsg.Make("integration.reason.managedmcp"), "your organization's managed MCP configuration decides which servers run")
	}
	provided := say(uimsg.Make("integration.reason.managedprovided"), "already provided by your organization's managed settings")
	if managed.unreadable && strings.Contains(managed.raw, mcpbrowser.ServerName) {
		return provided
	}
	if raw, ok := managed.keys["managedMcpServers"]; ok && bytes.Contains(raw, []byte(`"`+mcpbrowser.ServerName+`"`)) {
		return provided
	}
	return phrase{}
}

// readUserMcpConfig reads one --mcp-config value as Claude Code does: a JSON object, inline or in a file.
func readUserMcpConfig(value string, cwd string) (claudeMcpDoc, error) {
	var doc claudeMcpDoc
	data := []byte(value)
	if !strings.HasPrefix(strings.TrimSpace(value), "{") {
		path := value
		if !filepath.IsAbs(path) {
			path = filepath.Join(cwd, path)
		}
		read, err := readBounded(path)
		if err != nil {
			return doc, err
		}
		data = read
	}
	err := json.Unmarshal(data, &doc)
	return doc, err
}

// claudeGlobalConfigPath is Claude Code's ~/.claude.json: in CLAUDE_CONFIG_DIR when it is set, else in the home folder.
func claudeGlobalConfigPath(env molten.AgentEnv) string {
	if env.Getenv != nil {
		if dir := env.Getenv("CLAUDE_CONFIG_DIR"); dir != "" {
			return filepath.Join(dir, claudeGlobalConfig)
		}
	}
	return filepath.Join(env.Home, claudeGlobalConfig)
}

// claudeProjectKey is the folder Claude Code keys a session's local scope by in ~/.claude.json (#2883): the main
// checkout of the git repository the folder lies in (a linked worktree counts as its repository's main checkout), else
// the folder itself. An entry under any other folder, a parent of it included, is not loaded: Claude Code 2.1.339 was
// checked with `claude mcp get` from a subfolder, a worktree and a folder outside git.
func claudeProjectKey(cwd string) string {
	cwd = filepath.Clean(cwd)
	root := molten.FindGitRoot(cwd)
	if root == "" {
		return cwd
	}
	if main := molten.MainCheckoutOfTree(root); main != "" {
		return filepath.Clean(main)
	}
	return root
}

// claudeBrowserInGlobalConfig looks for molten-browser in ~/.claude.json: at the top (user scope) and under the
// projects entry of the session's project (local scope, claudeProjectKey). The entries of other folders, its parents
// included, are not the session's.
func claudeBrowserInGlobalConfig(ctx LaunchContext) (string, error) {
	path := claudeGlobalConfigPath(ctx.Env)
	display := molten.DisplayHomePath(ctx.Env, path)
	data, err := readGlobalConfig(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", unreadableFile(display)
	}
	if !bytes.Contains(data, []byte(`"`+mcpbrowser.ServerName+`"`)) {
		return "", nil
	}
	var parsed struct {
		claudeMcpDoc
		Projects map[string]claudeMcpDoc `json:"projects"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return "", unreadableFile(display)
	}
	if parsed.hasBrowser() {
		return display, nil
	}
	if ctx.Cwd == "" || !filepath.IsAbs(ctx.Cwd) {
		return "", nil
	}
	key := claudeProjectKey(ctx.Cwd)
	for folder, project := range parsed.Projects {
		if project.hasBrowser() && sameFolder(folder, key) {
			return display + " (this project)", nil
		}
	}
	return "", nil
}

func readGlobalConfig(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxGlobalConfigBytes {
		return nil, errors.New("not a regular file of a readable size")
	}
	return os.ReadFile(path)
}

// claudeBrowserInProjectFiles looks for molten-browser in the .mcp.json of the folder and of each parent, up to the
// root, as Claude Code loads them: unlike the local scope, a parent's .mcp.json applies, past the repository's root too
// (checked with Claude Code 2.1.339, #2883).
func claudeBrowserInProjectFiles(ctx LaunchContext) (string, error) {
	if ctx.Cwd == "" || !filepath.IsAbs(ctx.Cwd) {
		return "", nil
	}
	for dir := filepath.Clean(ctx.Cwd); ; dir = filepath.Dir(dir) {
		path := filepath.Join(dir, claudeProjectMcpFile)
		display := molten.DisplayHomePath(ctx.Env, path)
		data, err := readBounded(path)
		if err == nil {
			var doc claudeMcpDoc
			if json.Unmarshal(data, &doc) != nil {
				if bytes.Contains(data, []byte(mcpbrowser.ServerName)) {
					return "", unreadableFile(display)
				}
			} else if doc.hasBrowser() {
				return display, nil
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", unreadableFile(display)
		}
		if dir == filepath.Dir(dir) {
			return "", nil
		}
	}
}

// MoltenPath is the molten command of a MoltenTerm data folder (<data>/bin/molten, a link to wsh or the molten
// program that hands wsh every command but the hooks', FR-PERF-012), or "" when it is not installed: the browser server
// is then not offered. It runs this same wsh, so it serves `molten mcp browser`.
func MoltenPath(dataDir string) string {
	if dataDir == "" {
		return ""
	}
	for _, candidate := range programCandidates(filepath.Join(dataDir, "bin"), shellutil.MoltenCommandName) {
		if isExecutableFile(candidate) {
			return candidate
		}
	}
	return ""
}
