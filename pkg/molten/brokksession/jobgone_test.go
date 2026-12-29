// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"slices"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/jobcontroller"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// jobs is the job controller of a test: the state of the job of each terminal, and the looks at them.
type jobs struct {
	lock   sync.Mutex
	states map[string]string
	looks  []string
	// onLook, when set, says what a look finds out.
	onLook func(blockId string)
}

func (j *jobs) state(blockId string) string {
	j.lock.Lock()
	defer j.lock.Unlock()
	if state, ok := j.states[blockId]; ok {
		return state
	}
	return JobUnknown
}

func (j *jobs) set(blockId string, state string) {
	j.lock.Lock()
	defer j.lock.Unlock()
	if j.states == nil {
		j.states = map[string]string{}
	}
	j.states[blockId] = state
}

func (j *jobs) look(blockId string) {
	j.lock.Lock()
	j.looks = append(j.looks, blockId)
	onLook := j.onLook
	j.lock.Unlock()
	if onLook != nil {
		onLook(blockId)
	}
}

func (j *jobs) looked() []string {
	j.lock.Lock()
	defer j.lock.Unlock()
	return slices.Clone(j.looks)
}

// restartedReader is the answer reader of a wavesrv that took up the run before after a restart of the computer: it knows no
// transcript for the terminal (the hook's report is forgotten and nothing was carried that still holds), and the job
// controller says what the jobs are.
func restartedReader(j *jobs, taken ...string) *answerReader {
	reader := &answerReader{
		taken: map[string]bool{},
		link:  func(string) (string, string, bool) { return "", "", false },
		job:   j.state,
		look:  j.look,
	}
	for _, blockId := range taken {
		reader.taken[blockId] = true
	}
	return reader
}

// #3108 (round 4): a job is over only on its own record. Done is over; running with wavesrv connected is alive; running that
// wavesrv has not reached, and anything else, is not known.
func TestAJobIsOverOnlyOnItsOwnRecord(t *testing.T) {
	t.Parallel()
	cases := []struct{ status, conn, want string }{
		{jobcontroller.JobManagerStatus_Done, "", JobOver},
		{jobcontroller.JobManagerStatus_Done, jobcontroller.JobConnStatus_Connected, JobOver},
		{jobcontroller.JobManagerStatus_Done, jobcontroller.JobConnStatus_Disconnected, JobOver},
		{jobcontroller.JobManagerStatus_Running, jobcontroller.JobConnStatus_Connected, JobAlive},
		{jobcontroller.JobManagerStatus_Running, jobcontroller.JobConnStatus_Connecting, JobUnknown},
		{jobcontroller.JobManagerStatus_Running, jobcontroller.JobConnStatus_Disconnected, JobUnknown},
		{jobcontroller.JobManagerStatus_Running, "", JobUnknown},
		{jobcontroller.JobManagerStatus_Init, jobcontroller.JobConnStatus_Connected, JobUnknown},
		{"", "", JobUnknown},
		{"something-else", jobcontroller.JobConnStatus_Connected, JobUnknown},
	}
	for _, c := range cases {
		if got := jobStateOf(c.status, c.conn); got != c.want {
			t.Errorf("a job manager %q with a connection %q is %q, want %q", c.status, c.conn, got, c.want)
		}
	}
}

// #3108 (round 4): gone and clean is closed. The terminal whose job is over and whose mark the start took up has an agent that
// cannot run: its transcript, which nothing says anything of after a restart of the computer, is not asked.
func TestATerminalWhoseJobIsOverAndWhoseMarkWasTakenUpIsClosed(t *testing.T) {
	t.Parallel()
	j := &jobs{}
	reader := restartedReader(j, "b-gone")
	j.set("b-gone", JobOver)
	if busy := reader.busyReason("b-gone"); busy != "" {
		t.Fatalf("busy %q, want a terminal that cannot be busy", busy)
	}
	outcome, reason := endVerdict(endProbe{
		NoHumanInput: func() bool { return true },
		HumanTyped:   func() bool { return false },
		Busy:         func() string { return reader.busyReason("b-gone") },
	})
	if outcome != EndClosed || reason != "" {
		t.Errorf("verdict %q (%q), want closed", outcome, reason)
	}
	if looks := j.looked(); len(looks) != 0 {
		t.Errorf("looked at %v: a job that says it is over is not looked at", looks)
	}
}

