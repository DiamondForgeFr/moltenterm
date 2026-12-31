// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"log"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// What the command that resumes an agent loses of the options it was started with (#3177): the same table and sentences as
// a restart's (restartloss.go), told once the agent is gone. A terminal that closes reads them from its agent, which still
// runs (reopen.go). A lead that no longer runs cannot be read any more, so the options of every agent of a local terminal are
// noted while it runs, in its terminal's meta, which no terminal can write (metaguard). Names only, never a value.

const (
	optionNotesEvery   = 5 * time.Second
	optionNotesTimeout = 5 * time.Second
)

// AgentOptions is what AgentOptionsMetaKey holds: the options of the last run of the terminal.
type AgentOptions struct {
	Agent  string   `json:"agent"`
	Names  []string `json:"names,omitempty"`
	Limits []string `json:"limits,omitempty"`
	Others int      `json:"others,omitempty"`
	Unread bool     `json:"unread,omitempty"`
}

// ResumeLosses says what resuming the agent called name loses of flags, "" when it loses nothing.
func ResumeLosses(name string, flags agentlaunch.StartFlags) (string, *uimsg.Text) {
	var text *uimsg.Text
	var english []string
	for _, loss := range flagLosses(name, flags, resumeWords) {
		text = thenText(text, loss.text)
		english = append(english, loss.english)
	}
	return strings.Join(english, " "), text
}

// NotedOptions is what the terminal's meta tells of the options its last agent was started with: unread when it tells
// nothing, or something of another agent.
func NotedOptions(meta waveobj.MetaMapType, agent string) agentlaunch.StartFlags {
	unread := agentlaunch.StartFlags{Unread: true}
	raw := meta[molten.AgentOptionsMetaKey]
	if raw == nil {
		return unread
	}
	var noted AgentOptions
	if err := utilfn.ReUnmarshal(&noted, raw); err != nil {
		return unread
	}
	if noted.Unread || noted.Agent != agent {
		return unread
	}
	return agentlaunch.StartFlags{Names: noted.Names, Limits: noted.Limits, Others: noted.Others}
}

// optionNotes notes each run's options, in one write at most: none when the terminal's note already says the same.
type optionNotes struct {
	starts      func() map[string]int64
	run         func(blockId string) (molten.AgentRunInfo, bool)
	readArgs    func(pid int32) (string, []string)
	integration func(blockId string) (molten.AgentIntegrationReport, bool)
	save        func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error

	lock  sync.Mutex
	noted map[string]notedRun
}

type notedRun struct {
	// start: the run that was last looked at (attention.AgentRunStarts); done: its options are noted.
	start int64
	done  bool
	// saved: what the terminal's note says, nil while this process wrote none.
	saved *AgentOptions
}

func (n *optionNotes) pass(ctx context.Context) {
	noted := map[string]notedRun{}
	for blockId, start := range n.starts() {
		last := n.noted[blockId]
		if last.start != start || !last.done {
			last = n.look(ctx, blockId, start, last)
		}
		noted[blockId] = last
	}
	n.keep(noted)
}

// look notes the options of a run that is not noted yet. One whose process is not known, or that is already over, is noted
// as unread: the note of the run before it must not pass for its own.
func (n *optionNotes) look(ctx context.Context, blockId string, start int64, last notedRun) notedRun {
	cur := notedRun{start: start, saved: last.saved}
	run, ok := n.run(blockId)
	alive := ok && run.Running
	if alive && run.Pid <= 0 && last.start != start {
		// The process tree finds a new run's process a moment after its command: it has until the next pass.
		return cur
	}
	options := AgentOptions{Agent: run.Agent, Unread: true}
	if alive {
		flags := startFlags(blockId, run.Agent, run.Pid, n.readArgs, n.integration)
		options = AgentOptions{Agent: run.Agent, Names: flags.Names, Limits: flags.Limits, Others: flags.Others, Unread: flags.Unread}
	}
	if cur.saved == nil || !reflect.DeepEqual(*cur.saved, options) {
		err := n.save(ctx, blockId, waveobj.MetaMapType{molten.AgentOptionsMetaKey: options})
		// A terminal deleted without its close event is still among the runs: there is nothing left to note.
		if err != nil && !errors.Is(err, wstore.ErrNotFound) {
			log.Printf("molten: noting the start options of the agent of block %s: %v\n", blockId, err)
			return cur
		}
	}
	cur.saved, cur.done = &options, true
	return cur
}

func (n *optionNotes) keep(noted map[string]notedRun) {
	n.lock.Lock()
	defer n.lock.Unlock()
	n.noted = noted
}

func (n *optionNotes) current(blockId string) bool {
	start, known := n.starts()[blockId]
	if !known {
		return true
	}
	n.lock.Lock()
	defer n.lock.Unlock()
	last := n.noted[blockId]
	return last.done && last.start == start
}

// OptionsNoteCurrent tells whether the terminal's note is of its last run, not of the one before while that run waits to be
// noted. A terminal this process saw no run in keeps the note it was left with: the runs' numbers start again with each
// launch of MoltenTerm, so none is saved.
func OptionsNoteCurrent(blockId string) bool {
	return defaultOptionNotes.current(blockId)
}

func (n *optionNotes) loop() {
	defer func() {
		panichandler.PanicHandler("molten:termupdate:optionnotes", recover())
	}()
	ticker := time.NewTicker(optionNotesEvery)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), optionNotesTimeout)
		n.pass(ctx)
		cancel()
	}
}

var defaultOptionNotes = makeOptionNotes()

func makeOptionNotes() *optionNotes {
	return &optionNotes{
		starts:      attention.AgentRunStarts,
		run:         attention.AgentRun,
		readArgs:    readProcessArgs,
		integration: attention.AgentIntegration,
		save: func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error {
			return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), meta, false)
		},
	}
}
