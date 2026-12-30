// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// The Processes view names coding agents by agent (FR-SHELL-011): Claude Code's process is named after its version
// (`2.1.283`, its binary being ~/.local/share/claude/versions/2.1.283), Gemini CLI's is `node`.

const agentProcCacheMax = 2048

var versionNameRegex = regexp.MustCompile(`^v?\d+\.\d+(\.\d+)?([-+.][0-9A-Za-z.-]*)?$`)

var agentRuntimes = map[string]bool{"node": true, "bun": true, "deno": true}

// Mistral Vibe runs in Python (#1680): python, python3, python3.12...
var pythonNameRegex = regexp.MustCompile(`^python(\d+(\.\d+)?)?$`)

// AgentProcessCandidate tells whether a process name may hide an agent; only those are looked at more closely.
func AgentProcessCandidate(command string) bool {
	base := filepath.Base(command)
	return versionNameRegex.MatchString(base) || agentRuntimes[base] || pythonNameRegex.MatchString(base)
}

// IsAgentRuntime tells whether a program is one that runs an agent written as a script (node, bun, deno, python).
func IsAgentRuntime(program string) bool {
	base := filepath.Base(program)
	return agentRuntimes[base] || pythonNameRegex.MatchString(base)
}

// MatchAgentProcess returns the agent a process runs, from its executable path and arguments.
func MatchAgentProcess(exe string, args []string) string {
	text := exe + "\x00" + strings.Join(args, "\x00")
	for _, kind := range AgentKinds {
		for _, hint := range kind.ProcessHints {
			if strings.Contains(text, hint) {
				return kind.Id
			}
		}
	}
	return ""
}

// AgentProcessLabel is what the Processes view shows for an agent's process: the agent's name, with the process name
// it replaces.
func AgentProcessLabel(agentId string, command string) string {
	return AgentDisplayName(agentId) + " (" + command + ")"
}

type agentProcCache struct {
	lock    sync.Mutex
	entries map[string]string
}

var defaultAgentProcCache = &agentProcCache{entries: map[string]string{}}

func (c *agentProcCache) get(key string) (string, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	label, ok := c.entries[key]
	return label, ok
}

func (c *agentProcCache) put(key string, label string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if len(c.entries) >= agentProcCacheMax {
		c.entries = map[string]string{}
	}
	c.entries[key] = label
}

// AgentProcessCommand renames an agent's process for the Processes view. read gives the process's executable path
// and arguments; it is only called for candidates, once per process key (the view refreshes every second, so the key
// should tell a reused pid apart: pid and parent pid).
func AgentProcessCommand(procKey string, command string, read func() (string, []string)) string {
	if !AgentProcessCandidate(command) {
		return command
	}
	key := procKey + "\x00" + command
	if label, ok := defaultAgentProcCache.get(key); ok {
		return label
	}
	label := command
	exe, args := read()
	if id := MatchAgentProcess(exe, args); id != "" {
		label = AgentProcessLabel(id, command)
	}
	defaultAgentProcCache.put(key, label)
	return label
}

// matchAgentName returns the agent whose command is the process's name (`claude`, `codex`...).
func matchAgentName(name string) string {
	base := filepath.Base(name)
	for _, kind := range AgentKinds {
		for _, c := range kind.Commands {
			if base == c {
				return kind.Id
			}
		}
	}
	return ""
}

var defaultAgentTreeCache = &agentProcCache{entries: map[string]string{}}

// AgentProcess is the coding agent found among a terminal's processes.
type AgentProcess struct {
	Agent   string
	Pid     int32
	StartMs int64
}

// FindAgentProcess returns the first process of the list (nearest to the shell first) that runs a coding agent: by
// its name, else, for a version-named process or a runtime (node, bun, deno), by its executable path and arguments,
// read once per process (pid and start time tell a reused pid apart).
func FindAgentProcess(procs []*proctree.Proc, read func(pid int32) (string, []string)) (AgentProcess, bool) {
	for _, p := range procs {
		if id := matchAgentName(p.Name); id != "" {
			return AgentProcess{Agent: id, Pid: p.Pid, StartMs: p.StartMs}, true
		}
		if !AgentProcessCandidate(p.Name) {
			continue
		}
		key := strconv.Itoa(int(p.Pid)) + "/" + strconv.FormatInt(p.StartMs, 10) + "\x00" + p.Name
		id, ok := defaultAgentTreeCache.get(key)
		if !ok {
			exe, args := read(p.Pid)
			id = MatchAgentProcess(exe, args)
			// An unreadable process (still starting, a slow read) is read again on the next pass.
			if exe != "" || len(args) > 0 {
				defaultAgentTreeCache.put(key, id)
			}
		}
		if id != "" {
			return AgentProcess{Agent: id, Pid: p.Pid, StartMs: p.StartMs}, true
		}
	}
	return AgentProcess{}, false
}

// callingAgentMaxDepth bounds the walk up from a command to the agent that runs it: a shell, maybe a wrapper or two.
const callingAgentMaxDepth = 32

// FindCallingAgent returns the nearest coding agent among pid's ancestors (#2514): the agent whose shell tool runs the
// command, even when that agent was itself started by another one. The walk ends at the terminal's edge: the pane's
// shell runs under wavesrv or a wsh job manager, and an agent above MoltenTerm itself (one that started a test
// instance, say) is not the terminal's.
func FindCallingAgent(table *proctree.Table, pid int32, read func(pid int32) (string, []string)) (AgentProcess, bool) {
	if table == nil {
		return AgentProcess{}, false
	}
	var ancestors []*proctree.Proc
	seen := map[int32]bool{pid: true}
	current := table.Get(pid)
	for i := 0; current != nil && i < callingAgentMaxDepth; i++ {
		if current.Ppid <= 0 || seen[current.Ppid] {
			break
		}
		seen[current.Ppid] = true
		current = table.Get(current.Ppid)
		if current == nil || isMoltenTermProcess(current.Name) {
			break
		}
		ancestors = append(ancestors, current)
	}
	return FindAgentProcess(ancestors, read)
}

// isMoltenTermProcess: wavesrv, or wsh under any of its names (wsh, wsh-<version>-<os>, molten), which holds the
// pane's shell as a job manager.
func isMoltenTermProcess(name string) bool {
	base := filepath.Base(name)
	return strings.HasPrefix(base, "wavesrv") || base == "wsh" || strings.HasPrefix(base, "wsh-") || base == "molten"
}
