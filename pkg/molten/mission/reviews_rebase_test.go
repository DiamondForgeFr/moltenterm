// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A pull request GitHub refuses to rebase showed as ready (#3188): MERGEABLE and CLEAN tell of a merge commit only.

// methodsOf is the review package's answer in a test: what the sheet would offer, and whether the settings were read.
func methodsOf(rebases bool, known bool) *MergeMethods {
	return &MergeMethods{
		Rebases: func(string, string, string, string) (bool, bool) { return rebases, known },
		Read:    func(string, string, string) {},
	}
}

func rebasePr(mergeable string, state string, rebaseable string, draft bool) string {
	field := ""
	if rebaseable != "" {
		field = `"rebaseable":` + rebaseable + `,`
	}
	return fmt.Sprintf(`[{"number":9,"title":"Nine","headRefName":"fix/9-x","baseRefName":"develop","isDraft":%v,"updatedAt":"2026-12-29T10:00:00Z",%s"mergeable":%q,"mergeStateStatus":%q}]`, draft, field, mergeable, state)
}

func TestReviewRebaseOf(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ mergeable, state, rebaseable, want string }{
		{"MERGEABLE", "CLEAN", "true", ReviewRebaseAccepted},
		{"MERGEABLE", "CLEAN", "false", ReviewRebaseRefused},
		{"MERGEABLE", "BLOCKED", "false", ReviewRebaseRefused},
		{"MERGEABLE", "CLEAN", "null", ReviewRebaseComputing},
		// GraphQL has no null: it says false while GitHub computes the mergeability, and on a conflict.
		{"UNKNOWN", "UNKNOWN", "false", ReviewRebaseComputing},
		{"CONFLICTING", "DIRTY", "false", ""},
		{"MERGEABLE", "CLEAN", "", ""},
	} {
		if got := ReviewRebaseOf(c.mergeable, c.state, json.RawMessage(c.rebaseable)); got != c.want {
			t.Errorf("ReviewRebaseOf(%q, %q, %q) = %q, want %q", c.mergeable, c.state, c.rebaseable, got, c.want)
		}
	}
}

func TestAPrGithubCannotRebaseIsNotReady(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name       string
		methods    *MergeMethods
		mergeable  string
		state      string
		rebaseable string
		want       string
	}{
		{"refused", methodsOf(true, true), "MERGEABLE", "CLEAN", "false", ReviewMergeCannotRebase},
		{"refused and behind", methodsOf(true, true), "MERGEABLE", "BEHIND", "false", ReviewMergeCannotRebase},
		{"refused with the checks running", methodsOf(true, true), "MERGEABLE", "UNSTABLE", "false", ReviewMergeCannotRebase},
		{"accepted", methodsOf(true, true), "MERGEABLE", "CLEAN", "true", ReviewMergeClean},
		{"still computing", methodsOf(true, true), "MERGEABLE", "CLEAN", "null", ReviewMergeUnknown},
		{"mergeability still computing", methodsOf(true, true), "UNKNOWN", "UNKNOWN", "false", ReviewMergeUnknown},
		{"a conflict stays one", methodsOf(true, true), "CONFLICTING", "DIRTY", "false", ReviewMergeConflicts},
		{"a GitHub without the field", methodsOf(true, true), "MERGEABLE", "CLEAN", "", ReviewMergeClean},
		{"another method", methodsOf(false, true), "MERGEABLE", "CLEAN", "false", ReviewMergeClean},
		{"another method, computing", methodsOf(false, true), "MERGEABLE", "CLEAN", "null", ReviewMergeClean},
		{"method not known", methodsOf(true, false), "MERGEABLE", "CLEAN", "false", ReviewMergeClean},
		{"no source of the method", nil, "MERGEABLE", "CLEAN", "false", ReviewMergeClean},
	} {
		for _, draft := range []bool{false, true} {
			r := MakeReviews(nil, nil, nil)
			r.methods = c.methods
			answer := r.answerOf(reviewsSnapshot(reviewsProject(t, reviewsSfManifest), rebasePr(c.mergeable, c.state, c.rebaseable, draft)))
			prs := listedPrs(answer)
			if len(prs) != 1 || prs[0].Merge != c.want {
				t.Errorf("%s (draft %v): %+v, want merge %q", c.name, draft, prs, c.want)
			}
		}
	}
}

