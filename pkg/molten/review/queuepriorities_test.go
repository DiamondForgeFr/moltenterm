// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/scheduler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2986 (FR-MC-055): the live parts of the scheduler that reach GitHub and the notification flow. The rule itself is
// pkg/molten/scheduler's.

func TestATicketsMilestoneIsReadWithTheTicket(t *testing.T) {
	t.Parallel()
	for answer, want := range map[string]string{
		`{"state":"OPEN","title":"T","url":"https://github.com/acme/app/issues/5","milestone":{"title":"1.2.0"}}`: "1.2.0",
		`{"state":"OPEN","title":"T","url":"https://github.com/acme/app/issues/5","milestone":null}`:              "",
		`{"state":"OPEN","title":"T","url":"https://github.com/acme/app/issues/5"}`:                               "",
	} {
		gh := &fakeQueueGh{issue: answer}
		info, err := QueueTicket(context.Background(), gh.run, "/p", "acme/app", 5)
		if err != nil || info.Milestone != want || !info.Open {
			t.Errorf("%s: %+v %v, want milestone %q", answer, info, err, want)
		}
		if !strings.Contains(gh.calls[0], "milestone") {
			t.Errorf("gh was not asked for the milestone: %q", gh.calls[0])
		}
	}
}

func TestTheOpenMilestonesComeWithTheirDueDates(t *testing.T) {
	t.Parallel()
	var asked []string
	gh := func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		asked = append(asked, dir+" "+strings.Join(args, " "))
		return []byte(`[{"title":"1.2.0","due_on":"2026-12-31T08:00:00Z"},{"title":"1.3.0","due_on":null},{"title":"Later","due_on":"not a date"}]`), nil
	}
	got, err := QueueMilestones(context.Background(), gh, "/work/alpha", "acme/app")
	if err != nil {
		t.Fatal(err)
	}
	due := time.Date(2026, 12, 31, 8, 0, 0, 0, time.UTC).UnixMilli()
	want := []scheduler.MilestoneDue{{Dir: "/work/alpha", Title: "1.2.0", DueOn: due}, {Dir: "/work/alpha", Title: "1.3.0"}, {Dir: "/work/alpha", Title: "Later"}}
	if len(got) != len(want) {
		t.Fatalf("milestones = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("milestone %d = %+v, want %+v", i, got[i], want[i])
		}
	}
	if len(asked) != 1 || asked[0] != "/work/alpha api repos/acme/app/milestones?state=open&per_page=50" {
		t.Errorf("gh was asked %q", asked)
	}
}

func TestMilestonesThatCannotBeReadAreAnError(t *testing.T) {
	t.Parallel()
	failing := func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		return nil, errors.New("gh is not signed in")
	}
	if _, err := QueueMilestones(context.Background(), failing, "/work/alpha", "acme/app"); err == nil {
		t.Error("a failed call is told")
	}
	garbled := func(ctx context.Context, dir string, args ...string) ([]byte, error) { return []byte("<html>"), nil }
	if _, err := QueueMilestones(context.Background(), garbled, "/work/alpha", "acme/app"); err == nil {
		t.Error("an answer that is no list is told")
	}
	none := func(ctx context.Context, dir string, args ...string) ([]byte, error) { return []byte("[]"), nil }
	if got, err := QueueMilestones(context.Background(), none, "/work/alpha", "acme/app"); err != nil || len(got) != 0 {
		t.Errorf("a project with no milestone: %+v %v", got, err)
	}
}

