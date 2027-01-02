// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"encoding/hex"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// draftTerm is a Claude Code that takes every key, a person's and MoltenTerm's, one after the other, with the real input watch
// on the terminal. What the real one does, as the trials of #3197 and the code before it measured it:
//   - an image takes the next number of the process, and is one as long as its mark never left the prompt: a mark written back is
//     text;
//   - Enter sends the prompt, Ctrl+C empties it and keeps the shell mode, a Backspace takes an image out whole, and the shell mode
//     off an empty prompt;
//   - a question on the screen takes the keys.
type draftTerm struct {
	*promptTerm
	t     *testing.T
	watch *inputWatch
	// unread: the keys the agent did not read yet.
	unread []draftChunk
	shell  bool
	// asks: a question holds the screen.
	asks bool
	// highest is the last number an image took, recorded the highest of a message that was sent; live, what the images of the
	// prompt show; clipboard, what Ctrl+V pastes.
	highest   int
	recorded  int
	live      map[int]string
	clipboard string
	sent      []string
	// transcript is what the agent recorded of them, each known once recordsIn passed; records changes what it writes.
	transcript []draftRecord
	recordsIn  time.Duration
	records    func(text string) string
	// pasted: the texts of several lines, or long ones, that were pasted in the prompt, which the agent records between tags.
	// untagged: an older version, that records none.
	pasted   []string
	untagged bool
	// readAt: when the agent read its last key, which may be in the middle of a wait that began at sleptAt.
	readAt, sleptAt time.Time
	// spawned: what runs in the background, for a test to run.
	spawned []func()
	// gone: the images whose copies MoltenTerm has no more.
	gone map[string]bool
	// refuses: the images the agent cannot read, whose paths it keeps as text.
	refuses map[string]bool
	// lost: the key that the terminal loses, by its number from now (1: the next one).
	lost int
	told []DraftChange
	// stops runs on both sides of each key of MoltenTerm's, where the app may stop too (ticks: where it waits).
	stops func()
	// queues: what is sent in a turn waits in the agent's queue, as with Claude Code. history: what the Up key gives back else.
	queues  bool
	queue   []draftQueued
	history string
	// list: the list of background agents has the keyboard (agentlist_test.go).
	list *fakeAgentList
	// answered: the keys a question got.
	answered []string
}

// draftQueued is a message that waits there: as it stood in the prompt, as shows gives it, and its place in transcript.
type draftQueued struct {
	raw, shown string
	images     map[int]string
	record     int
}

type draftChunk struct {
	at   time.Time
	data string
}

type draftRecord struct {
	companion.SentMessage
	known time.Time
}

const draftImageDir = "/cache/conversation-images/b1/"

func makeDraftTerm(t *testing.T, dir string) *draftTerm {
	f := &draftTerm{t: t, live: map[int]string{}, gone: map[string]bool{}, refuses: map[string]bool{}, highest: 4, recorded: 4}
	f.promptTerm = makePromptTerm(func(env *Env) {
		f.newWatch(env)
		env.InputState = func(blockId string) AgentInputState { return f.watch.state(blockId) }
		env.PromptKeys = func(blockId string) PromptKeys { return f.watch.promptKeys(blockId) }
		env.ExpectOwn = func(blockId string, data []byte) func() { return f.watch.expectOwn(blockId, data) }
		env.PromptBecame = func(blockId string, text string, since int64) { f.watch.promptBecame(blockId, text, since) }
		env.Placeholders = Placeholders{
			Base: func(blockId string, numbers companion.ImageNumbers, readable bool) (PlaceholderBase, bool) {
				return f.watch.placeholderBase(blockId, numbers, readable)
			},
			Watch:   func(blockId string, base PlaceholderBase) PasteWatch { return f.watch.watchPlaceholders(blockId, base) },
			Unknown: func(blockId string) { f.watch.promptUnknown(blockId) },
			Held:    func(blockId string, highest int) { f.watch.placeholdersHeld(blockId, highest) },
			Drawn:   func(blockId string) (int, bool) { return f.watch.drawnPlaceholders(blockId) },
		}
		env.ImageNumbers = func(context.Context, string, int64) (companion.ImageNumbers, error) {
			return companion.ImageNumbers{Highest: f.recorded}, nil
		}
		env.SentMessages = func(_ string, since int64) (rtn []companion.SentMessage, ok bool) {
			for _, record := range f.transcript {
				if record.At >= since && !f.fakeTerm.now.Before(record.known) {
					rtn = append(rtn, record.SentMessage)
				}
			}
			return rtn, true
		}
		env.ImagePath = func(_ string, id string) (string, bool) { return draftImageDir + id + ".png", !f.gone[nameOfId(id)] }
		env.DraftDir = dir
		env.DraftChanged = func(change DraftChange) { f.told = append(f.told, change) }
		env.SendInput = func(blockId string, data []byte) error {
			if f.stops != nil {
				f.stops()
				defer func() { f.stops() }()
			}
			if f.lost--; f.lost == 0 {
				return fmt.Errorf("the terminal is gone")
			}
			if err := f.fakeTerm.send(blockId, data); err != nil {
				return err
			}
			f.watch.input(blockId, data)
			f.takesKey(string(data))
			return nil
		}
		env.Sleep = func(d time.Duration) {
			f.sleptAt = f.fakeTerm.now
			f.pass(d)
			f.readKeys()
			if f.ticks != nil {
				f.ticks()
			}
		}
	})
	f.prompt = ""
	f.run.Pid, f.run.StartKnown = 200, true
	f.startAgent()
	f.hookUpdater()
	return f
}

