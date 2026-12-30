// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"encoding/json"
	"io"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Codex's turns, read from its rollout (#3104), and how they make one state with its hooks.
//
// Codex writes the records of its turns as they happen: event_msg task_started (turn_id) as a turn begins, task_complete
// or turn_aborted (turn_id) as it ends, an Escape at a permission included. Its hooks are trusted one by one (/hooks): the
// real trial had PostToolUse, PermissionRequest and the sub-agents' hooks trusted, not SessionStart and UserPromptSubmit,
// so a pane can be hooked and still hear nothing of a turn's start; and even with every hook trusted, an Escape at a
// permission runs none. A hook that reported is no proof that the hooks tell the turns, so the rollout of a Codex pane is
// always read, hooked or not, and the two make one state by these rules.
//
// Whose rollout: the pane's own only by proof, the file the run's process holds open (companion/processlink.go names it,
// for this process and its start), never a guess from the folder. A new process, or a record that is not Codex's, drops it.
//
// The turns. A turn is open from its start to its end. Codex runs one turn at a time in a session, so a turn's start also
// ends an older one still open (its end was not read). An end without a turn id ends the open turn begun at or before it.
// A hook's or the notify's done or error that names a known turn ends it (its end record may come later). A turn begun
// before the run's process started is over, whether or not its end was written (Codex killed in a turn, then resumed).
// One turn may hold several messages, permissions and waits: a message typed while Codex works joins the running turn.
//
// A state's turn. A working or waiting state is of the turn its report named (a hook's turn_id), or the turn the rollout
// or an answer put it on, when the rollout knows that turn; else of the turn open when the state began (begun at or
// before it, and not ended before it); else, for working only, of a turn begun after it (a hook, or a guess from the
// output, that came before the turn's start was read).
//
//  1. A turn's end ends the working or waiting state of that turn, whatever set it (a hook, the terminal's signal, the
//     output, an answer): the pane is at rest, dated at the end record (never before the state began, never after now), so
//     a turn that starts right after it still counts. Quiet output and an interrupt key never end a state whose turn is
//     open: the Escape that closes one of Codex's menus is no end.
//  2. A turn's start gives working from rest (idle, done, error), hooked or not, when it began at or after the rest did.
//     A rest dated after the open turn's start (Codex's notify said done before the end record was written, or a late done
//     of the previous turn) stands for rolloutRestGrace; if the turn is still open then, it works. A turn begun before the
//     run (an old turn of a resumed session) never gives working. Nothing in the rollout says a dialog is open, so a turn's
//     records never take a pane from waiting to working.
//  3. Once the last dialog is answered, the pane goes on with the open turn: working, not the answered idle. A refusal ends
//     it by its own record (turn_aborted).
//  4. A hook's report applies at once, and the two orders are safe. A late report of a turn known ended (PostToolUse or
//     PermissionRequest after its end) is dropped: it would bring back a state that nothing ends. A done or error of an
//     earlier turn while the state is of a later turn, open, is dropped too, and so is a done that names no turn during a
//     wait whose turn is open (it would hide the dialog; the turn's own end comes). A report of the next turn read before the
//     previous end is not of the previous turn: by its turn id, else by its date (it came after that end), the end leaves
//     it. A late report with no turn id makes a working state of no turn: it is left to the output's judgement once it has
//     stood rolloutTieGrace while the rollout tells turns (its next start ties it again).
//  5. Every working state has a way out: its turn's end, the next turn's start, an end without an id, a read that could not
//     see a stretch of the file (the file shrank, grew past the bound, or held one record longer than the read), which
//     leaves it to the output, the process's end, and for a working of no turn the output's quiet.
//  6. While a dialog may be open, the dialogs give the state, not these rules (codexdialogs.go): the records only say which
//     dialogs they prove closed. A sub-agent's is of none of the main session's turns: the sub-agent runs in its own
//     rollout, and the main turn may end while its dialog is open.
//  7. A turn of this run that completed a plan (item_completed Plan) and then ended, not by a turn_aborted, leaves Codex's
//     own "Implement this plan?" dialog open, which no record or hook names. It opens once for that turn, and only while no
//     turn began after it, with whichever comes first: the end record, the turn's done (which reads the rollout at once), or
//     the terminal's own notification.
//  8. A turn's end reported for another thread than the pane's session changes nothing at all (foreignTurnEnd). At the first
//     message of a session Codex runs a second, hidden turn that finds a title, in a thread of its own with no rollout, and
//     runs notify when it ends, maybe while the pane's own turn has an approval open. The report is the pane's when the
//     rollout knows its turn, or when its thread is the one the rollout is named after or the hooks reported. Else it is
//     foreign when the pane's own turn is open, or when its thread has no transcript. Neither: it may be the first turn of a
//     session just begun in the same process (/new), whose rollout is not followed yet, and it is applied. So is the end of
//     a run whose session nothing tells: no rollout found, no hook that reported.
//
// What MoltenTerm types into the pane does not rest on the state alone: inputHeld reads the rollout and the dialogs again,
// right before each key (termupdate, sendCheckedSteps), and refuses it while a turn is open or a dialog is listed.
//
// Enter that does not close a dialog of the main session (the first question of two, a text field) shows working while it
// stays open: the safe side, since its turn stays open too, and nothing is typed into a pane that works.
//
// Who reads "hooked" (paneActivity.hookedAgent) keeps its meaning: the output activity ignores a hooked pane's chunks
// while its hooks' state goes on (a state of an open turn is held by the rollout anyway); turnEndRedundant drops the
// notify's done only when the pane's Stop hook already reported one; precise (termwatch.go), read by the conversation
// view and the review session to trust typing into the pane, still means the hooks reported, and a state the rollout set
// is never a hook's (byHook false, answered false), so whatever trusts a hook's own word finds none; the hook setup offer
// reads the app-wide list of hooked agents, which the rollout never touches.
//
// The rollout is read once a settle tick, off the states' lock: opened without blocking, a regular file only, at most
// rolloutReadMax past where the previous read ended. Only the fields a turn needs are kept of a record, whatever its length.

