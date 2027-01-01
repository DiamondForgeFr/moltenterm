// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/convimage"
	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// The drafts of the terminals (#3197): one each, held here, kept in a private file so that a restart of the app loses none, and
// shown by every window. A window never says what the draft is, only what it changed in the text it showed: two windows, or a
// window and the terminal, never write over one another. Nothing of a draft is logged, and the event that tells of a change
// carries no text: a terminal hears the events.

// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
const (
	ConversationDraftCommand = "moltenconvdraft"
	ConversationDraftEvent   = "molten:conversationdraft"

	// Why what one side holds is not on the other one.
	// DraftBehindUnread: the text of the prompt cannot be read in this session. DraftBehindWaiting: it will be, once the prompt is
	// back. DraftBehindUnsent: a text written in the conversation could not go to the prompt.
	DraftBehindUnread  = "unread"
	DraftBehindWaiting = "waiting"
	DraftBehindUnsent  = "unsent"
)

const (
	draftDirName = "drafts"
	// maxDraftBytes bounds a draft: no prompt takes more.
	maxDraftBytes = agenteditor.MaxTextBytes
	// A file holds a few texts, each character of which JSON may write on six.
	maxDraftFile   = 32 * maxDraftBytes
	maxDraftImages = 64
	// maxDraftClients: the windows whose last words are remembered. A window that loads its page again is another one.
	maxDraftClients = 8
)

// draftBlockPattern: a terminal's id names a file.
var draftBlockPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// DraftText is a text of a window: one U+FFFC in Text for each of Images.
type DraftText struct {
	Text   string       `json:"text"`
	Images []DraftImage `json:"images,omitempty"`
}

// DraftEdit is what a window changed: Was, the text it and MoltenTerm agreed on, became Now. Seq counts the changes the window
// sent, and Heard is the last one it had an answer to: a change that arrived while its answer did not is never made twice.
type DraftEdit struct {
	Client string    `json:"client"`
	Seq    int64     `json:"seq"`
	Heard  int64     `json:"heard"`
	Was    DraftText `json:"was"`
	Now    DraftText `json:"now"`
}

// DraftRequest reads a terminal's draft. Edit: what the window changed first. Shows: the display the terminal just switched to
// (DraftToPrompt, DraftToField), which the draft follows.
type DraftRequest struct {
	BlockId string     `json:"blockid"`
	Edit    *DraftEdit `json:"edit,omitempty"`
	Shows   string     `json:"shows,omitempty"`
}

// DraftView is the draft as the windows show it. Rev grows with each change. Behind: a DraftBehind* code, "" when both sides hold
// the same.
type DraftView struct {
	Rev    int64        `json:"rev"`
	Text   string       `json:"text"`
	Images []DraftImage `json:"images,omitempty"`
	Behind string       `json:"behind,omitempty"`
}

// DraftChange is the data of ConversationDraftEvent.
type DraftChange struct {
	BlockId string `json:"blockid"`
	Rev     int64  `json:"rev"`
}

// cleaned is a window's text as a draft may hold it.
func (d DraftText) cleaned() (draftText, bool) {
	if len(d.Text) > maxDraftBytes || len(d.Images) > maxDraftImages {
		return draftText{}, false
	}
	text := plainText(d.Text)
	images := slices.Clone(d.Images)
	for i := range images {
		if images[i].Id != "" && !convimage.ValidId(images[i].Id) {
			return draftText{}, false
		}
	}
	return makeDraftText(text, images), true
}

type draftClient struct {
	id  string
	seq int64
	now draftText
}

type draftPane struct {
	state   draftState
	behind  string
	rev     int64
	saved   []byte
	clients []draftClient
	// turn counts the switches of the display. handing: a worker hands the draft over. poke tells it that something changed.
	turn    int
	handing bool
	poke    chan struct{}
	// edits counts the changes the windows made. vain: how many tries of the worker pressed keys to no end since sign was seen.
	edits int
	vain  int
	sign  handSign
}

type draftDesk struct {
	lock sync.Mutex
	// dir: where the drafts are kept, "" for nowhere.
	dir     string
	now     func() time.Time
	changed func(DraftChange)
	panes   map[string]*draftPane
	// images: the copies the drafts name, which the sweep of the copies leaves alone. It has a lock of its own, since a sweep asks
	// from another one's.
	images draftImages
}

type draftImages struct {
	lock sync.Mutex
	ids  map[string][]string
}

