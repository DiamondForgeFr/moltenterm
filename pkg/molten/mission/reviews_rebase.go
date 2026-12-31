// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// A pull request GitHub cannot rebase (#3188). GitHub's mergeable and mergeStateStatus answer for a merge commit: a
// branch whose merge is clean can still hold a merge commit, or commits git cannot replay one by one on the base (a
// stacked branch whose base PR was itself merged by rebase still holds the old copies of its commits). GitHub then says
// MERGEABLE and CLEAN, and refuses the rebase. So the list asks for GitHub's own answer (canBeRebased, in the query it
// already sends; rebaseable in REST), and a PR that would merge by rebase takes it as it takes a conflict. A repository
// that merges another way keeps the row it had.

const (
	// ReviewMergeCannotRebase: the PR would merge by rebase and GitHub refuses to rebase it. Ranked with a conflict: the
	// branch has to be rebased before anything else.
	ReviewMergeCannotRebase = "cannotrebase"

	// What GitHub says of the rebase. "" is no answer: a GitHub that has no such field, or a conflict, which already says
	// it. Computing is GitHub still working it out, never a refusal.
	ReviewRebaseRefused   = "refused"
	ReviewRebaseComputing = "computing"
	ReviewRebaseAccepted  = "accepted"

	canBeRebasedField = "canBeRebased"

	// How long a repository whose settings or rules could not be read is left alone.
	mergeMethodRetryEvery = 10 * time.Minute
)

// ReviewRebaseOf reads GitHub's answer on the rebase: rebaseable as JSON (true, false, null while GitHub computes it),
// empty when it was not asked. GraphQL's canBeRebased has no null: it says false while the mergeability is computed and
// on a conflict, where it tells nothing.
func ReviewRebaseOf(mergeable string, mergeState string, rebaseable json.RawMessage) string {
	answer := string(bytes.TrimSpace(rebaseable))
	if answer == "" {
		return ""
	}
	switch ReviewConflictOf(mergeable, mergeState) {
	case ReviewConflictConflicting:
		return ""
	case ReviewConflictComputing:
		return ReviewRebaseComputing
	}
	switch answer {
	case "true":
		return ReviewRebaseAccepted
	case "false":
		return ReviewRebaseRefused
	}
	return ReviewRebaseComputing
}

// MergeMethods is what the Validate sheet knows of the method a PR merges with, which the review package reads and keeps
// (the repository's settings, the base's rules, the method last chosen); the list never works it out a second way.
type MergeMethods struct {
	// Rebases: whether the sheet would offer a rebase first for a PR of head into base, from what is at hand, without a
	// call. known is false while GitHub's settings were not read.
	Rebases func(dir string, repo string, base string, head string) (rebases bool, known bool)
	// Read asks GitHub for those settings, one call for the repository and one for the base.
	Read func(dir string, repo string, base string)
}

var liveMergeMethods atomic.Pointer[MergeMethods]

// SetMergeMethods registers the review package's answer for the list; nil removes it, and no PR is then told as refused.
func SetMergeMethods(methods *MergeMethods) {
	liveMergeMethods.Store(methods)
}

func (r *Reviews) mergeMethods() *MergeMethods {
	if r.methods != nil {
		return r.methods
	}
	return liveMergeMethods.Load()
}

type methodKey struct {
	dir  string
	base string
}

type methodRead struct {
	at      time.Time
	running bool
}

// wouldRebase: the PR would merge by rebase, and whether that is known. Settings that could not be read (GitHub refuses
// the rules of a private repository on a free plan) leave the default the sheet itself falls back on.
func (r *Reviews) wouldRebase(dir string, repo string, base string, head string) (rebases bool, known bool) {
	methods := r.mergeMethods()
	if methods == nil || repo == "" {
		return false, false
	}
	rebases, known = methods.Rebases(dir, repo, base, head)
	return rebases, known || r.methodsAsked(methodKey{dir, base})
}

func (r *Reviews) methodsAsked(key methodKey) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	read := r.methodReads[key]
	return read != nil && !read.running
}