// newWatch: a watch that hears the terminal from now on.
func (f *draftTerm) newWatch(env *Env) {
	now := env.Now
	f.watch = makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return f.run, f.run.Running }, func(string) bool { return true })
	f.watch.now, f.watch.since = now, now().UnixMilli()
}

func (f *draftTerm) hookUpdater() {
	f.u.spawn = func(does func()) { f.spawned = append(f.spawned, does) }
	f.watch.onEmptied = f.u.draftEmptied
	f.watch.onSeenEmpty = f.u.seenEmpty
}

// startAgent: another Claude Code runs in the terminal, with an empty prompt.
func (f *draftTerm) startAgent() {
	f.pass(2 * time.Second)
	f.prompt, f.shell, f.unread, f.asks, f.live = "", false, nil, false, map[int]string{}
	now := f.fakeTerm.now.UnixMilli()
	f.setRun(func(run *molten.AgentRunInfo) {
		run.Running, run.State, run.StateByHook = true, molten.AgentStateIdle, true
		run.Started, run.PidStartMs, run.SessionStartAt, run.HookedAt, run.EndedAt = now, now, now+1, now+1, 0
	})
	f.setProcs([]proctree.Proc{shellAt(false), {Pid: 200, Ppid: 100, Pgid: 200, Tpgid: 200, Name: "claude", StartMs: now}})
	f.pass(2 * time.Second)
}

func (f *draftTerm) endAgent() {
	f.setRun(func(run *molten.AgentRunInfo) { run.Running = false })
	f.setProcs([]proctree.Proc{shellAt(true)})
	f.prompt, f.shell, f.unread, f.live = "", false, nil, map[int]string{}
}

// restartApp is a new wavesrv: it has the files of the last one, and nothing else.
func (f *draftTerm) restartApp() {
	env := f.u.env
	f.newWatch(&env)
	f.u = MakeUpdater(env)
	f.hookUpdater()
	f.u.ResumeDrafts(func(string) bool { return false })
	f.pass(2 * time.Second)
}

func (f *draftTerm) takesKey(data string) {
	if data == "\x16" {
		// What the clipboard holds now, however late the key is read.
		data += f.clipboard
	}
	f.unread = append(f.unread, draftChunk{at: f.fakeTerm.now.Add(f.takes), data: data})
}

// readKeys: none while an editor is open.
func (f *draftTerm) readKeys() {
	for f.open == 0 && len(f.unread) > 0 && !f.fakeTerm.now.Before(f.unread[0].at) {
		data := f.unread[0].data
		if f.readAt = f.unread[0].at; f.sleptAt.After(f.readAt) {
			f.readAt = f.sleptAt
		}
		f.unread = f.unread[1:]
		if f.list != nil {
			f.keyInList(data)
		} else if f.asks {
			f.answered = append(f.answered, data)
		} else {
			f.reads(data)
		}
		maps.DeleteFunc(f.live, func(n int, _ string) bool { return !strings.Contains(f.prompt, imageLabel(n)) })
	}
}

// readAll: the agent reads what waits.
func (f *draftTerm) readAll() {
	for range 20 {
		if len(f.unread) == 0 || f.open != 0 {
			return
		}
		f.u.env.Sleep(time.Second)
	}
}

