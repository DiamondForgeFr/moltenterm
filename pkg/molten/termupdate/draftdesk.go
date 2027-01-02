// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"encoding/json"
	"io"
	"log"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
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
	// back. DraftBehindUnsent: a text written in the conversation could not go to the prompt. DraftBehindOlder: unread, by an agent
	// that started before an update of MoltenTerm, whose restart gives what reads it (#3240).
	DraftBehindUnread  = "unread"
	DraftBehindOlder   = "older"
	DraftBehindWaiting = "waiting"
	DraftBehindUnsent  = "unsent"
)

const (
	draftDirName    = "drafts"
	draftFileSuffix = ".json"
	// maxDraftBytes bounds a draft: no prompt takes more.
	maxDraftBytes = agenteditor.MaxTextBytes
	// A file holds a few texts, each character of which JSON may write on six.
	maxDraftFile   = 32*maxDraftBytes + 8*maxOutBytes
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
// (DraftToPrompt, DraftToField), which the draft follows. Retry: the image the writer wants tried again, by its id.
type DraftRequest struct {
	BlockId string     `json:"blockid"`
	Edit    *DraftEdit `json:"edit,omitempty"`
	Shows   string     `json:"shows,omitempty"`
	Retry   string     `json:"retry,omitempty"`
	// Send: what the edit wrote goes to the outbox. Cancel, Resend: the message of it that is taken back, or sent after a question.
	Send   *OutboxSend `json:"send,omitempty"`
	Cancel string      `json:"cancel,omitempty"`
	Resend string      `json:"resend,omitempty"`
}

// DraftView is the draft as the windows show it. Rev grows with each change. Behind: a DraftBehind* code, "" when both sides hold
// the same.
type DraftView struct {
	Rev    int64        `json:"rev"`
	Text   string       `json:"text"`
	Images []DraftImage `json:"images,omitempty"`
	Behind string       `json:"behind,omitempty"`
	// Differs: the agent recorded other words than those of the message sent at that time (sentat of its answer), 0 for none.
	Differs int64 `json:"differs,omitempty"`
	// Outbox: the messages that wait, in their order (outbox.go). Read: those the agent took last.
	Outbox []OutboxItem `json:"outbox,omitempty"`
	Read   []OutboxRead `json:"read,omitempty"`
	// Aside: the draft and the messages kept for this terminal could not be read. Their file is put aside, and never written over.
	Aside bool `json:"aside,omitempty"`
	// Unkept: the disk does not take the last changes, a cancel among them: they would be lost if the app stopped.
	Unkept bool `json:"unkept,omitempty"`
	// Refused: why a message that was to be sent stays in the field (InputReason*), with its words.
	Refused *AgentInputResult `json:"refused,omitempty"`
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
		images[i].Refused = ""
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

// draftPane is the draft of one terminal. A change of a long text takes a while: each terminal has a lock of its own, which the
// others, and their keys, never wait for.
type draftPane struct {
	blockId string
	// saving: one writer of the file at a time. It is taken before lock, and guards saved, what the file holds (only the first
	// reading sets it without: nothing writes before it).
	saving sync.Mutex
	saved  []byte
	// unread: the file is there and could not be read (draftkeep.go). failed: the last write did. retrying: it is being tried again.
	unread   bool
	failed   atomic.Bool
	retrying atomic.Bool

	// lock guards what follows. loaded: the file was read. closed: the terminal is gone, and nothing is kept for it any more.
	lock    sync.Mutex
	loaded  bool
	closed  bool
	state   draftState
	behind  string
	rev     int64
	clients []draftClient
	// turn counts the switches of the display. handing: a worker hands the draft over. poke tells it that something changed.
	turn    int
	handing bool
	poke    chan struct{}
	// unkept: what the windows were told of failed.
	unkept bool
	// edits counts the changes the windows made. vain: how many tries of the worker pressed keys to no end since sign was seen;
	// vainInAll: since its cause was, whatever the agent's states.
	edits     int
	vain      int
	vainInAll int
	sign      handSign
	// works: the worker has the terminal's turn. awaited: how many messages wait for it to give it back.
	works   bool
	awaited int
	// lines counts what MoltenTerm typed there or was about to, the draft apart. differs: see DraftView.
	lines   int
	differs int64
	// proving: the record of a message in doubt is looked for (draftsent.go).
	proving bool
	// The outbox (outbox.go): boxing, a worker sends its messages, which boxPoke wakes. follow: see boxFollow. taken: the ids of the
	// messages it took last. read: see OutboxRead. sentId, sentLine: the last one whose Enter was pressed, and its place in lines.
	// refusal: why the last try typed nothing.
	boxing   bool
	boxPoke  chan struct{}
	follow   boxFollow
	taken    []string
	read     []OutboxRead
	sentId   string
	sentLine int
	refusal  string
	// ups: see listUps.
	ups listUps
	// shown: the display the draft was last brought to.
	shown string
	// aside: what was kept for the terminal could not be read.
	aside bool
}

type draftDesk struct {
	// dir: where the drafts are kept, "" for nowhere.
	dir     string
	now     func() time.Time
	changed func(DraftChange)
	// notKept is called after a write that failed. started: the terminals whose file was there when this wavesrv started.
	notKept func(blockId string)
	started map[string]bool
	// since: when this wavesrv started (Unix milliseconds). It heard no key typed before.
	since int64
	// lock guards panes, and nothing of what a pane holds. A terminal that closed keeps its pane (draftPane.closed).
	lock  sync.Mutex
	panes map[string]*draftPane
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
	d := &draftDesk{dir: dir, now: now, changed: changed, since: now().UnixMilli(), panes: map[string]*draftPane{}, images: draftImages{ids: map[string][]string{}}}
	d.dropCutFiles()
	d.started = map[string]bool{}
	for _, blockId := range d.files(draftFileSuffix) {
		d.started[blockId] = true
	}
	return d
}

func (d *draftDesk) pane(blockId string) *draftPane {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.panes[blockId]
	if p == nil {
		p = &draftPane{blockId: blockId, poke: make(chan struct{}, 1), boxPoke: make(chan struct{}, 1)}
		d.panes[blockId] = p
	}
	return p
}

// with runs fn on the terminal's draft, under its lock.
func (d *draftDesk) with(blockId string, fn func(p *draftPane)) *draftPane {
	p := d.pane(blockId)
	p.lock.Lock()
	defer p.lock.Unlock()
	if !p.loaded && !p.closed {
		p.loaded = true
		// A revision is never one that a window heard of before a restart.
		p.rev = d.now().UnixMilli()
		p.state, p.saved, p.unread = d.load(blockId)
		if p.aside = p.unread; !d.started[blockId] {
			p.state.doubtsOutbox()
		}
		// The message that was leaving when MoltenTerm stopped: nothing says that it left.
		p.state.cameBack(true, false)
		d.images.set(blockId, imageIds(p.state))
	}
	fn(p)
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
	for _, m := range s.Outbox {
		add(m.Message.Images)
	}
	return ids
}

// state is a copy: its texts are never changed in place.
func (d *draftDesk) state(blockId string) (s draftState) {
	d.with(blockId, func(p *draftPane) { s = p.state })
	return s
}

func (d *draftDesk) view(blockId string) (view DraftView) {
	d.with(blockId, func(p *draftPane) { view = viewOf(p) })
	return view
}

func viewOf(p *draftPane) DraftView {
	images := slices.Clone(p.state.Draft.Images)
	for i := range images {
		images[i].Refused = p.state.Refused[images[i].Id]
	}
	return DraftView{Rev: p.rev, Text: p.state.Draft.Text, Images: images, Behind: p.behind, Differs: p.differs,
		Outbox: itemsOf(p.state.Outbox), Read: p.read, Aside: p.aside, Unkept: p.unkept}
}

// change is the one way to change a draft: it is kept before anyone is told. The draft of a terminal that closed changes no more.
func (d *draftDesk) change(blockId string, fn func(p *draftPane)) (view DraftView) {
	told := false
	p := d.with(blockId, func(p *draftPane) {
		told = d.applies(p, fn)
		view = viewOf(p)
	})
	d.afterSave(blockId, d.save(p))
	d.tells(blockId, told, view.Rev)
	return view
}

// applies runs fn under the lock of p. told: the windows are to hear of it.
func (d *draftDesk) applies(p *draftPane, fn func(p *draftPane)) (told bool) {
	if p.closed {
		return false
	}
	was, behind, refused, differs := p.state.Draft, p.behind, p.state.Refused, p.differs
	box, read := itemsOf(p.state.Outbox), p.read
	fn(p)
	p.state.refusals()
	d.images.set(p.blockId, imageIds(p.state))
	if told = !was.same(p.state.Draft) || behind != p.behind || differs != p.differs || !maps.Equal(refused, p.state.Refused) ||
		!reflect.DeepEqual(box, itemsOf(p.state.Outbox)) || !reflect.DeepEqual(read, p.read); told {
		p.rev++
	}
	return told
}

func (d *draftDesk) tells(blockId string, told bool, rev int64) {
	if told && d.changed != nil {
		d.changed(DraftChange{BlockId: blockId, Rev: rev})
	}
}

func (d *draftDesk) update(blockId string, fn func(s *draftState)) {
	d.change(blockId, func(p *draftPane) { fn(&p.state) })
}

func (d *draftDesk) setBehind(blockId string, behind string) {
	d.change(blockId, func(p *draftPane) { p.behind = behind })
}

// edit makes a window's change; false: it cannot be a draft's.
func (d *draftDesk) edit(blockId string, e DraftEdit) (DraftView, bool) {
	fn, ok := edits(e, nil)
	if !ok {
		return d.view(blockId), false
	}
	return d.change(blockId, fn), true
}

// edits is the change of a window, with what then does to the draft in the same write, whether or not it was made already.
func edits(e DraftEdit, then func(p *draftPane)) (fn func(p *draftPane), ok bool) {
	was, ok := e.Was.cleaned()
	now, fits := e.Now.cleaned()
	if !ok || !fits {
		return nil, false
	}
	return func(p *draftPane) {
		if then != nil {
			defer then(p)
		}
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
		if p.handing && p.state.Draft.empty() {
			// The worker may have nothing left to bring.
			p.nudge()
		}
	}, true
}

// emptied settles the draft after a key that empties the prompt. It runs on the terminal's input path: with nothing known of the
// prompt, it does nothing.
func (d *draftDesk) emptied(blockId string, settle func(s *draftState)) {
	if s := d.state(blockId); s.Raw == "" && s.Next == nil {
		return
	}
	d.update(blockId, settle)
}

// forget: the terminal closed. A window's last words, and a worker or a send in the middle of its work, may still come: they
// change nothing.
func (d *draftDesk) forget(blockId string) {
	p := d.pane(blockId)
	p.close()
	d.images.set(blockId, nil)
	d.afterSave(blockId, d.save(p))
}

func (p *draftPane) close() {
	p.lock.Lock()
	defer p.lock.Unlock()
	p.closed, p.state, p.behind, p.clients = true, draftState{}, "", nil
	p.nudge()
	select {
	case p.boxPoke <- struct{}{}:
	default:
	}
}

func (p *draftPane) nudge() {
	select {
	case p.poke <- struct{}{}:
	default:
	}
}

// wakes tells the worker of the terminal, if one waits, that its agent's state changed: it may take the draft now.
func (d *draftDesk) wakes(blockId string) {
	if !d.knows(blockId) {
		return
	}
	d.with(blockId, func(p *draftPane) {
		if p.handing {
			p.nudge()
		}
	})
}

func (d *draftDesk) knows(blockId string) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.panes[blockId] != nil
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
	d.with(blockId, func(p *draftPane) { dir, turn = p.state.Dir, p.turn })
	return dir, turn
}

// counts: see draftPane.
func (d *draftDesk) counts(blockId string) (turn int, edits int) {
	d.with(blockId, func(p *draftPane) { turn, edits = p.turn, p.edits })
	return turn, edits
}

// triedInVain adds more to the tries that pressed keys to no end, which start again once sign is another one.
func (d *draftDesk) triedInVain(blockId string, sign handSign, more int) (vain int) {
	d.with(blockId, func(p *draftPane) {
		if p.sign.handCause != sign.handCause {
			p.vainInAll = 0
		}
		if p.sign != sign {
			p.sign, p.vain = sign, 0
		}
		p.vain += more
		p.vainInAll += more
		vain = p.vain
		if p.vainInAll >= handTriesInAll {
			vain = handTries
		}
	})
	return vain
}

// proves says whether the record of a message in doubt is looked for from now on; changed: it was not said already.
func (d *draftDesk) proves(blockId string, on bool) (changed bool) {
	d.with(blockId, func(p *draftPane) { changed, p.proving = p.proving != on, on })
	return changed
}

// turned: another switch came since turn.
func (d *draftDesk) turned(blockId string, turn int) bool {
	_, now := d.goal(blockId)
	return now != turn
}

// arrived ends the worker, unless another switch came since turn.
func (d *draftDesk) arrived(blockId string, turn int, behind string) (done bool) {
	done = true // a terminal that closed
	d.change(blockId, func(p *draftPane) {
		if done = p.turn == turn; !done {
			return
		}
		dir := p.state.Dir
		if dir != draftToImages {
			p.behind = behind
		}
		if done = dir != DraftToField || !p.state.imagesToLay(); !done {
			p.state.Dir = draftToImages
			p.turn++
			return
		}
		p.state.Dir, p.handing = "", false
	})
	return done
}

// dropped: the worker ended before the draft arrived. The next switch starts another one.
func (d *draftDesk) dropped(blockId string) {
	d.change(blockId, func(p *draftPane) { p.handing = false })
}

func (d *draftDesk) poked(blockId string) <-chan struct{} { return d.pane(blockId).poke }

// The files.

func (d *draftDesk) path(blockId string) string {
	if d.dir == "" || !draftBlockPattern.MatchString(blockId) {
		return ""
	}
	return filepath.Join(d.dir, blockId+draftFileSuffix)
}

// load reads the file of a terminal. unread: it is there, and something keeps it from being read.
func (d *draftDesk) load(blockId string) (s draftState, data []byte, unread bool) {
	path := d.path(blockId)
	if path == "" {
		return draftState{}, nil, false
	}
	data, err := readPrivate(path)
	if err == nil {
		err = json.Unmarshal(data, &s)
	}
	if err != nil {
		if unread = !os.IsNotExist(err); unread {
			log.Printf("molten: the draft of block %s could not be read\n", blockId)
		}
		return draftState{}, nil, unread
	}
	s.Draft, s.Prompt = makeDraftText(s.Draft.Text, s.Draft.Images), makeDraftText(s.Prompt.Text, s.Prompt.Images)
	return s, data, false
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

// kept lists the terminals with a file, be it one that was put aside.
func (d *draftDesk) kept() []string {
	rtn := d.files(draftFileSuffix)
	for n := range maxAside {
		rtn = append(rtn, d.files(asideName(draftFileSuffix, n))...)
	}
	slices.Sort(rtn)
	return slices.Compact(rtn)
}

// dropCutFiles removes what a write that the app's end cut left behind. Nothing writes yet.
func (d *draftDesk) dropCutFiles() {
	for _, blockId := range d.files(draftFileSuffix + fileutil.TempFileSuffix) {
		os.Remove(d.path(blockId) + fileutil.TempFileSuffix)
	}
}

// files lists the terminals with a file that ends so.
func (d *draftDesk) files(suffix string) []string {
	if d.dir == "" {
		return nil
	}
	entries, err := os.ReadDir(d.dir)
	if err != nil {
		return nil
	}
	var rtn []string
	for _, e := range entries {
		if id, ok := strings.CutSuffix(e.Name(), suffix); ok && draftBlockPattern.MatchString(id) {
			rtn = append(rtn, id)
		}
	}
	return rtn
}
