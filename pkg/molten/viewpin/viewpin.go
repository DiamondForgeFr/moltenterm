// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package viewpin keeps what a pinned view is made of (FR-SHELL-080): its panels and their layout, without what
// belongs to one project or one moment. A view pinned in a workspace keeps this configuration in its tab; a view
// pinned everywhere (in its context, #2526: pkg/molten/contextpins) keeps one in the client, which each workspace of
// the context opens on its own project: its terminals in the project's folder, its repository page on the project's
// repository, its agent panel as an empty slot that offers to start an agent.
package viewpin

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

const (
	RouteId        = "molten:viewpin"
	CaptureCommand = "moltenviewpincapture"
	BuildCommand   = "moltenviewpinbuild"

	// RepoToken stands for the project's repository web address (https://github.com/owner/name) in a pinned page.
	RepoToken = "molten:repo"
	// StartPageUrl is what a repository page opens on a project without a GitHub remote (FR-SHELL-111): an empty page
	// the browser panel draws MoltenTerm's start page over (frontend/moltenterm-shell/browser/browser-start-page.tsx),
	// never GitHub's home page.
	StartPageUrl = "about:blank#moltenterm-start"
	// ProjectToken stands for the project's folder in a pinned file view.
	ProjectToken = "molten:projectdir"
	// AgentSlotMetaKey: a terminal that held an agent when the view was pinned; it offers to start one.
	AgentSlotMetaKey = "molten:agentslot"
	// ProjectMetaKey: the workspace's project folder, as frontend/moltenterm-shell/workspace-project.ts names it.
	ProjectMetaKey = "molten:project"

	browserTabsMetaKey = "molten:browser:tabs"

	// A pinned view's tab and the client, as frontend/moltenterm-shell/sidebar/view-pins-model.ts names them.
	PinMetaKey       = "molten:pin"
	PinWorkspace     = "workspace"
	PinConfigMetaKey = "molten:pinconfig"
	GlobalPinMetaKey = "molten:globalpin"
	// The version of the pin's configuration an instance was made from.
	GlobalPinRevMetaKey = "molten:pinrev"
)

// Node is a view's layout: a split (Dir "row" puts its children side by side, "column" stacks them) or a panel.
// The window sends panels by BlockId; a configuration names them by their index in Config.Panes.
type Node struct {
	Dir      string `json:"dir,omitempty"`
	Children []Node `json:"children,omitempty"`
	BlockId  string `json:"blockid,omitempty"`
	Pane     *int   `json:"pane,omitempty"`
}

// Config is a pinned view's configuration: its layout and each panel's meta.
type Config struct {
	Tree  Node                  `json:"tree"`
	Panes []waveobj.MetaMapType `json:"panes"`
}

// CaptureRequest: the view to read (its tab), its layout as the window shows it, and the panels that hold an agent.
type CaptureRequest struct {
	WorkspaceId string   `json:"workspaceid"`
	TabId       string   `json:"tabid"`
	Tree        Node     `json:"tree"`
	AgentBlocks []string `json:"agentblocks,omitempty"`
	// Copy reads a panel to make a copy of it (a view made from a panel, #2548), not a configuration to pin: the page's
	// address and the terminal's folder are kept exactly, never turned into the project's.
	Copy bool `json:"copy,omitempty"`
}

// BuildRequest makes a view from a configuration, on the workspace's project: a new tab (TabId empty, named Name,
// with TabMeta) or, in place of its panels, an existing one (back to the pinned state).
type BuildRequest struct {
	WorkspaceId string              `json:"workspaceid"`
	TabId       string              `json:"tabid,omitempty"`
	Name        string              `json:"name,omitempty"`
	TabMeta     waveobj.MetaMapType `json:"tabmeta,omitempty"`
	Config      Config              `json:"config"`
	// Background: a new tab (a duplicate, FR-SHELL-081) does not take the screen from the view the developer is on.
	Background bool `json:"background,omitempty"`
	// Pending: a new workspace's view shown for the first time (FR-SHELL-092): wavesrv opens it from its own tab's
	// configuration, once, and Config is ignored.
	Pending bool `json:"pending,omitempty"`
	// AdoptBlockId: a new tab whose first panel is a panel that already exists, moved in from AdoptFromTabId instead of
	// made again (an agent's panel cannot live in two places, #2548). Its shell, its files and its agent stay.
	AdoptBlockId   string `json:"adoptblockid,omitempty"`
	AdoptFromTabId string `json:"adoptfromtabid,omitempty"`
}

