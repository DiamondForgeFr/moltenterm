// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The workspace task checkpoint (FR-CONT-007, pkg/molten/agentcontinuity/checkpoint) reads the session of a pane
// whether or not its companion is open: a SessionReader follows the transcript the same way, read-only, and
// LinkedSession tells which transcript is the pane's without claiming it. Brokk's session reads his the same way.
// The transcript is read once whoever follows it (transcript.go, #2841): a SessionReader is a handle on the shared
// follower and session, and keeps no diff unless a companion holds the transcript too.

// At most this many chunks (tailChunkMax each) are read per Poll: a burst is caught up over the next polls.
const readerMaxChunks = 8

// SessionReader follows one transcript for its digest.
type SessionReader struct {
	Agent   string
	Path    string
	adapter Adapter
	handle  *transcriptHandle
}

// OpenSessionReader checks the path is a session of the agent (under its session folder, in its layout) and opens it.
func OpenSessionReader(agent string, path string) (*SessionReader, error) {
	adapter := AdapterFor(agent)
	if adapter == nil {
		return nil, fmt.Errorf("no transcript reader for %s", molten.AgentDisplayName(agent))
	}
	return OpenAdapterSessionReader(adapter, path)
}

// OpenAdapterSessionReader is OpenSessionReader with a given adapter (its roots: tests use their own).
func OpenAdapterSessionReader(adapter Adapter, path string) (*SessionReader, error) {
	resolved, err := ValidateSessionPath(adapter, path)
	if err != nil {
		return nil, err
	}
	h, err := sharedTranscripts.acquire(adapter, resolved, false, false)
	if err != nil {
		return nil, err
	}
	return &SessionReader{Agent: adapter.Id(), Path: resolved, adapter: adapter, handle: h}, nil
}

// withSession runs fn on the session with the transcript's lock held; false when the reader is closed.
func (r *SessionReader) withSession(fn func(s *Session)) bool {
	if r.handle == nil {
		return false
	}
	s, unlock := r.handle.lockSession()
	defer unlock()
	fn(s)
	return true
}

// Poll reads what was appended since the last call (by this reader or another that follows the transcript) and returns
// the session's digest.
func (r *SessionReader) Poll() (SessionDigest, error) {
	if r.handle == nil {
		return SessionDigest{}, fmt.Errorf("the session reader is closed")
	}
	if res := r.handle.sync(readerMaxChunks); res.err != nil {
		return SessionDigest{}, res.err
	}
	var d SessionDigest
	r.withSession(func(s *Session) { d = s.Digest() })
	if d.Id == "" && r.adapter.Id() == molten.AgentIdClaude {
		// Claude Code names the transcript after its session.
		d.Id = strings.TrimSuffix(filepath.Base(r.Path), ".jsonl")
	}
	return d, nil
}

// LatestAnswer is the last answer read by Poll, for a surface that shows what the agent said (Brokk's field, #2028).
func (r *SessionReader) LatestAnswer() (AnswerView, bool) {
	return r.AnswerAt(0)
}

// AnswerAt is the answer of one turn read by Poll (Brokk's window reads a first answer to its end once a second message
// started a newer turn, #2033); false when the turn is not held any more.
func (r *SessionReader) AnswerAt(index int) (AnswerView, bool) {
	var view AnswerView
	var ok bool
	r.withSession(func(s *Session) { view, ok = s.Answer(index) })
	return view, ok
}

// PendingCalls is how many calls of the agent read by Poll wait for their result: a running tool, or a question to the
// user (a permission). None: the agent sits at its prompt (Brokk's session, #2257).
func (r *SessionReader) PendingCalls() int {
	n := 0
	r.withSession(func(s *Session) { n = len(s.Pending()) })
	return n
}

// TurnOpen: a turn read by Poll started, or the agent wrote in it, and its end is not recorded: the agent may be
// generating between two calls, so it is not at its prompt (#2257).
func (r *SessionReader) TurnOpen() bool {
	open := false
	r.withSession(func(s *Session) { open = s.turnOpen })
	return open
}

// TurnUnanswered: the open turn read by Poll holds the developer's message and no record of the agent after it (#3097).
func (r *SessionReader) TurnUnanswered() bool {
	unanswered := false
	r.withSession(func(s *Session) { unanswered = s.turnUnanswered })
	return unanswered
}