func (d *draftImages) set(blockId string, ids []string) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if len(ids) == 0 {
		delete(d.ids, blockId)
		return
	}
	d.ids[blockId] = ids
}

func (d *draftImages) has(blockId string, id string) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	return slices.Contains(d.ids[blockId], id)
}

func makeDraftDesk(dir string, now func() time.Time, changed func(DraftChange)) *draftDesk {
	return &draftDesk{dir: dir, now: now, changed: changed, panes: map[string]*draftPane{}, images: draftImages{ids: map[string][]string{}}}
}

func (d *draftDesk) paneLocked(blockId string) *draftPane {
	if p := d.panes[blockId]; p != nil {
		return p
	}
	// A revision is never one that a window heard of before a restart.
	p := &draftPane{rev: d.now().UnixMilli(), poke: make(chan struct{}, 1)}
	p.state, p.saved = d.load(blockId)
	// The message that was leaving when MoltenTerm stopped: nothing says that it left.
	p.state.cameBack(true)
	d.panes[blockId] = p
	d.images.set(blockId, imageIds(p.state))
	return p
}

func imageIds(s draftState) []string {
	var ids []string
	add := func(images []DraftImage) {
		for _, i := range images {
			if i.Id != "" {
				ids = append(ids, i.Id)
			}
		}
	}
	add(s.Draft.Images)
	if s.Out != nil {
		add(s.Out.Images)
	}
	return ids
}

// state is a copy: its texts are never changed in place.
func (d *draftDesk) state(blockId string) draftState {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).state
}

func (d *draftDesk) view(blockId string) DraftView {
	d.lock.Lock()
	defer d.lock.Unlock()
	return viewOf(d.paneLocked(blockId))
}

func viewOf(p *draftPane) DraftView {
	return DraftView{Rev: p.rev, Text: p.state.Draft.Text, Images: p.state.Draft.Images, Behind: p.behind}
}

// change is the one way to change a draft: it is kept before anyone is told.
func (d *draftDesk) change(blockId string, fn func(p *draftPane)) DraftView {
	view, told := d.changeLocked(blockId, fn)
	if told && d.changed != nil {
		d.changed(DraftChange{BlockId: blockId, Rev: view.Rev})
	}
	return view
}

func (d *draftDesk) changeLocked(blockId string, fn func(p *draftPane)) (DraftView, bool) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	was, behind := p.state.Draft, p.behind
	fn(p)
	d.save(blockId, p)
	d.images.set(blockId, imageIds(p.state))
	if was.same(p.state.Draft) && behind == p.behind {
		return viewOf(p), false
	}
	p.rev++
	return viewOf(p), true
}

func (d *draftDesk) update(blockId string, fn func(s *draftState)) {
	d.change(blockId, func(p *draftPane) { fn(&p.state) })
}

func (d *draftDesk) setBehind(blockId string, behind string) {
	d.change(blockId, func(p *draftPane) { p.behind = behind })
}

// edit makes a window's change; false: it cannot be a draft's.
func (d *draftDesk) edit(blockId string, e DraftEdit) (DraftView, bool) {
	was, ok := e.Was.cleaned()
	now, fits := e.Now.cleaned()
	if !ok || !fits {
		return d.view(blockId), false
	}
	return d.change(blockId, func(p *draftPane) {
		at := slices.IndexFunc(p.clients, func(c draftClient) bool { return c.id == e.Client })
		if at < 0 {
			if len(p.clients) >= maxDraftClients {
				p.clients = slices.Clone(p.clients[1:])
			}
			p.clients, at = append(p.clients, draftClient{id: e.Client}), len(p.clients)
		}
		c := &p.clients[at]
		if e.Seq <= c.seq {
			return
		}
		if c.seq > e.Heard {
			was = c.now
		}
		before := p.state.Draft
		p.state.edited(was, now)
		c.seq, c.now = e.Seq, now
		if !before.same(p.state.Draft) {
			p.edits++
		}
	}), true
}

// emptied settles the draft after a key that empties the prompt. It runs on the terminal's input path: with nothing known of the
// prompt, it does nothing.
func (d *draftDesk) emptied(blockId string, settle func(s *draftState)) {
	if s := d.state(blockId); s.Raw == "" && s.Next == nil {
		return
	}
	d.update(blockId, settle)
}