type BuildResult struct {
	TabId string `json:"tabid"`
}

// CheckAdopt: a panel is moved into a new tab only, and from a tab that is named.
func CheckAdopt(req BuildRequest) error {
	if req.AdoptBlockId == "" {
		return nil
	}
	if req.AdoptFromTabId == "" {
		return fmt.Errorf("a panel moved into a new view needs the view it leaves")
	}
	if req.TabId != "" {
		return fmt.Errorf("a panel moves into a new view, never into an existing one")
	}
	return nil
}

// The keys a panel keeps besides its MoltenTerm ones: what it shows, not where or when.
var keptKeys = map[string]bool{
	waveobj.MetaKey_View:       true,
	waveobj.MetaKey_Controller: true,
	waveobj.MetaKey_Url:        true,
	waveobj.MetaKey_File:       true,
	waveobj.MetaKey_Connection: true,
	waveobj.MetaKey_FrameTitle: true,
	waveobj.MetaKey_FrameIcon:  true,
	waveobj.MetaKey_Cmd:        true,
	waveobj.MetaKey_CmdArgs:    true,
	"term:fontsize":            true,
	"term:fontfamily":          true,
	"term:theme":               true,
	"term:mode":                true,
}

// MoltenTerm keys that belong to one moment or one agent, never to a configuration.
var droppedPrefixes = []string{
	molten.BrowserOpenKeyPrefix,
	molten.BrowserCloseKeyPrefix,
	"molten:browser:ask",
	"molten:browser:keepfocus",
	"molten:browser:notice",
	"molten:browser:recent",
	"molten:browser:private:",
	"molten:origin",
	"molten:agenttab",
	"molten:pipelineterm",
	"molten:splitfrom",
	"molten:focusblock",
	"molten:openertab",
	"molten:companion:block",
	"molten:worktree",
	"molten:review",
	AgentSlotMetaKey,
}

func keptKey(key string) bool {
	if keptKeys[key] {
		return true
	}
	if !strings.HasPrefix(key, "molten:") {
		return false
	}
	for _, p := range droppedPrefixes {
		if strings.HasPrefix(key, p) {
			return false
		}
	}
	return true
}

func isTerm(meta waveobj.MetaMapType) bool {
	return meta.GetString(waveobj.MetaKey_View, "") == "term"
}

// PaneConfig is what a panel keeps in a configuration. An agent's terminal becomes an agent slot; a page of the
// project's repository names it by RepoToken, so another project opens its own.
func PaneConfig(meta waveobj.MetaMapType, agent bool, p Project) waveobj.MetaMapType {
	repoUrl := p.RepoUrl
	if agent && isTerm(meta) {
		rtn := waveobj.MetaMapType{waveobj.MetaKey_View: "term", waveobj.MetaKey_Controller: "shell", AgentSlotMetaKey: true}
		if conn := meta.GetString(waveobj.MetaKey_Connection, ""); conn != "" {
			rtn[waveobj.MetaKey_Connection] = conn
		}
		return rtn
	}
	rtn := waveobj.MetaMapType{}
	for k, v := range meta {
		if v == nil || !keptKey(k) {
			continue
		}
		rtn[k] = v
	}
	if url, ok := rtn[waveobj.MetaKey_Url].(string); ok {
		rtn[waveobj.MetaKey_Url] = tokenizeUrl(url, repoUrl)
	}
	if tabs, ok := rtn[browserTabsMetaKey].([]any); ok {
		rtn[browserTabsMetaKey] = mapTabUrls(tabs, func(url string) string { return tokenizeUrl(url, repoUrl) })
	}
	if file, ok := rtn[waveobj.MetaKey_File].(string); ok {
		rtn[waveobj.MetaKey_File] = tokenizePath(file, p.Dir)
	}
	return rtn
}