// #3108 (round 4): a job over says nothing of a terminal whose mark was not taken up (a crash, or a terminal where a human may
// have typed): the other proofs decide, and the transcript that is not found keeps it as it was, given back after its bound.
func TestATerminalWhoseJobIsOverButWhoseMarkWasNotTakenUpIsNotClosed(t *testing.T) {
	t.Parallel()
	j := &jobs{}
	reader := restartedReader(j, "b-another")
	j.set("b-gone", JobOver)
	if busy := reader.busyReason("b-gone"); busy != BusyNoTranscript {
		t.Fatalf("busy %q, want %q", busy, BusyNoTranscript)
	}
	outcome, _ := endVerdict(endProbe{
		NoHumanInput: func() bool { return true },
		HumanTyped:   func() bool { return false },
		Busy:         func() string { return reader.busyReason("b-gone") },
	})
	if outcome != EndUnproved {
		t.Errorf("verdict %q, want %q: only a mark that was taken up lets the job say the terminal is gone", outcome, EndUnproved)
	}
	if looks := j.looked(); len(looks) != 0 {
		t.Errorf("looked at %v: a terminal that is not taken up is none of the start's", looks)
	}
}

// #3108 (round 4): not known yet waits. A job wavesrv has not reconnected is looked at once, and while it stays unknown the
// terminal is neither closed nor given back at once (it waits like a transcript that is not found); once its record says it is
// over, the next try closes it, with no second look.
func TestATerminalWhoseJobIsNotKnownYetWaitsAndIsLookedAtOnce(t *testing.T) {
	t.Parallel()
	j := &jobs{}
	reader := restartedReader(j, "b-unknown")
	for i := 0; i < 3; i++ {
		if busy := reader.busyReason("b-unknown"); busy != BusyNoTranscript {
			t.Fatalf("try %d: busy %q, want %q while the job is not known", i, busy, BusyNoTranscript)
		}
	}
	if looks := j.looked(); !slices.Equal(looks, []string{"b-unknown"}) {
		t.Fatalf("looked at %v, want the job looked at once", looks)
	}
	j.set("b-unknown", JobOver)
	if busy := reader.busyReason("b-unknown"); busy != "" {
		t.Errorf("busy %q once the job is over", busy)
	}
	if looks := j.looked(); len(looks) != 1 {
		t.Errorf("looked at %v: the job is looked at once, not at each try", looks)
	}
}

// A look that finds the job manager gone settles it at once: the same try closes the terminal.
func TestTheLookThatFindsTheJobGoneClosesTheTerminalAtOnce(t *testing.T) {
	t.Parallel()
	j := &jobs{}
	j.onLook = func(blockId string) { j.set(blockId, JobOver) }
	reader := restartedReader(j, "b-looked")
	if busy := reader.busyReason("b-looked"); busy != "" {
		t.Errorf("busy %q after a look that found the job manager gone", busy)
	}
}

// #3108 (round 4): alive keeps today's rules, which a job that is not over never changes: a transcript that is not found waits,
// a turn that did not end is busy, a transcript that shows the last turn ended is at rest.
func TestATerminalWhoseJobIsAliveKeepsTheRulesItHad(t *testing.T) {
	t.Parallel()
	t.Run("its transcript is not found", func(t *testing.T) {
		t.Parallel()
		j := &jobs{}
		reader := restartedReader(j, "b-alive")
		j.set("b-alive", JobAlive)
		if busy := reader.busyReason("b-alive"); busy != BusyNoTranscript {
			t.Errorf("busy %q, want %q", busy, BusyNoTranscript)
		}
		if looks := j.looked(); len(looks) != 0 {
			t.Errorf("looked at %v: a job that is alive is not looked at", looks)
		}
	})
	t.Run("its carried transcript shows a turn that did not end", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-alive-busy", claudeUserLine+claudeAnswerLine)
		j := &jobs{}
		j.set(f.block, JobAlive)
		f.reader.taken, f.reader.job, f.reader.look = map[string]bool{f.block: true}, j.state, j.look
		if busy := f.reader.busyReason(f.block); busy == "" || busy == BusyNoTranscript {
			t.Errorf("busy %q, want the reason of a turn that did not end", busy)
		}
	})
	t.Run("its carried transcript shows the last turn ended", func(t *testing.T) {
		t.Parallel()
		f := makeCarriedFixture(t, "b-alive-rest", claudeUserLine+claudeAnswerLine+claudeTurnEndLine)
		j := &jobs{}
		j.set(f.block, JobAlive)
		f.reader.taken, f.reader.job, f.reader.look = map[string]bool{f.block: true}, j.state, j.look
		if busy := f.reader.busyReason(f.block); busy != "" {
			t.Errorf("busy %q, want a terminal at rest", busy)
		}
	})
}

// #3108 (round 4): the job over replaces the transcript and the agent's state, never the other checks: a message on its way
// into the terminal, or an answer of it not saved, keeps it, whatever its job says.
func TestAJobThatIsOverNeverClosesOverAMessageInFlight(t *testing.T) {
	t.Parallel()
	j := &jobs{}
	reader := restartedReader(j, "b-flight")
	j.set("b-flight", JobOver)
	reader.inFlight = func(string) bool { return true }
	if busy := reader.busyReason("b-flight"); busy == "" {
		t.Errorf("busy %q: a terminal with a message in flight is never closed", busy)
	}
	reader.inFlight = func(string) bool { return false }
	if busy := reader.busyReason("b-flight"); busy != "" {
		t.Errorf("busy %q once nothing is in flight", busy)
	}
}

