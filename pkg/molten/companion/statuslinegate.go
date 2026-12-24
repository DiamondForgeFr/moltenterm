// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/usage"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Claude Code may run its status line several times a second (FR-PERF-012, DS-PERF-011): wavesrv handles at most one
// relay report a second per pane. A report within that second is not lost: the latest one waits and is handled when
// the second is over, so the gauges always end on the last windows the relay read.

const statusLineMinGap = time.Second

type statusLineGate struct {
	last     time.Time
	pending  *molten.AgentStatusLineRequest
	timerSet bool
}

// HandleStatusLine is what a relay report runs. Kept tells the relay whether the windows are kept (plan usage shown).
func (m *Manager) HandleStatusLine(req molten.AgentStatusLineRequest) (molten.AgentStatusLineResponse, error) {
	if req.BlockId == "" {
		return molten.AgentStatusLineResponse{}, fmt.Errorf("molten agent statusline must run in a MoltenTerm terminal")
	}
	// The model and effort level are the pane's header (#549), shown whatever the plan usage setting; the agent
	// states store only marks a change.
	if m.setSettings != nil {
		m.setSettings(req.BlockId, molten.AgentIdClaude, molten.AgentSettings{Model: req.Model, ModelName: req.ModelName, Effort: req.Effort, Provider: molten.CleanProviderHost(req.Provider)})
	}
	m.noteContext(req)
	// A session behind another provider (FR-AGC-008) has no Anthropic plan: its windows, if any, are not the plan's.
	if req.Provider != "" || !usage.GaugesOn(m.currentSettings(), "claude") {
		return molten.AgentStatusLineResponse{Kept: false}, nil
	}
	now, delay := m.admitStatusLine(req)
	if now {
		if err := m.RecordStatusLine(req); err != nil {
			return molten.AgentStatusLineResponse{}, err
		}
		return molten.AgentStatusLineResponse{Kept: true}, nil
	}
	if delay > 0 {
		time.AfterFunc(delay, func() { m.flushStatusLine(req.BlockId) })
	}
	return molten.AgentStatusLineResponse{Kept: true}, nil
}

// admitStatusLine tells whether a report is handled now; if not, it waits as the block's pending one, and delay > 0
// asks the caller to start the timer that handles it.
func (m *Manager) admitStatusLine(req molten.AgentStatusLineRequest) (bool, time.Duration) {
	m.lock.Lock()
	defer m.lock.Unlock()
	now := m.now()
	g := m.statusLines[req.BlockId]
	if g == nil {
		g = &statusLineGate{}
		m.statusLines[req.BlockId] = g
	}
	since := now.Sub(g.last)
	if g.last.IsZero() || since >= m.statusLineGap || since < 0 {
		g.last = now
		g.pending = nil
		return true, 0
	}
	g.pending = &req
	if g.timerSet {
		return false, 0
	}
	g.timerSet = true
	return false, m.statusLineGap - since
}

func (m *Manager) takePendingStatusLine(blockId string) *molten.AgentStatusLineRequest {
	m.lock.Lock()
	defer m.lock.Unlock()
	g := m.statusLines[blockId]
	if g == nil {
		return nil
	}
	g.timerSet = false
	pending := g.pending
	g.pending = nil
	if pending != nil {
		g.last = m.now()
	}
	return pending
}

func (m *Manager) flushStatusLine(blockId string) {
	defer func() {
		panichandler.PanicHandler("molten:companion:statusline", recover())
	}()
	pending := m.takePendingStatusLine(blockId)
	if pending == nil {
		return
	}
	m.RecordStatusLine(*pending)
}