const (
	rolloutReadMax   = 4 * 1024 * 1024
	rolloutTurnsKept = 8
	rolloutTurnIdMax = 200
	// rolloutRestGrace: how long a rest dated after the open turn's start stands. Longer than the gap between Codex's
	// notify and its end record being read (a settle tick, and its write), short enough that a late done of the previous
	// turn does not hide a turn at work.
	rolloutRestGrace = 3 * time.Second
	// rolloutTieGrace: how long a working state of no turn waits for the turn's start record, before the output judges it.
	rolloutTieGrace = 5 * time.Second
	// rolloutPlanMessage: what the wait of the plan's dialog says, the dialog's own question.
	rolloutPlanMessage = "Implement this plan?"
)

var (
	rolloutEventMarker = []byte(`"event_msg"`)
	rolloutTaskMarker  = []byte(`"task_`)
	rolloutTurnMarker  = []byte(`"turn_`)
	rolloutPlanMarker  = []byte(`"Plan"`)

	rolloutThreadRegex = regexp.MustCompile(`^rollout-.*-([0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12})\.jsonl$`)
)

// rolloutTurn is one turn the rollout told of: its id and the dates (Unix milliseconds) of its start and its end, 0 while
// not known.
type rolloutTurn struct {
	id         string
	start, end int64
	// aborted: its end record is a turn_aborted. plan: the turn completed a plan. planShown: Codex's "Implement this plan?"
	// dialog was opened for it.
	aborted   bool
	plan      bool
	planShown bool
}

// rolloutFollow is the rollout of one run, read up to offset, and the latest turns it told of, oldest first.
type rolloutFollow struct {
	path     string
	pid      int32
	pidStart int64
	offset   int64
	turns    []rolloutTurn
}

func (f *rolloutFollow) turn(id string) *rolloutTurn {
	if id == "" {
		return nil
	}
	for i := len(f.turns) - 1; i >= 0; i-- {
		if f.turns[i].id == id {
			return &f.turns[i]
		}
	}
	return nil
}

// open is the turn that runs: begun, and not ended. A start ends the older ones, so there is one at most.
func (f *rolloutFollow) open() *rolloutTurn {
	for i := len(f.turns) - 1; i >= 0; i-- {
		if t := &f.turns[i]; t.start != 0 && t.end == 0 {
			return t
		}
	}
	return nil
}