// A proposal an agent put before the developer must not vanish unseen when Brokk's window is closed: its arrival and its
// expiry are one card of the notification flow, an info that opens nothing, and the card goes once the proposal was answered.
func TestAProposalIsToldInTheNotificationFlowAndTheCardGoesOnceItWasAnswered(t *testing.T) {
	t.Parallel()
	var notes []molten.NotificationInput
	var resolved []string
	r := &Restarter{env: RestartEnv{
		Notify: func(ctx context.Context, input molten.NotificationInput) error {
			notes = append(notes, input)
			return nil
		},
		ResolveNotices: func(ctx context.Context, keyPrefix string) error {
			resolved = append(resolved, keyPrefix)
			return nil
		},
	}}
	ctx := context.Background()
	r.noteProposal(ctx, scheduler.ProposalNotice{Kind: scheduler.ProposalShown, By: "Inès"})
	r.noteProposal(ctx, scheduler.ProposalNotice{Kind: scheduler.ProposalShown})
	r.noteProposal(ctx, scheduler.ProposalNotice{Kind: scheduler.ProposalExpired, By: "Inès"})
	r.noteProposal(ctx, scheduler.ProposalNotice{Kind: scheduler.ProposalExpired})
	r.noteProposal(ctx, scheduler.ProposalNotice{Kind: scheduler.ProposalGone, By: "Inès"})

	if len(notes) != 4 || len(resolved) != 1 || resolved[0] != proposalNoticeKey {
		t.Fatalf("notes %d, resolved %v", len(notes), resolved)
	}
	wantCodes := [][2]string{
		{"notif.queue.proposedTitle", "notif.queue.proposed"},
		{"notif.queue.proposedTitle", "notif.queue.proposedAnon"},
		{"notif.queue.expiredTitle", "notif.queue.expired"},
		{"notif.queue.expiredTitle", "notif.queue.expiredAnon"},
	}
	for i, note := range notes {
		if note.Key != proposalNoticeKey || note.Source != queueNoticeSource || note.Kind != "info" || len(note.Actions) != 0 {
			t.Errorf("note %d is the queue's one card for a proposal, an info with no action that opens a window: %+v", i, note)
		}
		if note.TitleText == nil || note.TitleText.Code != wantCodes[i][0] || note.MessageText == nil || note.MessageText.Code != wantCodes[i][1] {
			t.Errorf("note %d is worded by %+v / %+v, want %v", i, note.TitleText, note.MessageText, wantCodes[i])
		}
	}
	if notes[0].MessageText.Vars["name"] != "Inès" || !strings.Contains(notes[0].Message, "Inès") {
		t.Errorf("the card says who proposed: %+v", notes[0])
	}
	if strings.Contains(notes[1].Message, "Brokk proposes") || !strings.HasPrefix(notes[1].Message, "An agent") {
		t.Errorf("an agent nobody can name is an agent, never Brokk: %q", notes[1].Message)
	}
}

// A priorities file that could not be read is one card of Brokk's flow, like the queue's own file (FR-MC-057): an error that
// never opens the panel unasked, with the way to the file.
func TestAnUnreadablePrioritiesFileIsToldInTheNotificationFlow(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "priorities.json.corrupt-1766000000000")
	note := prioritiesAsideNotice(scheduler.Aside{File: file})
	if note.Source != queueNoticeSource || note.Kind != "error" || note.Quiet || !strings.Contains(note.Key, filepath.Base(file)) {
		t.Fatalf("the card is the queue's, an error and told aloud, keyed to its file: %+v", note)
	}
	if note.TitleText == nil || note.TitleText.Code != "notif.queue.prioritiesAsideTitle" {
		t.Fatalf("the title is worded by a code: %+v", note)
	}
	if note.MessageText == nil || note.MessageText.Code != "notif.queue.prioritiesAside" || note.MessageText.Vars["path"] != file || !strings.Contains(note.Message, file) {
		t.Fatalf("the message names where the file went: %+v", note)
	}
	if len(note.Actions) != 1 {
		t.Fatalf("actions %+v", note.Actions)
	}
	reveal := note.Actions[0]
	if reveal.Gesture != "path:reveal" || reveal.Args["path"] != file || !reveal.Lasting || reveal.LabelText == nil || reveal.LabelText.Code != "notif.agentqueue.showInFolder" {
		t.Fatalf("the action shows the file's folder: %+v", reveal)
	}

	meta := waveobj.MetaMapType{}
	for k, v := range molten.NotificationPublishUpdate(meta, note, time.UnixMilli(1000), "a") {
		meta[k] = v
	}
	if again := molten.NotificationPublishUpdate(meta, prioritiesAsideNotice(scheduler.Aside{File: file}), time.UnixMilli(2000), "b"); again != nil {
		t.Fatalf("the same file told twice: %+v", again)
	}
}
