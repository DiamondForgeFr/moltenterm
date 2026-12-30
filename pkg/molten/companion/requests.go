// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"errors"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The requests of a conversation (FR-CONV-007, #3166): which of the messages a session holds are lines MoltenTerm typed,
// as its own records say. The rule that ties a record to a message is agentrequest's (match.go there); this file gives it
// what was read of the session, and the window what it found. The requests come beside the turns, whole at every answer
// like the sub-agents: they change with no new record of the transcript (an outcome line is written), and a transcript two
// terminals read is not the same conversation in both.

// requestsLookEvery is how often the records are looked at when neither they nor the messages changed: an outcome line may
// have been written since.
const requestsLookEvery = time.Second

// ConvRequest is one request as its entry shows it. must match frontend/moltenterm-shell/conversation/request-model.ts
type ConvRequest struct {
	Id string `json:"id"`
	agentrequest.Request
	// To: the first name of the agent it was typed for.
	To      string                `json:"to,omitempty"`
	At      int64                 `json:"at"`
	Outcome *agentrequest.Outcome `json:"outcome,omitempty"`
	// Gone: the whole request is no longer kept.
	Gone bool `json:"gone,omitempty"`
}

// ConvRequests is what the message of a key is made of: the requests, then the developer's own words after them. must
// match frontend/moltenterm-shell/conversation/request-model.ts
type ConvRequests struct {
	Key      string        `json:"key"`
	Requests []ConvRequest `json:"requests"`
	Rest     string        `json:"rest,omitempty"`
}

// ConversationRequestView is a whole request, for its unfolded entry. must match
// frontend/moltenterm-shell/conversation/request-model.ts
type ConversationRequestView struct {
	// Request: absent once the whole request is no longer kept.
	Request *agentrequest.Kept `json:"request,omitempty"`
}

// requestLook is what the watcher knows of its conversation's requests, guarded by the watcher's lock.
type requestLook struct {
	list []ConvRequests
	rev  int64

	seen     requestSeen
	storeRev int64
	at       time.Time
}

// requestSeen changes with what the matching rule reads of the session.
type requestSeen struct {
	path, agent string
	from, run   int64
	sure        bool
	count       int
	last        string
}

func itemOffset(key string) (int64, bool) {
	rest, ok := strings.CutPrefix(key, "o")
	if !ok {
		return 0, false
	}
	digits, _, _ := strings.Cut(rest, ".")
	off, err := strconv.ParseInt(digits, 10, 64)
	return off, err == nil && off >= 0
}

// noteUserDropped: a message of the developer left the memory, so the timeline no longer holds every one from its start.
func (tl *Timeline) noteUserDropped(item *ConvItem) {
	if off, ok := itemOffset(item.Key); ok && item.Kind == ConvUser {
		tl.userFrom = max(tl.userFrom, off+1)
	}
}

// developerMessages gives the messages of the developer the timeline holds, oldest first, and the offset it holds every
// one from.
func (tl *Timeline) developerMessages() (int64, []agentrequest.Message) {
	from := max(tl.firstOff, tl.userFrom, 0)
	var messages []agentrequest.Message
	for _, turn := range tl.turns {
		for _, item := range turn.items {
			if item.Kind != ConvUser {
				continue
			}
			off, ok := itemOffset(item.Key)
			if !ok || off < from {
				continue
			}
			messages = append(messages, agentrequest.Message{Key: item.Key, Offset: off, At: item.At, Text: item.Text, Images: len(item.Images)})
		}
	}
	return from, messages
}

// requestRead says which session the watcher shows. The caller holds the watcher's lock and the session's.
func (w *watcher) requestRead() agentrequest.Read {
	return agentrequest.Read{BlockId: w.blockId, Agent: w.agent, Session: transcriptSessionId(w.path), Run: w.runStarted,
		Sure: !w.earlier && (w.linkedBy == LinkHook || w.linkedBy == LinkProcess)}
}

// readForRequests reads what the matching rule needs of the session, its timeline's messages included. The caller holds
// the watcher's lock and the session's.
func (w *watcher) readForRequests() (agentrequest.Read, bool) {
	if w.session == nil || w.path == "" || w.linkedBy == LinkGuessed {
		return agentrequest.Read{}, false
	}
	tl := w.session.Timeline()
	if tl == nil {
		return agentrequest.Read{}, false
	}
	read := w.requestRead()
	read.From, read.Messages = tl.developerMessages()
	return read, true
}

// syncRequests looks for the requests of the conversation, for the loop to tell the windows of a change.
func (w *watcher) syncRequests() {
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	w.matchRequests()
}