// CopyPane is what a panel keeps when a view is made from it (#2548): the same as a pinned panel, but where it is is
// kept as it is. A page keeps its exact address (never the repository's token), a terminal its folder, a file panel its
// path. An agent's terminal still becomes an agent slot: the agent runs in the panel it started in.
func CopyPane(meta waveobj.MetaMapType, agent bool) waveobj.MetaMapType {
	rtn := PaneConfig(meta, agent, Project{})
	if agent && isTerm(meta) {
		return rtn
	}
	if url, ok := meta[waveobj.MetaKey_Url].(string); ok {
		rtn[waveobj.MetaKey_Url] = url
	}
	if tabs, ok := meta[browserTabsMetaKey]; ok && tabs != nil {
		rtn[browserTabsMetaKey] = tabs
	}
	if cwd := meta.GetString(waveobj.MetaKey_CmdCwd, ""); cwd != "" {
		rtn[waveobj.MetaKey_CmdCwd] = cwd
	}
	return rtn
}

// The only keys a panel keeps when it opens without a click: what it shows and where, never what it runs. A key that
// is not here is dropped, so a key added to Wave later runs nothing until it is listed.
var openKeys = map[string]bool{
	waveobj.MetaKey_View:       true,
	waveobj.MetaKey_Url:        true,
	waveobj.MetaKey_File:       true,
	waveobj.MetaKey_CmdCwd:     true,
	waveobj.MetaKey_FrameTitle: true,
	waveobj.MetaKey_FrameIcon:  true,
	"term:fontsize":            true,
	"term:fontfamily":          true,
	"term:theme":               true,
	"term:mode":                true,
	AgentSlotMetaKey:           true,
	browserTabsMetaKey:         true,
	"molten:browser:active":    true,
	// a pinned private page opens private again, in a session of its own (#2727); its saved page is the start page
	"molten:browser:mode": true,
}

// NoCommands makes a configured panel safe to open without a click (#1760): a view a project shows for the first time
// is made from the pinned configuration the moment it is shown. Tab meta can be written from a terminal, so nothing
// that starts a program may survive: the panel keeps an allowlist of keys (what it shows, where it opens), a terminal
// opens as a plain shell (agent slots wait for the developer as they do), and no remote connection is dialled. The
// shell, its options, its environment and its init scripts are the ones the developer configured, never the view's.
func NoCommands(meta waveobj.MetaMapType) waveobj.MetaMapType {
	rtn := waveobj.MetaMapType{}
	for k, v := range meta {
		if openKeys[k] || strings.HasPrefix(k, "display:") {
			rtn[k] = v
		}
	}
	if isTerm(meta) && meta.GetString(waveobj.MetaKey_Controller, "") != "" {
		rtn[waveobj.MetaKey_Controller] = "shell"
	}
	return rtn
}

// tokenizeUrl names a page of the project's repository by RepoToken. The start page stands for the repository page of a
// project without a remote, so a view pinned there opens the repository on a project that has one.
func tokenizeUrl(url string, repoUrl string) string {
	if url == StartPageUrl {
		return RepoToken
	}
	if repoUrl == "" || len(url) < len(repoUrl) || !strings.EqualFold(url[:len(repoUrl)], repoUrl) {
		return url
	}
	rest := url[len(repoUrl):]
	if rest != "" && !strings.HasPrefix(rest, "/") && !strings.HasPrefix(rest, "?") && !strings.HasPrefix(rest, "#") {
		return url
	}
	return RepoToken + rest
}

// Project is what a view opens on: the workspace's project folder and its repository's web address.
type Project struct {
	Dir     string
	RepoUrl string
}

// tokenizePath names a file in the project's folder by ProjectToken, so another project opens its own.
func tokenizePath(path string, dir string) string {
	dir = strings.TrimRight(dir, "/")
	if dir == "" {
		return path
	}
	if path == dir {
		return ProjectToken
	}
	if strings.HasPrefix(path, dir+"/") {
		return ProjectToken + path[len(dir):]
	}
	return path
}

// resolvePath gives a pinned file on a project; on a workspace without a project, the home folder.
func resolvePath(path string, dir string) string {
	if !strings.HasPrefix(path, ProjectToken) {
		return path
	}
	if dir == "" {
		dir = "~"
	}
	return strings.TrimRight(dir, "/") + strings.TrimPrefix(path, ProjectToken)
}