// forget: the terminal closed.
func (d *draftDesk) forget(blockId string) {
	d.lock.Lock()
	defer d.lock.Unlock()
	if p := d.panes[blockId]; p != nil {
		p.state = draftState{}
		p.nudge()
	}
	delete(d.panes, blockId)
	d.images.set(blockId, nil)
	if path := d.path(blockId); path != "" {
		os.Remove(path)
	}
}

func (p *draftPane) nudge() {
	select {
	case p.poke <- struct{}{}:
	default:
	}
}

// pokeAll tells the workers that an agent's state changed: theirs may take the draft now.
func (d *draftDesk) pokeAll() {
	d.lock.Lock()
	defer d.lock.Unlock()
	for _, p := range d.panes {
		if p.handing {
			p.nudge()
		}
	}
}

// heads: the draft goes there from now on. start: no worker does it yet.
func (d *draftDesk) heads(blockId string, dir string) (start bool) {
	d.change(blockId, func(p *draftPane) {
		p.state.Dir, p.behind = dir, ""
		p.turn++
		start = !p.handing
		p.handing = true
		p.nudge()
	})
	return start
}

// goal is where the draft goes, and the switch that said so.
func (d *draftDesk) goal(blockId string) (dir string, turn int) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	return p.state.Dir, p.turn
}

// counts: see draftPane.
func (d *draftDesk) counts(blockId string) (turn int, edits int) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	return p.turn, p.edits
}

// triedInVain adds more to the tries that pressed keys to no end, which start again once sign is another one.
func (d *draftDesk) triedInVain(blockId string, sign handSign, more int) int {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	if p.sign != sign {
		p.sign, p.vain = sign, 0
	}
	p.vain += more
	return p.vain
}

// turned: another switch came since turn.
func (d *draftDesk) turned(blockId string, turn int) bool {
	_, now := d.goal(blockId)
	return now != turn
}

// arrived ends the worker, unless another switch came since turn.
func (d *draftDesk) arrived(blockId string, turn int, behind string) (done bool) {
	d.change(blockId, func(p *draftPane) {
		if done = p.turn == turn; done {
			p.state.Dir, p.behind, p.handing = "", behind, false
		}
	})
	return done
}

// dropped: the worker ended before the draft arrived. The next switch starts another one.
func (d *draftDesk) dropped(blockId string) {
	d.change(blockId, func(p *draftPane) { p.handing = false })
}

func (d *draftDesk) poked(blockId string) <-chan struct{} {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).poke
}

// The files.

func (d *draftDesk) path(blockId string) string {
	if d.dir == "" || !draftBlockPattern.MatchString(blockId) {
		return ""
	}
	return filepath.Join(d.dir, blockId+".json")
}

func (d *draftDesk) load(blockId string) (draftState, []byte) {
	path := d.path(blockId)
	if path == "" {
		return draftState{}, nil
	}
	data, err := readPrivate(path)
	var s draftState
	if err == nil {
		err = json.Unmarshal(data, &s)
	}
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("molten: the draft of block %s could not be read\n", blockId)
		}
		return draftState{}, nil
	}
	s.Draft, s.Prompt = makeDraftText(s.Draft.Text, s.Draft.Images), makeDraftText(s.Prompt.Text, s.Prompt.Images)
	return s, data
}

// readPrivate reads a regular file, never what a link leads to.
func readPrivate(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxDraftFile {
		return nil, os.ErrInvalid
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxDraftFile))
}

func (d *draftDesk) save(blockId string, p *draftPane) {
	path := d.path(blockId)
	if path == "" {
		return
	}
	if p.state.bare() {
		if p.saved != nil {
			os.Remove(path)
			p.saved = nil
		}
		return
	}
	data, err := json.Marshal(p.state)
	if err != nil || bytes.Equal(data, p.saved) {
		return
	}
	err = os.MkdirAll(d.dir, 0700)
	if err == nil {
		err = fileutil.AtomicWriteFile(path, data, 0600)
	}
	if err != nil {
		log.Printf("molten: the draft of block %s could not be kept: %v\n", blockId, err)
		return
	}
	p.saved = data
}

// kept lists the terminals with a file.
func (d *draftDesk) kept() []string {
	if d.dir == "" {
		return nil
	}
	entries, err := os.ReadDir(d.dir)
	if err != nil {
		return nil
	}
	var rtn []string
	for _, e := range entries {
		if id, ok := strings.CutSuffix(e.Name(), ".json"); ok && draftBlockPattern.MatchString(id) {
			rtn = append(rtn, id)
		}
	}
	return rtn
}
