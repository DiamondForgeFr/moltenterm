// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Which of a project's .codex/config.toml Codex applies, and what they make of the user's (#3041; read in
// codex-rs/config/src/loader/mod.rs at rust-v0.167.0): the files from the project's root down to the session's folder, each
// only when [projects."<folder>"] trust_level says "trusted" for its folder, else for the project's root, else for the
// repository's main checkout. Tables merge key by key, the nearest file last.
//
// A folder with no such line is not loaded either, but the line may be in a file MoltenTerm cannot read (an organization's
// settings) or in an option of the start: what it would change is told as unknown (StateUnknown), never guessed.

const (
	codexTrusted      = "trusted"
	codexUntrusted    = "untrusted"
	codexProjectDir   = ".codex"
	codexConfigFile   = "config.toml"
	codexRootMarker   = ".git"
	codexGoosFoldPath = "windows"
)

type codexProject struct {
	TrustLevel string `toml:"trust_level"`
}

// codexLayer is one configuration file of the session. unsure: a project's, and nothing read says whether it is trusted.
type codexLayer struct {
	config codexConfig
	scope  string
	unsure bool
}

// codexDirs lists the folders whose .codex Codex looks in for a session started in cwd, the project's root first: cwd alone
// when no parent holds a root marker.
func codexDirs(cwd string, markers *[]string) []string {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return nil
	}
	cwd = filepath.Clean(cwd)
	names := []string{codexRootMarker}
	if markers != nil {
		names = *markers
	}
	var rtn []string
	for dir := cwd; ; dir = filepath.Dir(dir) {
		rtn = append(rtn, dir)
		for _, name := range names {
			if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
				slices.Reverse(rtn)
				return rtn
			}
		}
		if dir == filepath.Dir(dir) {
			return []string{cwd}
		}
	}
}

func codexTrustKeys(dir string) []string {
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real == dir {
		return []string{dir}
	}
	return []string{real, dir}
}

func codexTrustOf(projects map[string]codexProject, key string) string {
	if p, ok := projects[key]; ok {
		return p.TrustLevel
	}
	if runtime.GOOS != codexGoosFoldPath {
		return ""
	}
	for name, p := range projects {
		if strings.EqualFold(name, key) {
			return p.TrustLevel
		}
	}
	return ""
}

// codexTrust is the trust level of one of the session's folders, "" when none is written.
func codexTrust(projects map[string]codexProject, dir string, root string, cwd string) string {
	keys := append(codexTrustKeys(dir), codexTrustKeys(root)...)
	if repo := molten.FindGitRoot(cwd); repo != "" {
		if main := molten.MainCheckoutOfTree(repo); main != "" {
			repo = main
		}
		keys = append(keys, codexTrustKeys(repo)...)
	}
	for _, key := range keys {
		if level := codexTrustOf(projects, key); level != "" {
			return level
		}
	}
	return ""
}

// codexLayers lists the user's file and the project files Codex applies, or may apply, the lowest level first.
func codexLayers(home string, user codexConfig, dirs []string) []codexLayer {
	rtn := []codexLayer{{config: user, scope: ScopeUser}}
	for _, dir := range dirs {
		folder := filepath.Join(dir, codexProjectDir)
		if folder == filepath.Clean(home) {
			continue
		}
		trust := codexTrust(user.Projects, dir, dirs[0], dirs[len(dirs)-1])
		if trust == codexUntrusted {
			continue
		}
		project, ok := decodeToml(filepath.Join(folder, codexConfigFile))
		if !ok {
			continue
		}
		rtn = append(rtn, codexLayer{config: project, scope: ScopeProject, unsure: trust != codexTrusted})
	}
	return rtn
}

// codexMerged is a server, or a plugin, once the files are merged. The zero value is one that no file names: it is not
// loaded.
type codexMerged struct {
	named     bool
	off       bool
	transport string
	scope     string
}

func (m codexMerged) state() string {
	if !m.named || m.off {
		return StateOff
	}
	return ""
}

func (m codexMerged) over(enabled *bool, scope string) codexMerged {
	m.named, m.scope = true, scope
	if enabled != nil {
		m.off = !*enabled
	}
	return m
}

// codexReading is what the files say, with or without those whose trust is not known.
type codexReading struct {
	servers map[string]codexMerged
	plugins map[string]codexMerged
	// pluginServers: what the files say of a plugin's servers, by the plugin's key and the server's name.
	pluginServers map[string]map[string]codexMerged
}

func readCodexLayers(layers []codexLayer, unsure bool) codexReading {
	rtn := codexReading{servers: map[string]codexMerged{}, plugins: map[string]codexMerged{}, pluginServers: map[string]map[string]codexMerged{}}
	for _, layer := range layers {
		if layer.unsure && !unsure {
			continue
		}
		for name, s := range layer.config.McpServers {
			m := rtn.servers[name].over(s.Enabled, layer.scope)
			if kind := s.transport(); kind != "" {
				m.transport = kind
			}
			rtn.servers[name] = m
		}
		for key, p := range layer.config.Plugins {
			rtn.plugins[key] = rtn.plugins[key].over(p.Enabled, layer.scope)
			for name, s := range p.McpServers {
				if rtn.pluginServers[key] == nil {
					rtn.pluginServers[key] = map[string]codexMerged{}
				}
				rtn.pluginServers[key][name] = rtn.pluginServers[key][name].over(s.Enabled, layer.scope)
			}
		}
	}
	return rtn
}

// pluginServerState is the state of a server its plugin declares, which the user's settings may only restrict further.
func (r codexReading) pluginServerState(key string, name string, declared *bool) string {
	if r.plugins[key].state() == StateOff || offWhen(declared) == StateOff || r.pluginServers[key][name].off {
		return StateOff
	}
	return ""
}

// agreed is the state two readings give, or that it is not known.
func agreed(a string, b string) string {
	if a == b {
		return a
	}
	return StateUnknown
}