// resolveUrl gives a pinned page's address on a project; a repository page on a project without a GitHub remote opens
// MoltenTerm's start page (FR-SHELL-111).
func resolveUrl(url string, repoUrl string) string {
	if !strings.HasPrefix(url, RepoToken) {
		return url
	}
	if repoUrl == "" {
		return StartPageUrl
	}
	return repoUrl + strings.TrimPrefix(url, RepoToken)
}

func mapTabUrls(tabs []any, fn func(string) string) []any {
	rtn := make([]any, 0, len(tabs))
	for _, tab := range tabs {
		m, ok := tab.(map[string]any)
		if !ok {
			rtn = append(rtn, tab)
			continue
		}
		copied := map[string]any{}
		for k, v := range m {
			copied[k] = v
		}
		if url, ok := copied["url"].(string); ok {
			copied["url"] = fn(url)
			if copied["url"] != url {
				delete(copied, "title")
			}
		}
		rtn = append(rtn, copied)
	}
	return rtn
}

// ResolvePane gives a configured panel's meta on a project: its terminal in the project's folder, its repository
// page on the project's repository.
func ResolvePane(meta waveobj.MetaMapType, p Project) waveobj.MetaMapType {
	dir, repoUrl := p.Dir, p.RepoUrl
	rtn := waveobj.MetaMapType{}
	for k, v := range meta {
		rtn[k] = v
	}
	// A configuration never carries a terminal's folder: only a copy of a panel does (CopyPane), and it keeps it.
	if cwd := rtn.GetString(waveobj.MetaKey_CmdCwd, ""); isTerm(rtn) && dir != "" && cwd == "" {
		rtn[waveobj.MetaKey_CmdCwd] = dir
	}
	if url, ok := rtn[waveobj.MetaKey_Url].(string); ok {
		rtn[waveobj.MetaKey_Url] = resolveUrl(url, repoUrl)
	}
	if tabs, ok := rtn[browserTabsMetaKey].([]any); ok {
		rtn[browserTabsMetaKey] = mapTabUrls(tabs, func(url string) string { return resolveUrl(url, repoUrl) })
	}
	if file, ok := rtn[waveobj.MetaKey_File].(string); ok {
		rtn[waveobj.MetaKey_File] = resolvePath(file, dir)
	}
	return rtn
}

// Capture turns a view's layout into a configuration; meta reads a panel's block (false: gone, left out).
func Capture(tree Node, agents map[string]bool, p Project, meta func(blockId string) (waveobj.MetaMapType, bool)) Config {
	return capture(tree, agents, meta, func(m waveobj.MetaMapType, agent bool) waveobj.MetaMapType {
		return PaneConfig(m, agent, p)
	})
}

// CaptureCopy turns the panels of a layout into the configuration of a copy (#2548): where each is, kept as it is.
func CaptureCopy(tree Node, agents map[string]bool, meta func(blockId string) (waveobj.MetaMapType, bool)) Config {
	return capture(tree, agents, meta, CopyPane)
}

func capture(
	tree Node,
	agents map[string]bool,
	meta func(blockId string) (waveobj.MetaMapType, bool),
	paneOf func(m waveobj.MetaMapType, agent bool) waveobj.MetaMapType,
) Config {
	cfg := Config{Panes: []waveobj.MetaMapType{}}
	var walk func(n Node) (Node, bool)
	walk = func(n Node) (Node, bool) {
		if len(n.Children) == 0 {
			m, ok := meta(n.BlockId)
			if n.BlockId == "" || !ok {
				return Node{}, false
			}
			idx := len(cfg.Panes)
			cfg.Panes = append(cfg.Panes, paneOf(m, agents[n.BlockId]))
			return Node{Pane: &idx}, true
		}
		out := Node{Dir: splitDir(n.Dir)}
		for _, c := range n.Children {
			if cn, ok := walk(c); ok {
				out.Children = append(out.Children, cn)
			}
		}
		switch len(out.Children) {
		case 0:
			return Node{}, false
		case 1:
			return out.Children[0], true
		}
		return out, true
	}
	if root, ok := walk(tree); ok {
		cfg.Tree = root
	}
	return cfg
}

func splitDir(dir string) string {
	if dir == "column" {
		return "column"
	}
	return "row"
}

