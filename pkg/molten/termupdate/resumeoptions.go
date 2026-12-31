// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"log"
	"strings"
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

// AgentOptions is what AgentOptionsMetaKey holds.
type AgentOptions struct {
	Agent string `json:"agent"`
	// At: when they were noted, in Unix milliseconds. A first name taken later is another run's, whose options were not noted.
	At     int64    `json:"at"`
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
// nothing, or something of another run.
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
	if noted.Unread || noted.Agent != agent || noted.At < int64(meta.GetFloat(molten.AgentFirstNameAtMetaKey, 0)) {
		return unread
	}
	return agentlaunch.StartFlags{Names: noted.Names, Limits: noted.Limits, Others: noted.Others}
}

// optionNotes notes each run's options once.
type optionNotes struct {
	runs        func() []molten.AgentRunInfo
	readArgs    func(pid int32) (string, []string)
	integration func(blockId string) (molten.AgentIntegrationReport, bool)
	save        func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error
	now         func() time.Time

	// seen: the runs of the last pass by terminal, and whether their options are noted.
	seen map[string]notedRun
}

type notedRun struct {
	key  string
	done bool
}

func (n *optionNotes) pass(ctx context.Context) {
	seen := map[string]notedRun{}
	for _, run := range n.runs() {
		if !run.Running || run.Pid <= 0 {
			continue
		}
		cur := notedRun{key: fmt.Sprintf("%d:%d:%s:%s", run.Pid, run.PidStartMs, run.Agent, run.FirstName)}
		last := n.seen[run.BlockId]
		if last.key == cur.key {
			cur.done = last.done || n.note(ctx, run)
		}
		// A run seen for the first time waits for the next pass: its first name is saved a moment after it starts, and a
		// note older than the name reads as another run's.
		seen[run.BlockId] = cur
	}
	n.seen = seen
}

func (n *optionNotes) note(ctx context.Context, run molten.AgentRunInfo) bool {
	flags := startFlags(run.BlockId, run.Agent, run.Pid, n.readArgs, n.integration)
	noted := AgentOptions{Agent: run.Agent, At: n.now().UnixMilli(), Names: flags.Names, Limits: flags.Limits, Others: flags.Others, Unread: flags.Unread}
	if err := n.save(ctx, run.BlockId, waveobj.MetaMapType{molten.AgentOptionsMetaKey: noted}); err != nil {
		log.Printf("molten: noting the start options of the agent of block %s: %v\n", run.BlockId, err)
		return false
	}
	return true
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

func makeOptionNotes() *optionNotes {
	return &optionNotes{
		runs:        attention.AgentRuns,
		readArgs:    readProcessArgs,
		integration: attention.AgentIntegration,
		save: func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error {
			return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), meta, false)
		},
		now: time.Now,
	}
}