// turnAt is the turn open at a moment: the latest one begun at or before it, if it had not ended before it.
func (f *rolloutFollow) turnAt(at int64) *rolloutTurn {
	for i := len(f.turns) - 1; i >= 0; i-- {
		if t := &f.turns[i]; t.start != 0 && t.start <= at {
			if t.end != 0 && t.end < at {
				return nil
			}
			return t
		}
	}
	return nil
}

func (f *rolloutFollow) note(ev rolloutEvent) {
	if ev.id == "" {
		if t := f.open(); ev.end && t != nil && t.start <= ev.at {
			t.end, t.aborted = ev.at, ev.aborted
		}
		return
	}
	t := f.turn(ev.id)
	if t == nil {
		f.turns = append(f.turns, rolloutTurn{id: ev.id})
		if len(f.turns) > rolloutTurnsKept {
			f.turns = f.turns[len(f.turns)-rolloutTurnsKept:]
		}
		t = &f.turns[len(f.turns)-1]
	}
	if ev.plan {
		t.plan = true
		return
	}
	t.aborted = t.aborted || ev.aborted
	switch {
	case ev.end && t.end == 0:
		t.end = ev.at
	case !ev.end && t.start == 0:
		t.start = ev.at
		for i := range f.turns {
			if o := &f.turns[i]; o != t && o.start != 0 && o.end == 0 && o.start <= ev.at {
				o.end = ev.at
			}
		}
	}
}

// rolloutEvent is a turn's start or end, as a record of the rollout gives it; id is empty for an end that names no turn.
type rolloutEvent struct {
	id  string
	at  int64
	end bool
	// plan: the turn completed a plan (plan mode); aborted: the end is a turn_aborted.
	plan, aborted bool
}

// rolloutChunk is what a read gave: the turns' records, where the next read starts, and reset when what the read could
// not see may hold some (the file shrank, grew past the bound, or held a record longer than the read).
type rolloutChunk struct {
	ok     bool
	reset  bool
	next   int64
	events []rolloutEvent
}

// readRollout reads the complete records of a rollout from offset on.
func readRollout(path string, offset int64) rolloutChunk {
	if !validTranscript(path) || offset < 0 {
		return rolloutChunk{}
	}
	f, err := openNoBlock(path)
	if err != nil {
		return rolloutChunk{}
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return rolloutChunk{}
	}
	c := rolloutChunk{ok: true}
	size := fi.Size()
	if size < offset {
		offset, c.reset = 0, true
	}
	start := offset
	if size-start > rolloutReadMax {
		start, c.reset = size-rolloutReadMax, true
	}
	if start == size {
		c.next = start
		return c
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return rolloutChunk{}
	}
	data, err := io.ReadAll(io.LimitReader(f, size-start))
	if err != nil {
		return rolloutChunk{}
	}
	if start != offset {
		// A read that starts past where the previous one ended starts in the middle of a record.
		cut := bytes.IndexByte(data, '\n')
		if cut < 0 {
			c.next = size
			return c
		}
		data, start = data[cut+1:], start+int64(cut+1)
	}
	end := bytes.LastIndexByte(data, '\n') + 1
	if end == 0 {
		// A record being written; one longer than the whole read is skipped, and what it held is not known.
		c.next = start
		if int64(len(data)) >= rolloutReadMax {
			c.next, c.reset = size, true
		}
		return c
	}
	for rest := data[:end]; len(rest) > 0; {
		cut := bytes.IndexByte(rest, '\n')
		line := rest[:cut]
		rest = rest[cut+1:]
		if ev, ok := rolloutTurnEvent(line); ok {
			c.events = append(c.events, ev)
		}
	}
	c.next = start + int64(end)
	return c
}

