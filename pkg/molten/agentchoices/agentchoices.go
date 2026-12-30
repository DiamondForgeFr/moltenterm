// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentchoices keeps the skills and the MCP servers the developer turned off for one agent (FR-LRN-009, #3041).
// A choice is for the agent of one terminal, at its next start: wavesrv writes it when the developer flips a switch of the
// companion's Context block, and the agent's launcher (pkg/molten/agentlaunch) reads it as it plans the start and hands it to
// the agent through its own per-run settings. It lives in MoltenTerm's data folder, one owner-only file for each terminal:
// no configuration file of the agent, the developer's or the project's, is ever written.
//
// The file holds names only. A server's command, address, environment and headers can hold keys: they are never read here.
package agentchoices

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

const (
	dirName       = "agent-choices"
	dirMode       = 0700
	fileMode      = 0600
	maxFileBytes  = 1024 * 1024
	maxItems      = 400
	maxItemKeys   = 4
	tempFileMatch = ".tmp-*"
)

// Item is one part turned off. Keys: the names the agent's own setting takes for it (a skill can answer to two). PluginKey:
// the plugin as the agent's configuration names it (name@marketplace), for a setting that goes under the plugin.
type Item struct {
	molten.AgentPart
	Keys      []string `json:"keys"`
	PluginKey string   `json:"pluginkey,omitempty"`
}

func (it Item) valid() bool {
	if !it.Valid() || len(it.Keys) == 0 || len(it.Keys) > maxItemKeys || (it.PluginKey != "" && !molten.ValidAgentPartName(it.PluginKey)) {
		return false
	}
	return !slices.ContainsFunc(it.Keys, func(key string) bool { return !molten.ValidAgentPartName(key) })
}

// choices is a terminal's file: what is off, by agent id. A terminal may run one agent, then another.
type choices struct {
	Off map[string][]Item `json:"off"`
}

// A block id is a UUID: nothing else is ever put in a path.
var blockIdRegex = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z-]{0,63}$`)

// writeLock: only wavesrv writes. The launcher reads a file that is replaced whole, never half written.
var writeLock sync.Mutex

func pathOf(dataDir string, blockId string) (string, error) {
	if dataDir == "" || !filepath.IsAbs(dataDir) {
		return "", fmt.Errorf("no data folder")
	}
	if !blockIdRegex.MatchString(blockId) {
		return "", fmt.Errorf("invalid block id")
	}
	return filepath.Join(dataDir, "molten", dirName, blockId+".json"), nil
}

// Load reads what is off for an agent in a terminal, nil when nothing is. A file that cannot be read is an error: the start
// must say that it could not apply the choice, never pass over it.
func Load(dataDir string, blockId string, agent string) ([]Item, error) {
	path, err := pathOf(dataDir, blockId)
	if err != nil {
		return nil, err
	}
	all, err := read(path)
	if err != nil {
		return nil, err
	}
	return all.Off[agent], nil
}

func read(path string) (choices, error) {
	var rtn choices
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return rtn, nil
	}
	if err != nil {
		return rtn, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileBytes {
		return rtn, fmt.Errorf("the choices of this terminal are not a regular file of a readable size")
	}
	f, err := os.Open(path)
	if err != nil {
		return rtn, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxFileBytes))
	if err != nil {
		return rtn, err
	}
	if err := json.Unmarshal(data, &rtn); err != nil {
		return choices{}, fmt.Errorf("the choices of this terminal could not be read")
	}
	for agent, items := range rtn.Off {
		rtn.Off[agent] = clean(items)
	}
	return rtn, nil
}

func clean(items []Item) []Item {
	var rtn []Item
	for _, it := range items {
		if !it.valid() || Has(rtn, it.AgentPart) || len(rtn) >= maxItems {
			continue
		}
		rtn = append(rtn, it)
	}
	return rtn
}

// Has tells whether a part is in the list.
func Has(items []Item, part molten.AgentPart) bool {
	return slices.ContainsFunc(items, func(it Item) bool { return it.AgentPart == part })
}

// Set turns a part off for an agent, or on again, and returns what is off then.
func Set(dataDir string, blockId string, agent string, item Item, off bool) ([]Item, error) {
	if !item.Valid() || (off && !item.valid()) {
		return nil, fmt.Errorf("this name cannot be given to the agent")
	}
	return update(dataDir, blockId, agent, func(items []Item) []Item {
		rest := slices.DeleteFunc(slices.Clone(items), func(it Item) bool { return it.AgentPart == item.AgentPart })
		if off {
			rest = append(rest, item)
		}
		return rest
	})
}

// Replace writes the whole list for an agent.
func Replace(dataDir string, blockId string, agent string, items []Item) ([]Item, error) {
	return update(dataDir, blockId, agent, func([]Item) []Item { return items })
}

func update(dataDir string, blockId string, agent string, change func(items []Item) []Item) ([]Item, error) {
	if !molten.ValidAgentId(agent) {
		return nil, fmt.Errorf("invalid agent name %q", agent)
	}
	path, err := pathOf(dataDir, blockId)
	if err != nil {
		return nil, err
	}
	writeLock.Lock()
	defer writeLock.Unlock()
	// A file that cannot be read is written again: the developer is choosing now.
	all, _ := read(path)
	if all.Off == nil {
		all.Off = map[string][]Item{}
	}
	next := clean(change(all.Off[agent]))
	if len(next) == 0 {
		delete(all.Off, agent)
	} else {
		all.Off[agent] = next
	}
	if len(all.Off) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		return nil, nil
	}
	return next, write(path, all)
}

func write(path string, all choices) error {
	data, err := json.Marshal(all)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return err
	}
	// CreateTemp makes an owner-only file.
	tmp, err := os.CreateTemp(dir, tempFileMatch)
	if err != nil {
		return err
	}
	_, err = tmp.Write(data)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), fileMode)
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// Forget removes a closed terminal's choices.
func Forget(dataDir string, blockId string) {
	path, err := pathOf(dataDir, blockId)
	if err != nil {
		return
	}
	writeLock.Lock()
	defer writeLock.Unlock()
	os.Remove(path)
}