func imageLabel(n int) string { return fmt.Sprintf("[Image #%d]", n) }

func (f *draftTerm) reads(data string) {
	switch {
	case data == keyEditor:
		// What an editor gives back is no paste.
		f.pasted = nil
		f.openEditor()
	case strings.HasPrefix(data, pasteStart):
		text := strings.TrimSuffix(strings.TrimPrefix(data, pasteStart), pasteEnd)
		if name, ok := strings.CutPrefix(text, draftImageDir); ok {
			if name = nameOfId(strings.TrimSuffix(name, ".png")); !f.refuses[name] {
				f.attaches(name)
				return
			}
			f.watch.output("b1", []byte(text))
		}
		text = strings.ReplaceAll(text, "\r", "\n")
		if strings.Contains(text, "\n") || len(text) > pastedLong {
			f.pasted = append(f.pasted, text)
		}
		f.prompt += text
	case strings.HasPrefix(data, "\x16"):
		f.attaches(data[1:])
	case data == "\r":
		if strings.TrimSpace(f.prompt) != "" {
			f.sends()
		}
	case data == "\x03":
		f.prompt = ""
	case data == keyClearLine:
		f.prompt = f.prompt[:strings.LastIndex(f.prompt, "\n")+1]
	case data == keyBackspace:
		f.backspace()
	case data == "\x1b", data == "\x1b[B":
	case data == keyUp:
		f.goesUp()
	case data == shellPrefix && f.prompt == "" && !f.shell:
		f.shell = true
		f.watch.output("b1", []byte("! for shell mode"))
	default:
		f.prompt += data
	}
}

func (f *draftTerm) attaches(name string) {
	f.highest++
	f.live[f.highest] = name
	f.prompt += imageLabel(f.highest)
	f.watch.output("b1", []byte("\x1b[2m"+imageLabel(f.highest)+"\x1b[0m "))
}

func (f *draftTerm) backspace() {
	if f.prompt == "" {
		f.shell = false
		return
	}
	if at := strings.LastIndex(f.prompt, "[Image #"); at >= 0 && strings.HasSuffix(f.prompt, "]") && !strings.Contains(f.prompt[at:len(f.prompt)-1], "]") {
		f.prompt = f.prompt[:at]
		return
	}
	_, size := utf8.DecodeLastRuneInString(f.prompt)
	f.prompt = f.prompt[:len(f.prompt)-size]
}

var sentMark = regexp.MustCompile(`\[Image #(\d+)\]`)

// shows is a text of the prompt with each image by what it shows, and a mark that is no image any more as it is.
func (f *draftTerm) shows(text string) string {
	return sentMark.ReplaceAllStringFunc(text, func(mark string) string {
		n, _ := strconv.Atoi(sentMark.FindStringSubmatch(mark)[1])
		if name, ok := f.live[n]; ok {
			return "{" + name + "}"
		}
		return mark
	})
}

func (f *draftTerm) holds() string {
	text := f.shows(f.prompt)
	if f.shell {
		text = shellPrefix + text
	}
	return text
}

// goesUp: the queue comes back whole into an empty prompt, and where nothing waits, the last message does.
func (f *draftTerm) goesUp() {
	if f.prompt != "" {
		return
	}
	if len(f.queue) == 0 {
		f.prompt = f.history
		return
	}
	var raw []string
	for _, q := range f.queue {
		raw = append(raw, q.raw)
		maps.Copy(f.live, q.images)
		f.transcript[q.record].Queue = companion.QueueBack
	}
	f.prompt, f.queue = strings.Join(raw, "\n"), nil
}

// takesQueued: the agent reads the first message of its queue.
func (f *draftTerm) takesQueued() {
	q := f.queue[0]
	f.queue = f.queue[1:]
	f.sent = append(f.sent, q.shown)
	f.transcript[q.record].Queue = companion.QueueTaken
}

// ends: the turn ends, and the message that waited starts the next one.
func (f *draftTerm) ends() {
	f.rests()
	if len(f.queue) > 0 {
		f.takesQueued()
		f.works()
	}
}