// matchRequests gives the requests of the conversation as it is now. It looks for them again when its messages or the
// records changed, and once in a while for an outcome line. The caller holds the watcher's lock and the session's, and an
// answer takes its messages under the same hold: one read of the session after its requests were looked for would show a
// line MoltenTerm typed as the developer's. The records take no lock of the companion, so the order is always this one.
func (w *watcher) matchRequests() []ConvRequests {
	store := w.m.requests
	if store == nil {
		return nil
	}
	look := &w.requests
	read, ok := w.readForRequests()
	if !ok {
		look.seen = requestSeen{}
		look.set(nil)
		return nil
	}
	seen := requestSeen{path: w.path, agent: read.Agent, from: read.From, run: read.Run, sure: read.Sure, count: len(read.Messages)}
	if n := len(read.Messages); n > 0 {
		seen.last = read.Messages[n-1].Key
	}
	now := w.m.now()
	if look.seen == seen && look.storeRev == store.Rev(w.blockId) && now.Sub(look.at) < requestsLookEvery {
		return look.list
	}
	found := store.Match(read)
	look.seen, look.storeRev, look.at = seen, store.Rev(w.blockId), now
	look.set(convRequests(read.Messages, found))
	return look.list
}

func (look *requestLook) set(list []ConvRequests) {
	if !reflect.DeepEqual(look.list, list) {
		look.list, look.rev = list, look.rev+1
	}
}

func convRequests(messages []agentrequest.Message, found map[string]agentrequest.Found) []ConvRequests {
	var rtn []ConvRequests
	for _, msg := range messages {
		f, ok := found[msg.Key]
		if !ok {
			continue
		}
		of := ConvRequests{Key: msg.Key, Rest: f.Rest}
		for _, rec := range f.Records {
			of.Requests = append(of.Requests, ConvRequest{Id: rec.Id, Request: rec.Request, To: rec.To, At: rec.At, Outcome: rec.Outcome, Gone: rec.Gone})
		}
		rtn = append(rtn, of)
	}
	return rtn
}

// pageRequests gives the requests of a page of earlier turns.
func (w *watcher) pageRequests(page *ConversationEarlier) {
	store := w.m.requests
	if store == nil || len(page.messages) == 0 {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	read, ok := w.readForRequests()
	if !ok || w.path != page.path {
		return
	}
	read.From, read.Messages = page.from, page.messages
	page.Requests = convRequests(page.messages, store.Match(read))
}

// requestPane is what the typing path notes of a terminal's session just before it types (agentrequest.Pane): the session
// the agent's own hook reported, or the one its process holds open. A guess, a discovery and a session the developer picked
// say nothing sure of where a line goes, so the session is then left unknown.
func (m *Manager) requestPane(blockId string) agentrequest.Pane {
	var pane agentrequest.Pane
	if m.runOf != nil {
		if run, ok := m.runOf(blockId); ok {
			pane.Agent, pane.To, pane.Run = run.Agent, run.FirstName, run.Started
		}
	}
	r, ok := m.report(blockId)
	if !ok || !m.reportIsCurrent(blockId, r) || (pane.Agent != "" && pane.Agent != r.agent) {
		return pane
	}
	session := transcriptSessionId(r.path)
	if session == "" {
		return pane
	}
	info, err := os.Stat(r.path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return pane
	}
	pane.Agent, pane.Session = r.agent, session
	if err == nil {
		pane.Size = info.Size()
	}
	return pane
}

// reportedForRequests tells the records which session an agent MoltenTerm just started writes.
func (m *Manager) reportedForRequests(blockId string, agent string, path string) {
	if m.requests != nil {
		m.requests.Reported(blockId, agent, transcriptSessionId(path))
	}
}

func (m *Manager) requestsFor(blockId string, viewId string) (*agentrequest.Store, error) {
	if m.requests == nil || blockId == "" || viewId == "" || !m.leaseHeld(blockId, conversationLeaseId(viewId)) {
		return nil, errNotOpen()
	}
	return m.requests, nil
}

func errNoRequest() error {
	return uimsg.Errorf(uimsg.Make("conversation.request.none"), "no such request in the conversation")
}

// ConversationRequest gives a window of a conversation the whole of a request it shows.
func (m *Manager) ConversationRequest(blockId string, viewId string, id string) (ConversationRequestView, error) {
	store, err := m.requestsFor(blockId, viewId)
	if err != nil {
		return ConversationRequestView{}, err
	}
	whole, kept, err := store.Whole(blockId, id)
	if err != nil {
		return ConversationRequestView{}, errNoRequest()
	}
	if !kept {
		return ConversationRequestView{}, nil
	}
	return ConversationRequestView{Request: &whole}, nil
}

// ConversationRequestPicture gives it the picture of one of the request's comments.
func (m *Manager) ConversationRequestPicture(blockId string, viewId string, id string, n int) (ImageView, error) {
	store, err := m.requestsFor(blockId, viewId)
	if err != nil {
		return ImageView{}, err
	}
	data, mime, err := store.Picture(blockId, id, n)
	if err != nil {
		return ImageView{}, errNoImage()
	}
	return ImageView{Mime: mime, Data: data}, nil
}
