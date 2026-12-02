// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"fmt"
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
)

func isSlotCommand(command string) bool {
	switch command {
	case molten.SlotAcquireCommand, molten.SlotRenewCommand, molten.SlotReleaseCommand:
		return true
	}
	return false
}

// handleSlotCommand answers a slot command with the broker given, the agents' runs as they are now and the longest an
// acquire waits for its place to change before it answers again. A request that waits asks again each time it is answered:
// that is what renews its lease.
func handleSlotCommand(ctx context.Context, broker *resources.Broker, runs func() []molten.AgentRunInfo, wait time.Duration, command string, caller localroute.Caller, data any) (any, error) {
	switch command {
	case molten.SlotAcquireCommand:
		req, err := slotRequest(data, caller, runs)
		if err != nil {
			return nil, err
		}
		return slotAcquire(ctx, broker, req, wait), nil
	case molten.SlotRenewCommand:
		req, err := slotRequest(data, caller, runs)
		if err != nil {
			return nil, err
		}
		return broker.Renew(req), nil
	case molten.SlotReleaseCommand:
		var req resources.SlotReleaseRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		return resources.SlotReleased{Released: broker.Release(req.Id)}, nil
	}
	return nil, fmt.Errorf("unknown slot command %q", command)
}

// slotAcquire asks for a place, or asks again for the one a request waits for. A place a request lost (it asked too late,
// or wavesrv started again) is asked for anew: the answer then names the new one.
func slotAcquire(ctx context.Context, broker *resources.Broker, req resources.SlotRequest, wait time.Duration) resources.SlotStatus {
	if req.Id == "" {
		return broker.Enter(req)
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
// caller's token was issued to, never the one the request names, and the agent's first name is the states' own.
func slotRequest(data any, caller localroute.Caller, runs func() []molten.AgentRunInfo) (resources.SlotRequest, error) {
	var req resources.SlotRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return req, err
	}
	var agentRuns []molten.AgentRunInfo
	if runs != nil {
		agentRuns = runs()
	}
	req.Holder = nameSlotHolder(req.Holder, caller, agentRuns)
	return req, nil
}

func nameSlotHolder(h resources.Holder, caller localroute.Caller, runs []molten.AgentRunInfo) resources.Holder {
	h.BlockId = caller.BlockId
	h.Agent = agentNameFor(h, runs)
	h.Ticket = max(h.Ticket, 0)
	h.Kind = cutText(h.Kind, maxSlotKind)
	h.Branch = cutText(h.Branch, maxSlotBranch)
	return h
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