// rolloutTurnEvent reads a turn's start or end from a record: {"timestamp", "type": "event_msg", "payload": {"type":
// "task_started" | "turn_started" | "task_complete" | "turn_complete" | "turn_aborted", "turn_id"}}. Only those fields are
// kept, so an end that carries a long last message is read like any other. A record without its date tells nothing; a
// start without its turn's id tells nothing either, an end without one ends the open turn (rolloutFollow.note). A plan
// mode's plan ({"type": "item_completed", "turn_id", "item": {"type": "Plan"}}) marks its turn (rule 7).
func rolloutTurnEvent(line []byte) (rolloutEvent, bool) {
	if !bytes.Contains(line, rolloutEventMarker) || !(bytes.Contains(line, rolloutTaskMarker) || bytes.Contains(line, rolloutTurnMarker) || bytes.Contains(line, rolloutPlanMarker)) {
		return rolloutEvent{}, false
	}
	var rec struct {
		Timestamp string `json:"timestamp"`
		Type      string `json:"type"`
		Payload   struct {
			Type   string `json:"type"`
			TurnId string `json:"turn_id"`
			Item   struct {
				Type string `json:"type"`
			} `json:"item"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &rec) != nil || rec.Type != "event_msg" {
		return rolloutEvent{}, false
	}
	var end, plan, aborted bool
	switch rec.Payload.Type {
	case "task_started", "turn_started":
	case "task_complete", "turn_complete":
		end = true
	case "turn_aborted":
		end, aborted = true, true
	case "item_completed":
		if rec.Payload.Item.Type != "Plan" {
			return rolloutEvent{}, false
		}
		plan = true
	default:
		return rolloutEvent{}, false
	}
	id := strings.TrimSpace(rec.Payload.TurnId)
	if len(id) > rolloutTurnIdMax || (id == "" && !end) {
		return rolloutEvent{}, false
	}
	at, err := time.Parse(time.RFC3339Nano, rec.Timestamp)
	if err != nil || at.UnixMilli() <= 0 {
		return rolloutEvent{}, false
	}
	return rolloutEvent{id: id, at: at.UnixMilli(), end: end, plan: plan, aborted: aborted}, true
}

// setRollout: the run's process holds this rollout open, the proof that it is the pane's own.
func (a *agentStates) setRollout(blockId string, agent string, pid int32, pidStart int64, path string) {
	if agent != molten.AgentIdCodex || pid <= 0 || !validTranscript(path) {
		return
	}
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != agent || rec.pid != pid || rec.pidStart != pidStart {
		return
	}
	if f := rec.rollout; f != nil && f.path == path && f.pid == pid && f.pidStart == pidStart {
		return
	}
	a.dropRolloutLocked(blockId, rec)
	rec.rollout = &rolloutFollow{path: path, pid: pid, pidStart: pidStart}
}

// dropRolloutLocked forgets what a rollout said; a working state it held is left to the output.
func (a *agentStates) dropRolloutLocked(blockId string, rec *agentRecord) {
	rec.rollout = nil
	a.leaveRolloutWorkLocked(blockId, rec)
	rec.rolloutTurn, rec.rolloutTurnAt = "", 0
}

// leaveRolloutWorkLocked: the rollout no longer holds a working state; the turn it is of is still known by its id, whose
// end, read later, still ends it.
func (a *agentStates) leaveRolloutWorkLocked(blockId string, rec *agentRecord) {
	if rec.fromRollout && rec.state == molten.AgentStateWorking {
		a.leaveToOutputLocked(blockId, rec)
	}
	rec.fromRollout = false
}

// leaveToOutputLocked hands a working state to the output activity, as an interrupt key does: it stays while the pane
// draws a spinner, and settles once the pane stays quiet.
func (a *agentStates) leaveToOutputLocked(blockId string, rec *agentRecord) {
	rec.fromActivity = true
	p := a.paneLocked(blockId)
	p.lastOut = a.now()
	p.stoppedChunks = 0
}

type rolloutRead struct {
	blockId string
	follow  *rolloutFollow
	path    string
	offset  int64
}

// settleRollouts reads the rollouts of the Codex panes, and applies their turns; it first judges the shortcuts typed in
// their dialogs (codexdialogs.go), with a rollout or not.
func (a *agentStates) settleRollouts() {
	a.settleDialogs()
	for _, r := range a.rolloutReads() {
		a.applyRollout(r, readRollout(r.path, r.offset))
	}
}

// readRolloutNow reads what a block's rollout appended, off the lock, as a settle tick does: a turn's done (the notify,
// the Stop hook) then finds the turn's records written before it, its plan included (rule 7), without waiting for the tick.
func (a *agentStates) readRolloutNow(blockId string) {
	for _, r := range a.rolloutReads() {
		if r.blockId == blockId {
			a.applyRollout(r, readRollout(r.path, r.offset))
		}
	}
}

func (a *agentStates) rolloutReads() []rolloutRead {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []rolloutRead
	for blockId, rec := range a.records {
		f := rec.rollout
		if f == nil {
			continue
		}
		if !rec.running || rec.agent != molten.AgentIdCodex || rec.pid != f.pid || rec.pidStart != f.pidStart {
			a.dropRolloutLocked(blockId, rec)
			continue
		}
		rtn = append(rtn, rolloutRead{blockId: blockId, follow: f, path: f.path, offset: f.offset})
	}
	return rtn
}

// applyRollout applies a read, unless the rollout it was read from is no longer the pane's or another read moved it.
func (a *agentStates) applyRollout(r rolloutRead, c rolloutChunk) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[r.blockId]
	if rec == nil || rec.rollout != r.follow || r.follow.offset != r.offset || !c.ok {
		return
	}
	f := r.follow
	f.offset = c.next
	if c.reset {
		f.turns = nil
		a.leaveRolloutWorkLocked(r.blockId, rec)
	}
	for _, ev := range c.events {
		f.note(ev)
	}
	f.endBefore(runStart(rec, f))
	a.rolloutStateLocked(r.blockId, rec, f)
}

// runStart is when the run's process started: the rollout's proof names it, else the process found. Never the record's own
// start alone, which is when wavesrv heard of the run (a wavesrv restarted while a turn runs): 0 when the process's start
// is unknown, so no turn is counted older than the run on that alone.
func runStart(rec *agentRecord, f *rolloutFollow) int64 {
	if f.pidStart > 0 {
		return f.pidStart
	}
	return max(rec.pidStart, 0)
}

// endBefore ends the turns begun before at and left open: a process that started after them cannot be running them.
func (f *rolloutFollow) endBefore(at int64) {
	for i := range f.turns {
		if t := &f.turns[i]; t.start != 0 && t.start < at && t.end == 0 {
			t.end = at
		}
	}
}

// dialogTurn is the turn a dialog of the main session is of: the one its report named, else the one open as it opened.
func (f *rolloutFollow) dialogTurn(d codexDialog) *rolloutTurn {
	if t := f.turn(d.turn); t != nil {
		return t
	}
	return f.turnAt(d.at)
}

// stateTurn is the turn a working state is of, by the rules at the top of this file; nil when the rollout knows none.
func (f *rolloutFollow) stateTurn(rec *agentRecord) *rolloutTurn {
	if t := f.turn(rec.rolloutTurn); t != nil {
		return t
	}
	at := stateTurnAt(rec)
	if t := f.turnAt(at); t != nil {
		return t
	}
	if t := f.latestBegun(); t != nil && t.start > at {
		return t
	}
	return nil
}

// stateTurnAt is when the state was last told of its turn: when it began, or when a report named a turn the rollout has
// not told yet (a hook of the next turn, read before the previous turn's end: that end is older, and leaves it).
func stateTurnAt(rec *agentRecord) int64 {
	if rec.rolloutTurn != "" {
		return max(rec.since, rec.rolloutTurnAt)
	}
	return rec.since
}

// latestBegun is the latest turn whose start was read.
func (f *rolloutFollow) latestBegun() *rolloutTurn {
	for i := len(f.turns) - 1; i >= 0; i-- {
		if t := &f.turns[i]; t.start != 0 {
			return t
		}
	}
	return nil
}

func atRest(state string) bool {
	return state == molten.AgentStateIdle || state == molten.AgentStateDone || state == molten.AgentStateError
}

// rolloutStateLocked sets the state the rollout's turns give, by the rules at the top of this file.
func (a *agentStates) rolloutStateLocked(blockId string, rec *agentRecord, f *rolloutFollow) {
	if a.dialogRecordsLocked(blockId, rec, f) {
		return
	}
	now := a.now().UnixMilli()
	if rec.state == molten.AgentStateWorking {
		t := f.stateTurn(rec)
		switch {
		case t == nil:
			// Rule 4: a working state of no turn, while the rollout tells turns, is the output's to judge.
			// The turn it named, if any, still ties it again once its records are read.
			if !rec.fromActivity && len(f.turns) > 0 && now-stateTurnAt(rec) >= rolloutTieGrace.Milliseconds() {
				rec.fromRollout = false
				a.leaveToOutputLocked(blockId, rec)
			}
			return
		case t.end == 0:
			// Its turn runs: the rollout holds the state, which neither quiet output nor an interrupt key ends.
			rec.fromActivity = false
			rec.fromRollout, rec.rolloutTurn, rec.rolloutTurnAt = true, t.id, 0
			return
		}
		a.rolloutRestLocked(blockId, rec, t.end)
	}
	if !atRest(rec.state) {
		return
	}
	t := f.open()
	if t == nil {
		return
	}
	if t.start < rec.since && now-rec.since < rolloutRestGrace.Milliseconds() {
		return
	}
	a.rolloutWorkLocked(blockId, rec, t)
}

// rolloutPlanEndLocked opens the plan's dialog (rule 7) of the latest turn, once it ended with a plan completed and no turn
// began since. Once only for that turn, and not under a working state of another turn: that one answered it.
func (a *agentStates) rolloutPlanEndLocked(blockId string, rec *agentRecord, f *rolloutFollow) {
	t := f.latestBegun()
	if t == nil || t.end == 0 || (rec.state == molten.AgentStateWorking && len(rec.dialogs) == 0 && f.stateTurn(rec) != t) {
		return
	}
	a.openPlanLocked(blockId, rec, f, t)
}

// rolloutPlanDoneLocked: the turn's done, most often read before its end record, opens the plan's dialog at once (rule 7),
// never through rest. A turn_aborted read later ends it.
func (a *agentStates) rolloutPlanDoneLocked(blockId string, rec *agentRecord, req molten.AgentStateRequest) {
	f := rec.rollout
	if f == nil || req.State != molten.AgentStateDone {
		return
	}
	t := f.turn(req.TurnId)
	if req.TurnId == "" {
		t = f.open()
	}
	if t == nil || t.end != 0 || !a.openPlanLocked(blockId, rec, f, t) {
		return
	}
	t.end = a.now().UnixMilli()
}

// openPlanLocked opens the dialog of a turn of this run that completed a plan, once.
func (a *agentStates) openPlanLocked(blockId string, rec *agentRecord, f *rolloutFollow, t *rolloutTurn) bool {
	if !t.plan || t.planShown || t.aborted || t.start == 0 || t.start < runStart(rec, f) {
		return false
	}
	t.planShown = true
	a.openDialogLocked(blockId, rec, codexDialog{kind: dialogPlan, turn: t.id, message: rolloutPlanMessage})
	return true
}

// rolloutRestLocked: the turn the state stood for ended at end. The dialog of a wait closed with it, so the key typed in it
// answers nothing more; the rest is the rollout's, not a hook's.
func (a *agentStates) rolloutRestLocked(blockId string, rec *agentRecord, end int64) {
	began := rec.since
	a.forgetSubagentsLocked(blockId, rec)
	a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	rec.since = min(rec.since, max(began, end))
	rec.answerPending, rec.answerChar, rec.waitText = false, false, false
}

// rolloutWorkLocked: the pane works, and the rollout holds that state until the turn's end.
func (a *agentStates) rolloutWorkLocked(blockId string, rec *agentRecord, t *rolloutTurn) {
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	rec.fromRollout, rec.rolloutTurn, rec.rolloutTurnAt = true, t.id, 0
}

// rolloutOpenTurnLocked is the open turn the pane's working state is of, nil when the rollout knows none.
func rolloutOpenTurnLocked(rec *agentRecord) *rolloutTurn {
	f := rec.rollout
	if f == nil || rec.state != molten.AgentStateWorking {
		return nil
	}
	if t := f.stateTurn(rec); t != nil && t.end == 0 {
		return t
	}
	return nil
}

// rolloutLateReportLocked tells whether a hook's or the notify's report of the main session is a late one of a turn the
// rollout knows is over (rule 4): it is dropped.
func rolloutLateReportLocked(rec *agentRecord, req molten.AgentStateRequest) bool {
	f := rec.rollout
	if f == nil || req.Subagent != "" || req.Start || req.WaitFor != "" {
		return false
	}
	cur := rec.mainDialogTurn()
	if req.TurnId == "" {
		return req.State == molten.AgentStateDone && cur != nil
	}
	t := f.turn(req.TurnId)
	if t == nil {
		return false
	}
	if req.State == molten.AgentStateWorking || req.State == molten.AgentStateWaiting {
		return t.end != 0
	}
	if cur == nil {
		cur = rolloutOpenTurnLocked(rec)
	}
	return cur != nil && cur.id != t.id
}

// rolloutReportedLocked keeps what an applied report says of its turn: a working state is of the turn it names (a wait is of
// its dialogs, codexdialogs.go), and a done or error ends that turn, whose end record may come later.
func (a *agentStates) rolloutReportedLocked(rec *agentRecord, req molten.AgentStateRequest) {
	if req.Subagent != "" || req.Start {
		return
	}
	f := rec.rollout
	if f == nil || req.TurnId == "" || req.WaitFor != "" {
		return
	}
	switch req.State {
	case molten.AgentStateWorking:
		rec.rolloutTurn, rec.rolloutTurnAt = req.TurnId, a.now().UnixMilli()
	case molten.AgentStateDone, molten.AgentStateError:
		if t := f.turn(req.TurnId); t != nil && t.end == 0 {
			t.end = a.now().UnixMilli()
		}
	}
}

// rolloutThread is the thread id Codex names a rollout by (rollout-<time>-<thread>.jsonl), "" for another name.
func rolloutThread(path string) string {
	m := rolloutThreadRegex.FindStringSubmatch(filepath.Base(path))
	if m == nil {
		return ""
	}
	return m[1]
}

// foreignTurnEnd tells whether a report ends the turn of a thread that is not the pane's Codex session (rule 8).
func (a *agentStates) foreignTurnEnd(req molten.AgentStateRequest) bool {
	if (req.State != molten.AgentStateDone && req.State != molten.AgentStateError) || req.Subagent != "" {
		return false
	}
	if !a.runsCodex(req.BlockId, req.Agent) {
		return false
	}
	// The pane's own turn may have started or ended since the last tick.
	a.readRolloutNow(req.BlockId)
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[req.BlockId]
	return rec != nil && foreignTurnLocked(rec, req)
}

// runsCodex tells whether the block's agent is a Codex that runs, and the one a report names, if it names one.
func (a *agentStates) runsCodex(blockId string, agent string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	return rec != nil && rec.running && rec.agent == molten.AgentIdCodex && (agent == "" || agent == rec.agent)
}

func foreignTurnLocked(rec *agentRecord, req molten.AgentStateRequest) bool {
	thread, open := "", false
	if f := rec.rollout; f != nil {
		if f.turn(req.TurnId) != nil {
			return false
		}
		thread, open = rolloutThread(f.path), f.open() != nil
	}
	if req.SessionId == "" {
		return open && req.TurnId != ""
	}
	if strings.EqualFold(req.SessionId, thread) || strings.EqualFold(req.SessionId, rec.sessionId) {
		return false
	}
	return open || (req.SessionUnknown && (thread != "" || rec.sessionId != ""))
}

// inputHeld tells why nothing may be typed into a block's Codex now, whatever state the pane shows: waiting while one of its
// dialogs may be open, working while its rollout's turn is, "" when neither, or for another agent.
func (a *agentStates) inputHeld(blockId string) string {
	if !a.runsCodex(blockId, "") {
		return ""
	}
	a.readRolloutNow(blockId)
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	switch {
	case rec == nil:
		return ""
	case len(rec.dialogs) > 0:
		state, _ := rec.dialogState(a.now().UnixMilli())
		return state
	case rec.rollout != nil && rec.rollout.open() != nil:
		return molten.AgentStateWorking
	}
	return ""
}

// AgentInputHeld is what the paths that type into a terminal ask right before each key (inputHeld).
func AgentInputHeld(blockId string) string {
	return defaultAgentStates.inputHeld(blockId)
}

// SetAgentRollout tells the states the rollout a block's Codex run holds open (companion/processlink.go): the proof that
// its turns are this pane's.
func SetAgentRollout(blockId string, agent string, pid int32, pidStart int64, path string) {
	defaultAgentStates.setRollout(blockId, agent, pid, pidStart, path)
}
