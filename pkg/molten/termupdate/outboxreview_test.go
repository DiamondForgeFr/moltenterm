// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// What the review of #3212 found, each kept as a test.

func (f *draftTerm) noHelper() {
	was := f.u.env.Integration
	f.u.env.Integration = func(blockId string) (molten.AgentIntegrationReport, bool) {
		r, ok := was(blockId)
		r.ReadsPrompt = false
		return r, ok
	}
}

func unreadOf(f *draftTerm) (rtn []string) {
	for _, c := range f.unread {
		rtn = append(rtn, c.data)
	}
	return rtn
}

// "Send anyway" is about the prompt the writer knows of: what is typed there after it stays, over a restart of the app too.
func TestOutboxAgreementAndALaterText(t *testing.T) {
	for _, reads := range []bool{false, true} {
		for _, restart := range []bool{false, true} {
			what := fmt.Sprintf("the prompt can be read %v, restart %v", reads, restart)
			f := makeOutTerm(t, t.TempDir())
			w := f.window("w1")
			if !reads {
				f.noHelper()
				f.restartApp()
				w.puts("1", "one")
				f.runsBox(4)
			} else {
				w.puts("1", "one\ntwo")
				done := false
				f.stops = func() {
					if !done && strings.Contains(strings.Join(unreadOf(f), ""), "two") {
						done = true
						f.types(" ", "m", "i", "n", "e")
					}
				}
				f.runsBox(3)
				f.stops = nil
			}
			f.works()
			w.asks(DraftRequest{Resend: "1"})
			f.runsBox(3)
			f.types(" ", "l", "a", "t", "e", "r")
			f.readAll()
			f.quiet()
			if restart {
				f.restartApp()
			}
			f.rests()
			f.quiet()
			f.runsBox(20)
			if !strings.Contains(f.prompt+f.draft(), "later") {
				t.Errorf("%s: what was typed after the agreement is gone, sent %q", what, f.sent)
			}
		}
	}
}

// After a restart nothing tells of a dialog that was opened before it: an old agreement presses nothing there.
func TestOutboxAgreementAndADialogOverARestart(t *testing.T) {
	for _, reads := range []bool{false, true} {
		f := makeOutTerm(t, t.TempDir())
		f.u.env.ConversationRest = func(string) string { return companion.RestAtRest }
		f.restartApp()
		integration := f.u.env.Integration
		f.noHelper()
		w := f.window("w1")
		f.types("z")
		f.readAll()
		f.quiet()
		w.puts("1", "one")
		f.runsBox(4)
		f.works()
		w.asks(DraftRequest{Resend: "1"})
		f.runsBox(3)
		f.rests()
		f.asks = true
		if reads {
			f.u.env.Integration = integration
		}
		f.restartApp()
		f.setRun(func(run *molten.AgentRunInfo) {
			run.HookedAt, run.StateByHook, run.SessionStartAt, run.EndedAt, run.SessionId = 0, false, 0, 0, ""
		})
		f.runsBox(20)
		f.readAll()
		for _, key := range f.answered {
			if key != keyEditor || !reads {
				t.Errorf("the prompt can be read %v: the dialog got %q", reads, f.answered)
				break
			}
		}
		if len(f.sent) > 0 || !strings.Contains(f.box(), "one") {
			t.Errorf("the prompt can be read %v: sent %q, the outbox is %q", reads, f.sent, f.box())
		}
	}
}

// What can be read is read before the prompt is emptied, whatever the writer agreed to.
func TestOutboxAgreementReadsThePrompt(t *testing.T) {
	f := makeOutTerm(t, "")
	integration := f.u.env.Integration
	f.noHelper()
	f.types("mine")
	f.readAll()
	f.quiet()
	w := f.window("w1")
	w.puts("1", "one")
	f.runsBox(4)
	if !strings.Contains(f.box(), "asking") {
		t.Fatalf("the outbox is %q", f.box())
	}
	w.asks(DraftRequest{Resend: "1"})
	f.u.env.Integration = integration
	f.runsBox(10)
	expectBox(t, f, "the helper is back", "", "mine", "one")

	// Where it cannot be read, the agreement is what empties it.
	f = makeOutTerm(t, "")
	f.noHelper()
	f.types("mine")
	f.readAll()
	f.quiet()
	w = f.window("w1")
	w.puts("1", "one")
	f.runsBox(4)
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(10)
	expectBox(t, f, "no helper", "", "", "one")
}
