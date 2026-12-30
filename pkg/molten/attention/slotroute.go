// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
)

// The heavy-work slots from a terminal (#2767, FR-SHELL-161): `molten slot run`, `acquire` and `release` ask wavesrv's
// broker (pkg/molten/resources) for a place. This is where a request learns whose it is: the broker knows processes, the
// agent states know first names.

const (
	// The longest what a caller says about itself is kept: a kind is a word, a branch a git ref.
	maxSlotKind   = 32
	maxSlotBranch = 200
	// must match agentplan.MaxSubagentId
	maxSlotSubagent = 128
)

func isSlotCommand(command string) bool {
	switch command {
	case molten.SlotAcquireCommand, molten.SlotRenewCommand, molten.SlotReleaseCommand, molten.SlotFreeCommand:
		return true
	}
	return false
}

// slotEnv is what a slot command is answered with: the broker, the agents' runs as they are now, the workspace of a
// terminal, and the longest an acquire waits for its place to change before it answers again. A request that waits asks
// again each time it is answered: that is what renews its lease.
type slotEnv struct {
	broker      *resources.Broker
	runs        func() []molten.AgentRunInfo
	workspaceOf func(blockId string) string
	// knownProject tells whether a folder is a project MoltenTerm knows: a request's Dir that is none is dropped, and the
	// run goes by the rest of the priorities (#2986).
	knownProject func(dir string) bool
	wait         time.Duration
}

// systemSlotEnv is wavesrv's: its own broker and states, and the workspace the database says a block is in.
func systemSlotEnv() slotEnv {
	return slotEnv{broker: resources.DefaultBroker, runs: AgentRuns, workspaceOf: workspaceOfBlock, knownProject: KnownProject, wait: resources.SlotPollWait}
}

// KnownProject tells whether dir is the main checkout of a project a workspace is linked to.
func KnownProject(dir string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return ProjectWorkspace(ctx, dir) != ""
}

func workspaceOfBlock(blockId string) string {
	_, wsId, err := locateBlock(blockId)
	if err != nil {
		return ""
	}
	return wsId
}

func handleSlotCommand(ctx context.Context, env slotEnv, command string, caller localroute.Caller, data any) (any, error) {
	switch command {
	case molten.SlotAcquireCommand:
		req, err := slotRequest(data, caller, env)
		if err != nil {
			return nil, err
		}
		return slotAcquire(ctx, env.broker, req, env.wait), nil
	case molten.SlotRenewCommand:
		req, err := slotRequest(data, caller, env)
		if err != nil {
			return nil, err
		}
		return env.broker.Renew(req), nil
	case molten.SlotReleaseCommand:
		var req resources.SlotReleaseRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return resources.SlotReleased{Released: env.broker.Release(req.Id)}, nil
	case molten.SlotFreeCommand:
		var req resources.SlotFreeRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return env.broker.Free(req.Id), nil
	}
	return nil, fmt.Errorf("unknown slot command %q", command)
}

// slotAcquire asks for a place, or asks again for the one a request waits for. A place a request lost (it asked too late,
// or wavesrv started again) is asked for anew: the answer then names the new one.
func slotAcquire(ctx context.Context, broker *resources.Broker, req resources.SlotRequest, wait time.Duration) resources.SlotStatus {
	if req.Id == "" {
		return broker.Enter(req)
	}
	if req.Small {
		wait = min(wait, resources.SmallPollWait)
	}
	waitCtx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	st := broker.Watch(waitCtx, req.Id, req.Seen)
	if st.State != resources.SlotGone {
		return st
	}
	req.Id, req.Seen = "", ""
	return broker.Enter(req)
}

// slotRequest reads what the wrapper asks and puts what wavesrv knows of it in its place: the terminal is the one the
// caller's token was issued to, never the one the request names, its workspace the database's, and the agent's first name
// the states' own.
func slotRequest(data any, caller localroute.Caller, env slotEnv) (resources.SlotRequest, error) {
	var req resources.SlotRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return req, err
	}
	var agentRuns []molten.AgentRunInfo
	if env.runs != nil {
		agentRuns = env.runs()
	}
	req.Holder = nameSlotHolder(req.Holder, caller, agentRuns, env.workspaceOf)
	req.Holder.Dir = cleanSlotDir(req.Holder.Dir, env.knownProject)
	// The developer's priority and the place over the ceiling are the window's to ask (#2768): a terminal's request is an
	// agent's, whatever its JSON says.
	req.Developer, req.Over = false, false
	return req, nil
}

// cleanSlotDir keeps the project folder a terminal named when it is a clean absolute path MoltenTerm knows as a project,
// "" otherwise.
func cleanSlotDir(dir string, known func(dir string) bool) string {
	if dir == "" || !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || known == nil || !known(dir) {
		return ""
	}
	return dir
}

func nameSlotHolder(h resources.Holder, caller localroute.Caller, runs []molten.AgentRunInfo, workspaceOf func(blockId string) string) resources.Holder {
	h.BlockId = caller.BlockId
	h.WorkspaceId = ""
	if h.BlockId != "" && workspaceOf != nil {
		h.WorkspaceId = workspaceOf(h.BlockId)
	}
	h.Agent = agentNameFor(h, runs)
	h.Subagent = cleanSubagentId(h.Subagent)
	h.Ticket = max(h.Ticket, 0)
	h.Kind = cutText(h.Kind, maxSlotKind)
	h.Branch = cutText(h.Branch, maxSlotBranch)
	// A run inside an agent's terminal finishes what the agent works on: it goes before a new agent of its priority. Only
	// wavesrv says so, never the request.
	h.Finishing = h.Agent != ""
	return h
}

// cleanSubagentId keeps a sub-agent's id when it is one (letters, digits, dashes and underscores, at most maxSlotSubagent:
// Claude Code's agent ids and Codex's thread ids), "" otherwise: it is shown in lists and words, and is nobody's name.
func cleanSubagentId(id string) string {
	if id == "" || len(id) > maxSlotSubagent {
		return ""
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return ""
		}
	}
	return id
}

// agentNameFor is the first name of the agent that runs the command: the run whose process is the one the wrapper found
// among its parents, else the run of the terminal it ran in. Nobody's word is taken for a name.
func agentNameFor(h resources.Holder, runs []molten.AgentRunInfo) string {
	if h.AgentPid > 0 {
		for _, run := range runs {
			if run.Running && run.Pid == h.AgentPid && run.FirstName != "" {
				return run.FirstName
			}
		}
	}
	if h.BlockId == "" {
		return ""
	}
	for _, run := range runs {
		if run.Running && run.BlockId == h.BlockId {
			return run.FirstName
		}
	}
	return ""
}

func cutText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return strings.ToValidUTF8(text[:limit], "")
}