// sends: the prompt leaves, and a turn starts.
func (f *draftTerm) sends() {
	if f.queues && f.run.State == molten.AgentStateWorking {
		q := draftQueued{raw: strings.TrimSpace(f.prompt), shown: strings.TrimSpace(f.holds()), images: maps.Clone(f.live), record: len(f.transcript)}
		f.queue = append(f.queue, q)
		f.transcript = append(f.transcript, draftRecord{companion.SentMessage{At: f.readAt.UnixMilli(),
			Text: companion.WithoutPasteTags(f.recorded358()), Queue: companion.QueueHeld}, f.readAt.Add(f.recordsIn)})
		f.prompt, f.shell, f.pasted = "", false, nil
		return
	}
	f.history = strings.TrimSpace(f.prompt)
	f.sent = append(f.sent, strings.TrimSpace(f.holds()))
	text := companion.WithoutPasteTags(f.recorded358())
	if f.records != nil {
		text = f.records(text)
	}
	if !commandAlone.MatchString(text) && text != "/context all" {
		// A command is no message of the transcript.
		f.transcript = append(f.transcript, draftRecord{companion.SentMessage{At: f.readAt.UnixMilli(), Text: text}, f.readAt.Add(f.recordsIn)})
	}
	for n := range f.live {
		f.recorded = max(f.recorded, n)
	}
	f.prompt, f.shell, f.pasted = "", false, nil
	f.works()
}

const pastedLong = 800

// recorded358 is the prompt as Claude Code 2.1.358 writes it in its transcript (the trial of #3197).
func (f *draftTerm) recorded358() string {
	if f.untagged {
		return strings.TrimSpace(f.prompt)
	}
	text, rest := "", f.prompt
	for _, paste := range f.pasted {
		before, after, ok := strings.Cut(rest, paste)
		if !ok {
			continue
		}
		block := "\n\n<pasted_content id=\"8cef\">\n" + strings.ReplaceAll(paste, "\t", "    ") + "\n</pasted_content id=\"8cef\">\n"
		if after != "" {
			block += "\n"
		}
		text, rest = text+before+block, after
	}
	return text + rest
}

func (f *draftTerm) works() {
	now := f.fakeTerm.now.UnixMilli()
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateSince, run.HookedAt = molten.AgentStateWorking, now, now
	})
}

func (f *draftTerm) waits() {
	now := f.fakeTerm.now.UnixMilli()
	f.asks = true
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateSince, run.HookedAt = molten.AgentStateWaiting, now, now
	})
}

func (f *draftTerm) rests() {
	now := f.fakeTerm.now.UnixMilli()
	f.asks = false
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateSince, run.HookedAt, run.EndedAt = molten.AgentStateIdle, now, now, now
	})
}

// types is a person at the terminal, one key at a time; a longer text in one go is a paste.
func (f *draftTerm) types(chunks ...string) {
	for _, data := range chunks {
		f.pass(10 * time.Millisecond)
		f.watch.input("b1", []byte(data))
		f.takesKey(data)
	}
}

// commands is a command of the bar under the field, as the real panel sends it. confirmed: its question was answered.
func (f *draftTerm) commands(confirmed bool) AgentInputResult {
	return f.asksFor(agentcontinuity.ActionContext, confirmed)
}

func (f *draftTerm) asksFor(action string, confirmed bool) AgentInputResult {
	res := f.u.AgentInput(context.Background(), AgentInputRequest{BlockId: "b1", Agent: "claude", Action: action, ConfirmedDraft: confirmed})
	f.readAll()
	return res
}

// handsOff is a line of another agent, sent with Enter.
func (f *draftTerm) handsOff(line string) AgentInputResult {
	res := f.u.typeLine(context.Background(), "b1", line, true)
	f.readAll()
	return res
}

// clears is MoltenTerm emptying the prompt with a key of its own, told to the watch, as a send does before it types its message.
func (f *draftTerm) clears() {
	f.u.env.Sleep(f.takes)
	f.watch.expectOwn("b1", []byte(keyClearInput))
	f.watch.input("b1", []byte(keyClearInput))
	f.takesKey(keyClearInput)
	f.u.env.Sleep(f.takes)
}

// pastes: a person pastes an image at the terminal.
func (f *draftTerm) pastes(name string) {
	f.u.env.Sleep(f.takes)
	f.clipboard = name
	f.types("\x16")
	f.u.env.Sleep(f.takes)
}

// quiet: nobody types for long enough that MoltenTerm may press its keys.
func (f *draftTerm) quiet() {
	f.u.env.Sleep(lateQuiet + time.Second)
}

// step is one try of the worker.
func (f *draftTerm) step(try int) (done bool) {
	done, _, _ = f.u.handStep("b1", try)
	return done
}