// The method is GitHub's settings and the developer's choice: they are read once, for a PR GitHub refuses to rebase
// only, and the list then says it.
func TestTheMethodIsReadForARefusedPrAndTheListSaysIt(t *testing.T) {
	t.Parallel()
	dir := reviewsProject(t, reviewsSfManifest)
	var known atomic.Bool
	var reads atomic.Int32
	list := rebasePr("MERGEABLE", "CLEAN", "true", false)
	var lock sync.Mutex
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		lock.Lock()
		defer lock.Unlock()
		if name == "gh" && isCollectQuery(args) {
			return collectAnswerFromGh(list, "[]", "[]"), nil
		}
		if name == "gh" {
			return []byte("[]"), nil
		}
		return nil, errors.New("no git here")
	}
	published := make(chan ReviewsAnswer, 100)
	r := MakeReviews(testCollector(t, "", run, nil), run, func(answer ReviewsAnswer) { published <- answer })
	r.methods = &MergeMethods{
		Rebases: func(string, string, string, string) (bool, bool) { return known.Load(), known.Load() },
		Read: func(d string, repo string, base string) {
			if d != dir || repo != "acme/app" || base != "develop" {
				t.Errorf("read for %s %s %s", d, repo, base)
			}
			reads.Add(1)
			known.Store(true)
		},
	}
	readyReviews(t, r, dir)
	if reads.Load() != 0 {
		t.Fatal("nothing is read for a PR GitHub can rebase")
	}
	raw := json.RawMessage(strings.Trim(rebasePr("MERGEABLE", "CLEAN", "false", false), "[]"))
	if _, ok := r.collector.ReplacePr(dir, 9, raw, true); !ok {
		t.Fatal("the PR is in the list")
	}
	if _, err := r.Get(ReviewsRequest{Dir: dir, Passive: true}); err != nil {
		t.Fatal(err)
	}
	if reads.Load() != 0 {
		t.Fatal("a program's passive ask reads nothing")
	}
	for i := 0; i < 3; i++ {
		if _, err := r.Get(ReviewsRequest{Dir: dir}); err != nil {
			t.Fatal(err)
		}
	}
	// Generous: it only bounds a failing run.
	timeout := time.After(time.Minute)
	for {
		select {
		case answer := <-published:
			if len(answer.Ready) == 1 && answer.Ready[0].Merge == ReviewMergeCannotRebase {
				if reads.Load() != 1 {
					t.Errorf("%d reads of the settings", reads.Load())
				}
				return
			}
		case <-timeout:
			t.Fatal("the list never said the rebase is refused")
		}
	}
}

// Settings GitHub does not give (the rules of a private repository on a free plan) leave the method the sheet falls
// back on: the list follows it once the read ended, instead of never knowing.
func TestSettingsThatCannotBeReadLeaveTheSheetsDefault(t *testing.T) {
	t.Parallel()
	r := MakeReviews(nil, nil, nil)
	r.methods = methodsOf(true, false)
	snap := reviewsSnapshot(reviewsProject(t, reviewsSfManifest), rebasePr("MERGEABLE", "CLEAN", "false", false))
	key := methodKey{snap.Dir, "develop"}
	if !r.takeMethodRead(key) || r.takeMethodRead(key) {
		t.Fatal("one read at a time")
	}
	if got := r.answerOf(snap).Ready[0].Merge; got != ReviewMergeClean {
		t.Fatalf("no alarm while the read runs: %s", got)
	}
	r.endMethodRead(key)
	if got := r.answerOf(snap).Ready[0].Merge; got != ReviewMergeCannotRebase {
		t.Fatalf("the sheet's own default once it ended: %s", got)
	}
	if r.takeMethodRead(key) {
		t.Error("not read again at once")
	}
}

func collectorQueryOf(args []string) string {
	for _, arg := range args {
		if strings.HasPrefix(arg, "query=") {
			return arg
		}
	}
	return ""
}