// LayoutRoot gives the configuration's tree in the shape the layout stores (reopen.LayoutLeaves reads it), its
// panels named "p<index>".
func LayoutRoot(n Node) map[string]any {
	if len(n.Children) == 0 {
		id := ""
		if n.Pane != nil {
			id = PaneBlockId(*n.Pane)
		}
		return map[string]any{"data": map[string]any{"blockId": id}}
	}
	children := make([]any, 0, len(n.Children))
	for _, c := range n.Children {
		children = append(children, LayoutRoot(c))
	}
	return map[string]any{"flexDirection": splitDir(n.Dir), "children": children}
}

func PaneBlockId(idx int) string {
	return "p" + strconv.Itoa(idx)
}

// OriginUrl is the address of a folder's origin remote, read from the git config itself (no git run), "" without one.
func OriginUrl(dir string) string {
	if dir == "" {
		return ""
	}
	return originUrl(gitConfigPath(dir))
}

// RepoWebUrl reads the project's GitHub address from its origin remote, from the git config itself (no git run):
// "" when the folder is not a GitHub clone.
func RepoWebUrl(dir string) string {
	if dir == "" {
		return ""
	}
	return githubWebUrl(originUrl(gitConfigPath(dir)))
}

func gitConfigPath(dir string) string {
	gitPath := filepath.Join(dir, ".git")
	info, err := os.Stat(gitPath)
	if err != nil {
		return ""
	}
	if info.IsDir() {
		return filepath.Join(gitPath, "config")
	}
	// A worktree: .git names its git folder, whose commondir holds the shared config.
	data, err := os.ReadFile(gitPath)
	if err != nil {
		return ""
	}
	gitDir := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(string(data)), "gitdir:"))
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(dir, gitDir)
	}
	if common, err := os.ReadFile(filepath.Join(gitDir, "commondir")); err == nil {
		c := strings.TrimSpace(string(common))
		if !filepath.IsAbs(c) {
			c = filepath.Join(gitDir, c)
		}
		return filepath.Join(c, "config")
	}
	return filepath.Join(gitDir, "config")
}

func originUrl(configPath string) string {
	if configPath == "" {
		return ""
	}
	data, err := os.ReadFile(configPath)
	if err != nil {
		return ""
	}
	return OriginUrlOf(string(data))
}

// OriginUrlOf finds remote "origin"'s url in a git config's text.
func OriginUrlOf(config string) string {
	inOrigin := false
	for _, line := range strings.Split(config, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			inOrigin = strings.ReplaceAll(line, " ", "") == `[remote"origin"]`
			continue
		}
		if !inOrigin {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if ok && strings.TrimSpace(key) == "url" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// githubWebUrl is the web address of a GitHub remote, "" for another host (as mission.GitHubWebUrl).
func githubWebUrl(remote string) string {
	remote = strings.TrimSuffix(strings.TrimSpace(remote), ".git")
	switch {
	case strings.HasPrefix(remote, "git@github.com:"):
		return "https://github.com/" + strings.TrimPrefix(remote, "git@github.com:")
	case strings.HasPrefix(remote, "ssh://git@github.com/"):
		return "https://github.com/" + strings.TrimPrefix(remote, "ssh://git@github.com/")
	case strings.HasPrefix(remote, "https://github.com/"):
		return remote
	}
	return ""
}

// Pinned says whether a tab is a pinned view (FR-SHELL-080): pinned in its workspace with a configuration, or the
// instance of a view still pinned in its context's top row (pins, the row of the context the tab's workspace is in,
// #2526). A pinned view closes only once unpinned, so closing its last panel leaves it empty instead of closing it
// (FR-SHELL-081).
func Pinned(tabMeta waveobj.MetaMapType, pins []any) bool {
	if tabMeta.GetString(PinMetaKey, "") == PinWorkspace && tabMeta[PinConfigMetaKey] != nil {
		return true
	}
	gid := tabMeta.GetString(GlobalPinMetaKey, "")
	if gid == "" {
		return false
	}
	for _, p := range pins {
		pin, _ := p.(map[string]any)
		if id, _ := pin["id"].(string); id == gid {
			return true
		}
	}
	return false
}