// settles lets the worker go on until the draft is where it goes, and tells whether it is.
func (f *draftTerm) settles() bool {
	for try := range 12 {
		if f.step(try) {
			return true
		}
		f.quiet()
	}
	return false
}

func (f *draftTerm) draft() string {
	d := f.u.drafts.state("b1").Draft
	return shown(draftText{Text: d.Text, Images: namedImages(d.Images)})
}

// draftWindow does what the message field of a window does (composer/shared-draft.ts).
type draftWindow struct {
	f      *draftTerm
	client string
	field  draftText
	// agreed is the text the field and the draft had last in common; waits: a change went out whose answer never came.
	agreed     draftText
	seq, heard int64
	waits      bool
	// lost: the next answer does not come back.
	lost bool
}

func (f *draftTerm) window(client string) *draftWindow {
	return &draftWindow{f: f, client: client}
}

// wireId is an id as convimage makes them, for an image the tests give a short name to.
func wireId(name string) string {
	if name == "" {
		return ""
	}
	return fmt.Sprintf("%032x", name)
}

func nameOfId(id string) string {
	name, _ := hex.DecodeString(strings.TrimLeft(id, "0"))
	return string(name)
}

func wireText(d draftText) DraftText {
	images := slices.Clone(d.Images)
	for i := range images {
		images[i].Id = wireId(images[i].Id)
	}
	return DraftText{Text: d.Text, Images: images}
}

func namedImages(images []DraftImage) []DraftImage {
	images = slices.Clone(images)
	for i := range images {
		images[i].Id = nameOfId(images[i].Id)
	}
	return images
}

func (w *draftWindow) edit() *DraftEdit {
	w.seq++
	return &DraftEdit{Client: w.client, Seq: w.seq, Heard: w.heard, Was: wireText(w.agreed), Now: wireText(w.field)}
}

// syncs sends what the field changed, and shows the draft.
func (w *draftWindow) syncs(shows string) DraftView {
	w.f.t.Helper()
	req := DraftRequest{BlockId: "b1", Shows: shows}
	if w.waits || !w.field.same(w.agreed) {
		req.Edit = w.edit()
	}
	view, err := w.f.u.ConversationDraft(req)
	if err != nil {
		w.f.t.Fatalf("the draft was refused: %v", err)
	}
	if w.lost {
		w.lost, w.waits = false, w.waits || req.Edit != nil
		return DraftView{}
	}
	w.takes(view)
	return view
}

func (w *draftWindow) takes(view DraftView) {
	w.heard, w.waits = w.seq, false
	// The field shows once an image that MoltenTerm has a copy of, and one of the prompt as often as the prompt names it.
	seen := map[string]bool{}
	w.field = textOf(slices.DeleteFunc(tokensOf(makeDraftText(view.Text, namedImages(view.Images))), func(t draftToken) bool {
		if t.image == nil || t.image.Id == "" {
			return false
		}
		again := seen[t.image.Id]
		seen[t.image.Id] = true
		return again
	}))
	w.agreed = w.field
}

func (w *draftWindow) shows() string { return shown(w.field) }

// writes puts text in the place of the field's.
func (w *draftWindow) writes(text string) *draftWindow {
	w.field = drafted(text)
	return w
}

// sends empties the field at once; what the send left of the draft comes back with the next look.
func (w *draftWindow) sends() ConversationResult {
	message, agreed := w.field, w.agreed
	var ids []string
	for _, image := range wireText(message).Images {
		ids = append(ids, image.key())
	}
	req := ConversationRequest{BlockId: "b1", Agent: "claude", Text: message.Text, Images: ids, Draft: w.edit()}
	w.field, w.agreed = draftText{}, draftText{}
	res := w.f.u.typeConversation(context.Background(), req)
	if w.lost {
		w.lost, w.waits = false, true
		w.field, w.agreed = message, agreed
		return res
	}
	w.takes(w.f.u.drafts.view("b1"))
	return res
}

func sentTexts(f *draftTerm) string { return strings.Join(f.sent, " | ") }

func expectDraft(t *testing.T, f *draftTerm, what string, prompt string, draft string, sent ...string) {
	t.Helper()
	if got := f.holds(); got != prompt {
		t.Errorf("%s: the prompt holds %q, want %q", what, got, prompt)
	}
	if got := f.draft(); got != draft {
		t.Errorf("%s: the draft is %q, want %q", what, got, draft)
	}
	if !slices.Equal(f.sent, sent) {
		t.Errorf("%s: sent %q, want %q", what, f.sent, sent)
	}
}