func TestTheListAsksWhetherGithubCanRebase(t *testing.T) {
	t.Parallel()
	args := githubCollectArgs(t.TempDir(), time.Now())
	if !strings.Contains(collectorQueryOf(args), ",canBeRebased,") {
		t.Fatal("the query asks for canBeRebased")
	}
	without := collectorQueryOf(collectWithoutRebase(args))
	if strings.Contains(without, "canBeRebased") || !strings.Contains(without, "mergeStateStatus,reviewDecision") {
		t.Fatalf("the query without it: %s", without)
	}
	node := `{"number":4,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"%s}`
	for field, want := range map[string]string{`,"canBeRebased":false`: `"rebaseable":false`, `,"canBeRebased":true`: `"rebaseable":true`, "": ""} {
		out, err := openPrsJson([]json.RawMessage{json.RawMessage(fmt.Sprintf(node, field))})
		if err != nil {
			t.Fatal(err)
		}
		if want == "" && strings.Contains(string(out), "rebaseable") {
			t.Errorf("no answer is no field: %s", out)
		}
		if !strings.Contains(string(out), want) {
			t.Errorf("%s: %s", field, out)
		}
	}
}

// An older GitHub Enterprise refuses the whole query for a field it does not know: the list is read without it, and the
// next reads do not try again.
func TestAGithubWithoutTheFieldStillGivesItsList(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	with, without := 0, 0
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		if !isCollectQuery(args) {
			return []byte("[]"), nil
		}
		if strings.Contains(collectorQueryOf(args), "canBeRebased") {
			with++
			return []byte(`{"errors":[{"message":"Field 'canBeRebased' doesn't exist on type 'PullRequest'"}]}`), errors.New("gh " + strings.Join(args, " ") + ": exit status 1")
		}
		without++
		return []byte(collectAnswer), nil
	}
	for i := 0; i < 2; i++ {
		snap := CollectGithub(context.Background(), run, dir)
		if snap.State != GithubStateOk || !strings.Contains(string(snap.Prs), `"number":4`) {
			t.Fatalf("the list: %+v", snap)
		}
	}
	if with != 1 || without != 2 {
		t.Errorf("%d queries with the field, %d without", with, without)
	}
}

// Another failure is not taken for a missing field, although the command line gh repeats holds its name.
func TestAnotherFailureIsNotAskedTwice(t *testing.T) {
	t.Parallel()
	calls := 0
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		calls++
		return nil, errors.New("gh " + strings.Join(args, " ") + ": HTTP 503: the server doesn't exist")
	}
	if snap := CollectGithub(context.Background(), run, t.TempDir()); snap.State == GithubStateOk {
		t.Fatalf("the read failed: %+v", snap)
	}
	if calls != 1 {
		t.Errorf("%d calls", calls)
	}
}

// AC-2, AC-7: after the agent's push the PR is read again until GitHub has computed the rebase, then shows what it says.
func TestAPushedPrIsFollowedUntilGithubKnowsItsRebase(t *testing.T) {
	t.Parallel()
	for answer, want := range map[string]string{"true": ReviewMergeClean, "false": ReviewMergeCannotRebase} {
		f := makePushFixtureMerging(t, methodsOf(true, true), answer)
		f.pr9()
		f.gh.pushTo(pushedNewHead)
		f.reviews.RepoChanged(f.dir)
		f.waitPublished("the pushed head being checked", func(pr ReviewPr) bool {
			return pr.HeadOid == pushedNewHead && pr.Mergeable == "MERGEABLE" && pr.Merge == ReviewMergeUnknown
		})
		f.waitPublished("GitHub's answer", func(pr ReviewPr) bool { return pr.HeadOid == pushedNewHead && pr.Merge == want })
		waitFollowsIdle(t, f.reviews)
		f.lock.Lock()
		for _, list := range f.answers {
			for _, pr := range list.Ready {
				if answer == "false" && pr.HeadOid == pushedNewHead && pr.Merge == ReviewMergeClean {
					t.Error("shown ready before GitHub answered")
				}
				if answer == "true" && pr.Merge == ReviewMergeCannotRebase {
					t.Error("shown refused before GitHub answered")
				}
			}
		}
		f.lock.Unlock()
	}
}