// The job over beats a carried transcript that shows a turn left open: the computer restarted in the middle of it.
func TestAJobThatIsOverBeatsATurnLeftOpenInTheTranscript(t *testing.T) {
	t.Parallel()
	f := makeCarriedFixture(t, "b-open-turn", claudeUserLine+claudeAnswerLine)
	j := &jobs{}
	f.reader.taken, f.reader.job, f.reader.look = map[string]bool{f.block: true}, j.state, j.look
	if busy := f.reader.busyReason(f.block); busy == "" {
		t.Fatalf("busy %q before the job is known over", busy)
	}
	j.set(f.block, JobOver)
	if busy := f.reader.busyReason(f.block); busy != "" {
		t.Errorf("busy %q: its agent cannot run, so its open turn is nothing to wait for", busy)
	}
}

// The reader of a wavesrv that took up the run before knows the terminals of its marks, and a terminal let go is no longer one.
func TestTheReaderKnowsWhichTerminalsTheStartTookUp(t *testing.T) {
	t.Parallel()
	earlier := earlierRun{
		clean:       map[string]bool{"b-one": true, "b-two": true},
		transcripts: map[string]carriedTranscript{"b-one": {agent: "claude", path: "/sessions/one.jsonl"}},
	}
	reader := readerOf(earlier)
	if !reader.takenUp("b-one") || !reader.takenUp("b-two") || reader.takenUp("b-three") {
		t.Errorf("taken %v", reader.taken)
	}
	reader.forget("b-one")
	if reader.takenUp("b-one") || !reader.takenUp("b-two") || !earlier.clean["b-one"] {
		t.Errorf("after one is let go: taken %v, the run before %v", reader.taken, earlier.clean)
	}
	if empty := readerOf(earlierRun{}); empty.takenUp("b-one") {
		t.Errorf("a wavesrv with no run before took up a terminal")
	}
}

// #3108 (round 4), through the sweep a start makes: a terminal whose mark was taken up and whose job is over closes; one with no
// mark is given back and never closed, whatever its job says; one whose job is not known waits, and closes when its record
// says it is over.
func TestTheSweepClosesWhatIsGoneAndWaitsForWhatIsNotKnown(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	env := w.env()
	s := MakeService(env)
	t.Cleanup(s.Stop)
	j := &jobs{}
	j.set("b-gone-clean", JobOver)
	j.set("b-gone-unmarked", JobOver)
	blocks := []*waveobj.Block{
		ownBlock("b-gone-clean", KindMain, nil),
		ownBlock("b-gone-unmarked", KindBrainstorm, nil),
		ownBlock("b-unknown-clean", KindBrainstorm, nil),
	}
	clean := map[string]bool{"b-gone-clean": true, "b-unknown-clean": true}
	reader := restartedReader(j, "b-gone-clean", "b-unknown-clean")
	w.mutex(func() {
		for _, block := range blocks {
			w.sessions = append(w.sessions, &worldSession{kind: kindOfBlock(block.Meta), found: Found{BlockId: block.OID, TabId: "tab-" + block.OID, Started: 100}})
		}
		w.endOutcome = func(found Found) string {
			outcome, _ := endVerdict(endProbe{
				NoHumanInput: func() bool { return clean[found.BlockId] },
				HumanTyped:   func() bool { return false },
				Busy:         func() string { return reader.busyReason(found.BlockId) },
			})
			if outcome == EndClosed {
				return w.close(found.BlockId)
			}
			return outcome
		}
	})
	s.sweep(earlierRun{blocks: blocks, clean: clean}, alwaysReady, alwaysReady)
	if got := w.releasedBlocks(); !slices.Equal(got, []string{"b-gone-unmarked"}) {
		t.Errorf("released %v, want the terminal with no mark, whatever its job says", got)
	}
	eventually(t, "the unknown job was looked at and the terminal waits", func() bool {
		return slices.Equal(j.looked(), []string{"b-unknown-clean"}) && w.endCount() >= 3
	})
	if got := w.closedBlocks(); !slices.Equal(got, []string{"b-gone-clean"}) {
		t.Fatalf("closed %v, want only the terminal that is gone", got)
	}
	j.set("b-unknown-clean", JobOver)
	w.change(t)
	eventually(t, "the terminal whose job is now over closes", func() bool { return slices.Contains(w.closedBlocks(), "b-unknown-clean") })
	if got := w.releasedBlocks(); !slices.Equal(got, []string{"b-gone-unmarked"}) {
		t.Errorf("released %v: a terminal that waited for its job is closed, never given back", got)
	}
	if looks := j.looked(); len(looks) != 1 {
		t.Errorf("looked at %v, want one look", looks)
	}
	s.waitNoRetry(t)
}
