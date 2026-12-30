// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"context"
	"log"
	"sync"
	"time"
)

// The one way a record is made (#3166): the typing path of MoltenTerm (pkg/molten/termupdate) calls Begin just before it
// pastes a line of MoltenTerm's in an agent's prompt, and Typed once the line went in. The paths that type the developer's
// own message (the conversation's field, Brokk's, a file given with a message) never call it. A command line that starts an
// agent with a prompt goes the same way, with Opening before the terminal opens and In once it did.

// Pane is what is known of the agent of a terminal just before a line is typed in it.
type Pane struct {
	// Agent: the CLI's id; To: the agent's first name.
	Agent string
	To    string
	// Session: the id of the transcript the agent writes, "" when it is not known for sure; Size: how long it is now, 0 when
	// the agent has not written it yet.
	Session string
	Size    int64
	// Run: when the agent's run started (ms).
	Run int64
}

type recorder struct {
	store *Store
	// paneOf reads the agent's session of a terminal; changed tells that a terminal has a new record.
	paneOf  func(blockId string) Pane
	changed func(blockId string)
}

var (
	liveLock sync.Mutex
	live     *recorder
)

// Start keeps the records under dataDir from now on; wavesrv calls it once, with the companion. Until then no record is
// made, and every message is an ordinary one.
func Start(dataDir string, paneOf func(blockId string) Pane, changed func(blockId string)) *Store {
	store := MakeStore(dataDir)
	SetLive(store, paneOf, changed)
	go store.sweepOn(time.NewTicker(sweepEvery).C)
	return store
}

// SetLive sets where the typing path records; a nil store records nothing. Start and the tests call it.
func SetLive(store *Store, paneOf func(blockId string) Pane, changed func(blockId string)) {
	liveLock.Lock()
	defer liveLock.Unlock()
	if store == nil {
		live = nil
		return
	}
	live = &recorder{store: store, paneOf: paneOf, changed: changed}
}

func current() *recorder {
	liveLock.Lock()
	defer liveLock.Unlock()
	return live
}

// Typing is a line about to be typed. Its zero value records nothing.
type Typing struct {
	r       *recorder
	req     Request
	blockId string
	pane    Pane
	at      int64
	opening bool
	line    string
}

// Begin notes the time and the transcript's size just before a line of MoltenTerm's is pasted in blockId. ctx says what
// the line is (With); a line nobody described is a plain request.
func Begin(ctx context.Context, blockId string) Typing {
	return beginOn(current(), ctx, blockId)
}

func beginOn(r *recorder, ctx context.Context, blockId string) Typing {
	if r == nil || blockId == "" {
		return Typing{}
	}
	req, _ := From(ctx)
	t := Typing{r: r, req: req, blockId: blockId, at: r.store.now().UnixMilli()}
	if r.paneOf != nil {
		t.pane = r.paneOf(blockId)
	}
	return t
}

// Typed records the line, once it is in the prompt of agent. submitted: Enter was pressed after it.
func (t Typing) Typed(agent string, line string, submitted bool) {
	if t.r == nil || agent == "" {
		return
	}
	rec := Record{Request: t.req, Agent: agent, To: t.pane.To, Session: t.pane.Session, Offset: t.pane.Size, Run: t.pane.Run,
		At: t.at, Submitted: submitted}
	if t.pane.Agent != agent || t.pane.Session == "" {
		rec.Session, rec.Offset = "", -1
	}
	rec.setLine(line)
	t.add(rec)
}

// Opening notes the time just before a terminal is opened with a command that starts agent on line, its first prompt.
func Opening(ctx context.Context, agent string, line string) Typing {
	return openingOn(current(), ctx, agent, line)
}

func openingOn(r *recorder, ctx context.Context, agent string, line string) Typing {
	if r == nil || agent == "" || line == "" {
		return Typing{}
	}
	req, _ := From(ctx)
	return Typing{r: r, req: req, at: r.store.now().UnixMilli(), opening: true, pane: Pane{Agent: agent}, line: line}
}

// In records the first prompt of the agent started in blockId.
func (t Typing) In(blockId string) {
	if t.r == nil || !t.opening || blockId == "" {
		return
	}
	t.blockId = blockId
	rec := Record{Request: t.req, Agent: t.pane.Agent, Offset: -1, At: t.at, Opening: true}
	rec.setLine(t.line)
	t.add(rec)
}

func (t Typing) add(rec Record) {
	if err := t.r.store.Add(t.blockId, rec); err != nil {
		log.Printf("molten agent request: the record of a typed line could not be written: %v\n", err)
		return
	}
	if t.r.changed != nil {
		t.r.changed(t.blockId)
	}
}