// DialogEnds tells the times of the records read by Poll that say a dialog of the agent's ended (Session.DialogEnds).
func (r *SessionReader) DialogEnds() (dialogEnd int64, resultEnd int64) {
	r.withSession(func(s *Session) { dialogEnd, resultEnd = s.DialogEnds() })
	return dialogEnd, resultEnd
}

func (r *SessionReader) Close() {
	if r.handle != nil {
		r.handle.release()
		r.handle = nil
	}
}

// LinkedSession tells which transcript belongs to the agent running in a block: the one its companion follows, else
// its hook's report, the user's pick, or the only session discovery can link without asking. Nothing is claimed.
func (m *Manager) LinkedSession(blockId string) (string, string, bool) {
	if m.runOf == nil {
		return "", "", false
	}
	run, ok := m.runOf(blockId)
	if !ok {
		return "", "", false
	}
	if w := m.watcher(blockId); w != nil {
		if agent, path := w.linkedPath(); path != "" && agent == run.Agent {
			return agent, path, true
		}
	}
	if report, ok := m.report(blockId); ok && report.agent == run.Agent && !report.at.Before(time.UnixMilli(run.Started).Add(-reportSlack)) {
		if report.pending {
			return "", "", false
		}
		return report.agent, report.path, true
	}
	if pick, ok := m.pick(blockId); ok && pick.agent == run.Agent && pick.started == run.Started {
		return pick.agent, pick.path, true
	}
	return m.discoverLinked(blockId, run)
}

// PendingSession tells the transcript the agent's own hook reported for the run in a block before the agent wrote it (a new
// session, #3097), which LinkedSession does not give. Only a report of this terminal's hook, for this run, is one.
func PendingSession(blockId string) (string, string, bool) {
	m := defaultManager
	if m == nil {
		return "", "", false
	}
	return m.PendingSession(blockId)
}

func (m *Manager) PendingSession(blockId string) (string, string, bool) {
	if m.runOf == nil {
		return "", "", false
	}
	run, ok := m.runOf(blockId)
	if !ok {
		return "", "", false
	}
	report, ok := m.report(blockId)
	if !ok || !report.pending || report.agent != run.Agent || report.at.Before(time.UnixMilli(run.Started).Add(-reportSlack)) {
		return "", "", false
	}
	return report.agent, report.path, true
}

func (m *Manager) discoverLinked(blockId string, run molten.AgentRunInfo) (string, string, bool) {
	path, _ := m.discoverCandidate(blockId, run)
	if path == "" {
		return "", "", false
	}
	return run.Agent, path, true
}

// discoverCandidate is discovery's answer for the block: the session it may link without asking, or ambiguous when
// sessions of the folder could be the block's and it cannot tell which (the user picks).
func (m *Manager) discoverCandidate(blockId string, run molten.AgentRunInfo) (path string, ambiguous bool) {
	adapter := m.adapterFor(run.Agent)
	if adapter == nil || m.blockInfo == nil {
		return "", false
	}
	info, err := m.blockInfo(blockId)
	if err != nil || info.remote || info.cwd == "" {
		return "", false
	}
	var free []Candidate
	written := 0
	for _, c := range adapter.Discover(info.cwd, time.UnixMilli(run.Started)) {
		c.Path = canonicalPath(c.Path)
		if c.Modified >= run.Started {
			written++
		}
		if !m.takenByOther(blockId, c.Path) {
			free = append(free, c)
		}
	}
	if m.now().Sub(time.UnixMilli(run.Started)) < resumeGrace {
		written = 0
	}
	chosen, ambiguous := chooseCandidate(free, written, run.Started, m.sameFolderRuns(run.Agent, info.cwd))
	if chosen == nil || ambiguous {
		return "", ambiguous
	}
	resolved, err := ValidateSessionPath(adapter, chosen.Path)
	if err != nil {
		return "", false
	}
	return resolved, false
}

// linkedPath is the session the companion follows, unless it is only a guess: the other readers (the task
// checkpoint) must not take another terminal's session for this one's.
func (w *watcher) linkedPath() (string, string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	if w.linkedBy == LinkGuessed || w.earlier {
		// An earlier session the user looks at is not the one the agent runs: the hook's report tells that one.
		return w.agent, ""
	}
	return w.agent, w.path
}

// LinkedSession is the companion's answer for wavesrv's manager; false before Start.
func LinkedSession(blockId string) (string, string, bool) {
	m := defaultManager
	if m == nil {
		return "", "", false
	}
	return m.LinkedSession(blockId)
}