// takeMethodRead: whether the settings are to be read now for the base.
func (r *Reviews) takeMethodRead(key methodKey) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	read := r.methodReads[key]
	if read != nil && (read.running || r.now().Sub(read.at) < mergeMethodRetryEvery) {
		return false
	}
	if r.methodReads == nil {
		r.methodReads = map[methodKey]*methodRead{}
	}
	r.methodReads[key] = &methodRead{at: r.now(), running: true}
	return true
}

func (r *Reviews) endMethodRead(key methodKey) {
	r.lock.Lock()
	defer r.lock.Unlock()
	if read := r.methodReads[key]; read != nil {
		read.running = false
	}
}

// applyRebase gives a PR GitHub cannot rebase its merge state, when it would merge by rebase. While the method is not
// known the row stays as GitHub's mergeability tells it: no alarm on a guess. ask: the settings are then read in the
// background, for a listed PR GitHub refuses to rebase only, and the list is published again with the answer.
func (r *Reviews) applyRebase(answer *ReviewsAnswer, ask bool) {
	unknown := map[string]bool{}
	apply := func(list []ReviewPr) {
		for i := range list {
			pr := &list[i]
			if pr.rebase != ReviewRebaseRefused && pr.rebase != ReviewRebaseComputing {
				continue
			}
			if pr.Merge == ReviewMergeConflicts || pr.Merge == ReviewMergeUnknown {
				continue
			}
			rebases, known := r.wouldRebase(answer.Dir, answer.Repo, pr.Base, pr.Branch)
			if !known {
				unknown[pr.Base] = true
				continue
			}
			if !rebases {
				continue
			}
			pr.Merge = ReviewMergeUnknown
			if pr.rebase == ReviewRebaseRefused {
				pr.Merge = ReviewMergeCannotRebase
			}
		}
	}
	apply(answer.Ready)
	apply(answer.Drafts)
	methods := r.mergeMethods()
	if !ask || methods == nil || answer.Repo == "" {
		return
	}
	for base := range unknown {
		key := methodKey{answer.Dir, base}
		if !r.takeMethodRead(key) {
			continue
		}
		dir, repo := answer.Dir, answer.Repo
		goRecovered("molten:mission:reviews:methods", func() {
			func() {
				defer r.endMethodRead(key)
				methods.Read(dir, repo, key.base)
			}()
			r.publishCurrent(dir)
		})
	}
}

// asksRebaseable: a PR read on its own is asked about its rebase too, once its mergeability is computed without a
// conflict, unless it is known to merge another way.
func (r *Reviews) asksRebaseable(dir string, repo string, pr ghReviewPr) bool {
	if r.mergeMethods() == nil || ReviewConflictOf(pr.Mergeable, pr.MergeStateStatus) != ReviewConflictNone {
		return false
	}
	rebases, known := r.wouldRebase(dir, repo, pr.BaseRefName, pr.HeadRefName)
	return rebases || !known
}

// readRebaseable asks GitHub whether it can rebase a PR read on its own: `gh pr view` has no field for it. null when
// GitHub is still computing it or did not answer, so the PR is read again rather than shown ready.
func (r *Reviews) readRebaseable(ctx context.Context, dir string, repoRef string, number int) json.RawMessage {
	args := ghRepoArgs(repoRef, []string{"api", "repos/{owner}/{repo}/pulls/" + strconv.Itoa(number), "--jq", ".rebaseable"})
	out, err := r.run(ctx, dir, "gh", args...)
	answer := strings.TrimSpace(string(out))
	if err != nil || (answer != "true" && answer != "false") {
		return json.RawMessage("null")
	}
	return json.RawMessage(answer)
}

// withRebaseable adds the answer to the PR as gh printed it, under the name the list reads.
func withRebaseable(raw json.RawMessage, rebaseable json.RawMessage) json.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return raw
	}
	fields["rebaseable"] = rebaseable
	out, err := json.Marshal(fields)
	if err != nil {
		return raw
	}
	return out
}
