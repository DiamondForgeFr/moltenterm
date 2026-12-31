// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentsign"
	"github.com/wavetermdev/waveterm/pkg/molten/secfix"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wps"
)

// The Reviews view (FR-REV-001, DS-REV-001): the pull requests waiting for the developer's review, derived from the
// collector's snapshot, so the view and `molten review list` read GitHub through the collector's limits and add no
// poller of their own. A PR is ready for review when it is open, not a draft and targets the project's PR target
// branch: under the sf-workflow guard that is exactly the tickets In Review, without reading the board. The test
// reports and the tickets' titles are one extra gh call for all the listed PRs, made only while someone asks.

// must match the names in frontend/moltenterm-shell/reviews/reviews-client.ts
const (
	ReviewsCommand = "moltenmissionreviews"
	ReviewsEvent   = "molten:mission:reviews"
)

const (
	ReviewMergeClean     = "clean"
	ReviewMergeBehind    = "behind"
	ReviewMergeConflicts = "conflicts"
	ReviewMergeBlocked   = "blocked"
	ReviewMergeFailing   = "failing"
	ReviewMergeRunning   = "running"
	ReviewMergeUnknown   = "unknown"

	// What GitHub's mergeability says of a conflict with the base, for the review list and the Validate plan alike.
	ReviewConflictNone        = ""
	ReviewConflictConflicting = "conflicting"
	ReviewConflictComputing   = "computing"

	ReviewReportPresent = "present"
	ReviewReportMissing = "missing"
	ReviewReportUnknown = "unknown"
	// No report found in a project that does not use SaaSFoundry, which alone asks for one (#2701): not a blocker.
	ReviewReportOptional = "optional"

	ReviewCheckSuccess = "success"
	ReviewCheckFailure = "failure"
	ReviewCheckPending = "pending"
	ReviewCheckNeutral = "neutral"
	ReviewCheckNone    = "none"

	ReviewTicketFromClosing = "closing"
	ReviewTicketFromBranch  = "branch"

	// Whether a PR closes its ticket (ReviewPr.TicketCloses).
	ReviewClosesTicket = "yes"
	ReviewKeepsTicket  = "no"

	ReviewTargetFromSaaSFoundry = ".saasfoundry.json workflow.prTargetBranch"
	ReviewTargetFromTrunk       = "the trunk"
)

const (
	// NFR-REV-002: the reports are read again at most once a minute per project while the PRs stay the same, and at
	// most every 10 s whatever happens (a forced refresh, a new PR).
	reviewReportsMaxAge      = time.Minute
	reviewReportsMinInterval = minForcedInterval
	reviewReportsTimeout     = 45 * time.Second
	// The last comments of a PR and of its ticket where a test report is looked for.
	reviewCommentsRead = 15
	// The last commits of a PR whose Molten-Agent trailers name who worked on it (#847).
	reviewCommitsRead = 30
	// The PRs whose reports one query reads; past it, the oldest updated show their report as unknown.
	maxReviewReportPrs = 30
)

var reviewFailureWords = []string{"FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"}
var reviewPendingWords = []string{"PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"}

// The usual wordings of a test report heading (#789): sf-workflow prescribes no heading, so agents write "## Test
// report", "## AI Testing report (PR #763)", "## AI testing (built app, ...)", "## Test results" or the French ones.
var testReportHeadingRe = regexp.MustCompile(`(?i)\b(?:test(?:ing)?\s+(?:report|results?)|ai[\s-]+testing|rapports?\s+de\s+tests?|r[ée]sultats?\s+(?:des\s+|de\s+)?tests?)\b`)
var testReportPlanRe = regexp.MustCompile(`(?i)\bplan\b`)
var leadingBoldRe = regexp.MustCompile(`^(?:\*\*|__)(.+?)(?:\*\*|__)`)

type ReviewsRequest struct {
	Dir   string `json:"dir"`
	Force bool   `json:"force,omitempty"`
	// Passive: the rail's counts (#688), read through Collector.WarmReviews. It starts the reports query only for a
	// window (window below) and only for a pull request that waits on the read of its threads alone
	// (reviews_passive.go); the ships and the security scans are never read for it.
	Passive bool `json:"passive,omitempty"`
	// window: the ask comes from a MoltenTerm window. The route sets it from who sent the request (handleFrom), so a
	// request cannot claim it: a program in a terminal that asks passively starts no read.
	window bool
}

type ReviewCheck struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Local bool   `json:"local,omitempty"`
	// The GitHub Actions workflow, the check's page, and the run and job ids its page names (#797).
	Workflow string `json:"workflow,omitempty"`
	Url      string `json:"url,omitempty"`
	RunId    int64  `json:"runid,omitempty"`
	JobId    int64  `json:"jobid,omitempty"`
	// When GitHub last heard of the check (RFC 3339), and for a local CI check nothing runs any more, when it
	// stopped in ms (#1713).
	StartedAt string `json:"startedat,omitempty"`
	StoppedAt int64  `json:"stoppedat,omitempty"`
	// When the check finished (RFC 3339), "" while it runs: the card says since when the CI is over (#1876).
	CompletedAt string `json:"completedat,omitempty"`
}

type ReviewCi struct {
	State   string `json:"state"`
	Success int    `json:"success"`
	Failure int    `json:"failure"`
	Pending int    `json:"pending"`
	// Local CI checks nothing here runs (#1713): interrupted, waiting for the approval of the project's commands, or
	// with no run on this computer.
	Interrupted int           `json:"interrupted,omitempty"`
	Untrusted   int           `json:"untrusted,omitempty"`
	NotLocal    int           `json:"notlocal,omitempty"`
	Checks      []ReviewCheck `json:"checks"`
}

type ReviewReport struct {
	State string `json:"state"`
	Url   string `json:"url,omitempty"`
	// Where it was found: "pr" or "ticket".
	Where string `json:"where,omitempty"`
}

type ReviewPr struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Url    string `json:"url"`
	Branch string `json:"branch"`
	Base   string `json:"base"`
	// The head commit and the base branch's tip as GitHub has them (the Review tab's diff, FR-REV-002).
	HeadOid     string `json:"headoid,omitempty"`
	BaseOid     string `json:"baseoid,omitempty"`
	Author      string `json:"author,omitempty"`
	Draft       bool   `json:"draft,omitempty"`
	CreatedAt   string `json:"createdat"`
	UpdatedAt   string `json:"updatedat"`
	Ticket      int    `json:"ticket,omitempty"`
	TicketFrom  string `json:"ticketfrom,omitempty"`
	TicketTitle string `json:"tickettitle,omitempty"`
	TicketUrl   string `json:"ticketurl,omitempty"`
	// TicketCloses (FR-REV-037): whether the PR closes its ticket, by GitHub's own link or by a closing keyword of its body
	// (ReviewClosesTicket, ReviewKeepsTicket: "Part of #N" keeps it); empty when the PR has no ticket. The panel tells a
	// part of a ticket from its whole delivery with it, and an empty value keeps the doubt.
	TicketCloses string `json:"ticketcloses,omitempty"`
	// GitHub's mergeable and mergeStateStatus as read, and what the review makes of them (ReviewMerge…).
	Mergeable  string `json:"mergeable,omitempty"`
	MergeState string `json:"mergestate,omitempty"`
	Merge      string `json:"merge"`
	// GitHub's reviewDecision (APPROVED, REVIEW_REQUIRED, CHANGES_REQUESTED, or empty), why a PR is blocked (#797).
	ReviewDecision string       `json:"reviewdecision,omitempty"`
	Ci             ReviewCi     `json:"ci"`
	Report         ReviewReport `json:"report"`
	// Comments written in MoltenTerm and not published yet; the review store (DS-REV-007) fills it.
	Unpublished int `json:"unpublished"`
	// Agents: who worked on the PR, the last agent first (#847): the commits' Molten-Agent trailers once the reports
	// query read them, then the body's signature block. Empty: unknown agent.
	Agents []agentsign.Signature `json:"agents,omitempty"`
	// WaitsOn (#1841): the open PRs or issues the PR waits on, once the reports query read them (reviews_waits.go).
	WaitsOn []ReviewDependency `json:"waitson,omitempty"`
	// SecurityBlock (FR-REV-036): the fingerprint of the security block the PR's failed scan belongs to, once its
	// advisories were read (reviews_security.go); the block itself is in the answer's SecurityBlocks.
	SecurityBlock string `json:"securityblock,omitempty"`
	// Threads (FR-REV-037): its review threads, once the reports query read them. Always sent: a pull request whose
	// threads were not read is not ready to merge.
	Threads ReviewThreads `json:"threads"`
	// LocalRun (#3169): the local CI that waits or works on the PR's head now, nil when none does.
	LocalRun *ReviewLocalRun `json:"localrun,omitempty"`
	// What the PR's body says it waits on, read with the PR.
	declared []reviewDeclared
	// What GitHub says of rebasing it (ReviewRebase…, #3188); applyRebase makes the merge state of it.
	rebase string
}

type ReviewsAnswer struct {
	Dir     string `json:"dir"`
	Missing bool   `json:"missing,omitempty"`
	// The GitHub state of the collector (GithubState…); empty until GitHub was read once.
	State   string `json:"state,omitempty"`
	Message string `json:"message,omitempty"`
	Repo    string `json:"repo,omitempty"`
	Url     string `json:"url,omitempty"`
	// The branch the listed PRs target, and where its name was read.
	Target     string     `json:"target,omitempty"`
	TargetFrom string     `json:"targetfrom,omitempty"`
	Ready      []ReviewPr `json:"ready"`
	Drafts     []ReviewPr `json:"drafts"`
	// The PRs merged into the target lately (#843), and why they could not be read.
	Merged      []ReviewMergedPr `json:"merged"`
	MergedError string           `json:"mergederror,omitempty"`
	// The pull requests could not be read (the collector's prs section).
	PrsError     string `json:"prserror,omitempty"`
	GithubAt     int64  `json:"githubat,omitempty"`
	Refreshing   bool   `json:"refreshing,omitempty"`
	ReportsAt    int64  `json:"reportsat,omitempty"`
	ReportsError string `json:"reportserror,omitempty"`
	// The project's failed dependency or security scans (FR-REV-036, reviews_security.go): the sets of advisories that
	// block pull requests and why a block is or is not shared, the checks that look like the scan and wait for the
	// developer's answer, and the scans whose advisories could not be read. Empty until a failed scan was read.
	SecurityBlocks []secfix.Block  `json:"securityblocks,omitempty"`
	SecurityOffers []secfix.Offer  `json:"securityoffers,omitempty"`
	SecurityUnread []secfix.Unread `json:"securityunread,omitempty"`
	// The fixes of those blocks (FR-REV-036 AC9 to AC13, reviews_securityfix.go): the ones in flight and the ones that ended
	// lately, whether the developer asked for them or the consent started them.
	SecurityFixes []secfix.Fix `json:"securityfixes,omitempty"`
	// The tickets that hold parts (FR-REV-037, reviews_parts.go): the listed pull requests' tickets with sub-tickets, and
	// their parents, once the reports query read them. PartsRead says the read succeeded, even with no ticket holding
	// parts; without it (GitHub could not be read) the panel shows the pull requests as it always did.
	TicketParts []ReviewTicketParts `json:"ticketparts,omitempty"`
	PartsRead   bool                `json:"partsread,omitempty"`
}

type ghReviewRollup struct {
	Name         string `json:"name"`
	Context      string `json:"context"`
	Status       string `json:"status"`
	Conclusion   string `json:"conclusion"`
	State        string `json:"state"`
	WorkflowName string `json:"workflowName"`
	StartedAt    string `json:"startedAt"`
	CompletedAt  string `json:"completedAt"`
	DetailsUrl   string `json:"detailsUrl"`
	TargetUrl    string `json:"targetUrl"`
}

type ghReviewPr struct {
	Number            int    `json:"number"`
	Title             string `json:"title"`
	Url               string `json:"url"`
	HeadRefName       string `json:"headRefName"`
	BaseRefName       string `json:"baseRefName"`
	HeadRefOid        string `json:"headRefOid"`
	BaseRefOid        string `json:"baseRefOid"`
	IsDraft           bool   `json:"isDraft"`
	IsCrossRepository bool   `json:"isCrossRepository"`
	CreatedAt         string `json:"createdAt"`
	UpdatedAt         string `json:"updatedAt"`
	Mergeable         string `json:"mergeable"`
	MergeStateStatus  string `json:"mergeStateStatus"`
	// true, false, or null while GitHub computes it; absent when it was not asked (a cached snapshot, an older GitHub).
	Rebaseable     json.RawMessage `json:"rebaseable"`
	ReviewDecision string          `json:"reviewDecision"`
	Body           string          `json:"body"`
	Author         struct {
		Login string `json:"login"`
	} `json:"author"`
	StatusCheckRollup       []ghReviewRollup `json:"statusCheckRollup"`
	ClosingIssuesReferences []struct {
		Number int `json:"number"`
	} `json:"closingIssuesReferences"`
}

func reviewCheckState(entry ghReviewRollup) string {
	if entry.Status != "" && !strings.EqualFold(entry.Status, "COMPLETED") {
		return ReviewCheckPending
	}
	word := strings.ToUpper(entry.Conclusion)
	if word == "" {
		word = strings.ToUpper(entry.State)
	}
	switch {
	case word == "SUCCESS":
		return ReviewCheckSuccess
	case containsWord(reviewFailureWords, word):
		return ReviewCheckFailure
	case containsWord(reviewPendingWords, word):
		return ReviewCheckPending
	}
	return ReviewCheckNeutral
}

func containsWord(words []string, word string) bool {
	for _, w := range words {
		if w == word {
			return true
		}
	}
	return false
}

var actionsJobUrlRe = regexp.MustCompile(`/actions/runs/(\d+)(?:/job/(\d+))?`)

// reviewCheckIds reads the run and job ids of a GitHub Actions check from its page.
func reviewCheckIds(url string) (int64, int64) {
	m := actionsJobUrlRe.FindStringSubmatch(url)
	if m == nil {
		return 0, 0
	}
	var run, job int64
	fmt.Sscanf(m[1], "%d", &run)
	if m[2] != "" {
		fmt.Sscanf(m[2], "%d", &job)
	}
	return run, job
}

// rollupStartedAt orders an entry's check among the runs of the head. GitHub prints the zero time
// (0001-01-01T00:00:00Z) for a check not started yet: a queued check is the newest attempt.
func rollupStartedAt(entry ghReviewRollup) string {
	started := entry.StartedAt
	if strings.HasPrefix(started, "0001-") {
		started = ""
	}
	if started == "" && entry.Status != "" && !strings.EqualFold(entry.Status, "COMPLETED") {
		return "9999"
	}
	if started == "" && !strings.HasPrefix(entry.CompletedAt, "0001-") {
		return entry.CompletedAt
	}
	return started
}

// SummarizeReviewChecks folds a PR's checks the way the CI remote tab does (summarizeChecks in github.ts): GitHub's
// jobs and the local-* statuses, each check once, GitHub's first. A check is its workflow and its name, and the run
// that started last wins (#797): the rollup holds every run of the head (a draft's run that skipped a job, then the
// ready one where it failed, then its rerun) in no order of time.
func SummarizeReviewChecks(rollup []ghReviewRollup) ReviewCi {
	byKey := map[string]ReviewCheck{}
	startedAt := map[string]string{}
	for _, entry := range rollup {
		name := entry.Name
		if name == "" {
			name = entry.Context
		}
		if name == "" {
			continue
		}
		key := entry.WorkflowName + "\x00" + name
		started := rollupStartedAt(entry)
		if prev, ok := startedAt[key]; ok && started < prev {
			continue
		}
		startedAt[key] = started
		url := entry.DetailsUrl
		if url == "" {
			url = entry.TargetUrl
		}
		check := ReviewCheck{Name: name, State: reviewCheckState(entry), Local: strings.HasPrefix(name, "local-"),
			Workflow: entry.WorkflowName, Url: url}
		check.RunId, check.JobId = reviewCheckIds(url)
		if started != "9999" {
			check.StartedAt = started
		}
		if completed := entry.CompletedAt; completed != "" && !strings.HasPrefix(completed, "0001-") && strings.EqualFold(entry.Status, "COMPLETED") {
			check.CompletedAt = completed
		}
		byKey[key] = check
	}
	ci := ReviewCi{State: ReviewCheckNone, Checks: []ReviewCheck{}}
	for _, check := range byKey {
		ci.Checks = append(ci.Checks, check)
	}
	sort.Slice(ci.Checks, func(i, j int) bool {
		a, b := ci.Checks[i], ci.Checks[j]
		if a.Local != b.Local {
			return !a.Local
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.Workflow < b.Workflow
	})
	countReviewCi(&ci)
	return ci
}

// countReviewCi counts the checks by state and names the whole: a failure first, then what runs, then what nothing
// runs.
func countReviewCi(ci *ReviewCi) {
	ci.Success, ci.Failure, ci.Pending, ci.Interrupted, ci.Untrusted, ci.NotLocal = 0, 0, 0, 0, 0, 0
	for _, check := range ci.Checks {
		switch check.State {
		case ReviewCheckSuccess:
			ci.Success++
		case ReviewCheckFailure:
			ci.Failure++
		case ReviewCheckPending:
			ci.Pending++
		case ReviewCheckInterrupted:
			ci.Interrupted++
		case ReviewCheckUntrusted:
			ci.Untrusted++
		case ReviewCheckNotLocal:
			ci.NotLocal++
		}
	}
	ci.State = ReviewCheckNone
	switch {
	case ci.Failure > 0:
		ci.State = ReviewCheckFailure
	case ci.Pending > 0:
		ci.State = ReviewCheckPending
	case ci.Untrusted > 0:
		ci.State = ReviewCheckUntrusted
	case ci.Interrupted > 0:
		ci.State = ReviewCheckInterrupted
	case ci.NotLocal > 0:
		ci.State = ReviewCheckNotLocal
	case ci.Success > 0:
		ci.State = ReviewCheckSuccess
	case len(ci.Checks) > 0:
		ci.State = ReviewCheckNeutral
	}
}

// ParseReviewChecks folds a statusCheckRollup as gh prints it (gh pr view --json statusCheckRollup), for the merge plan
// of the Review tab (FR-REV-012).
func ParseReviewChecks(raw json.RawMessage) (ReviewCi, error) {
	var rollup []ghReviewRollup
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &rollup); err != nil {
			return ReviewCi{State: ReviewCheckNone, Checks: []ReviewCheck{}}, err
		}
	}
	return SummarizeReviewChecks(rollup), nil
}

// ReviewMergeOf names GitHub's mergeStateStatus in the review's words (FR-REV-001-AC2).
func ReviewMergeOf(mergeState string) string {
	switch strings.ToUpper(mergeState) {
	case "CLEAN", "HAS_HOOKS":
		return ReviewMergeClean
	case "BEHIND":
		return ReviewMergeBehind
	case "DIRTY":
		return ReviewMergeConflicts
	case "BLOCKED":
		return ReviewMergeBlocked
	case "UNSTABLE":
		return ReviewMergeFailing
	}
	return ReviewMergeUnknown
}

// ReviewConflictOf reads a conflict with the base from GitHub's mergeable and mergeStateStatus (gh's words). GitHub
// computes mergeable lazily after a push to the head or the base: UNKNOWN means it is still computing.
func ReviewConflictOf(mergeable string, mergeState string) string {
	state := strings.ToUpper(mergeState)
	switch {
	case strings.EqualFold(mergeable, "CONFLICTING") || state == "DIRTY":
		return ReviewConflictConflicting
	case strings.EqualFold(mergeable, "UNKNOWN") || state == "UNKNOWN" || state == "":
		return ReviewConflictComputing
	}
	return ReviewConflictNone
}

// ReviewMergeOfPr is a row's merge state (#683): the conflict as the Validate plan reads it first, so the row and the
// plan agree, then mergeStateStatus. A draft has no merge state of its own; mergeable still tells it is clean.
func ReviewMergeOfPr(mergeable string, mergeState string) string {
	switch ReviewConflictOf(mergeable, mergeState) {
	case ReviewConflictConflicting:
		return ReviewMergeConflicts
	case ReviewConflictComputing:
		return ReviewMergeUnknown
	}
	if strings.EqualFold(mergeState, "DRAFT") && strings.EqualFold(mergeable, "MERGEABLE") {
		return ReviewMergeClean
	}
	return ReviewMergeOf(mergeState)
}

// reviewMergeWithChecks reads GitHub's UNSTABLE with the checks (#1059): GitHub says UNSTABLE while a check it does
// not require is still running too, which is no failure until one fails.
func reviewMergeWithChecks(merge string, ci ReviewCi) string {
	if merge == ReviewMergeFailing && ci.Failure == 0 && ci.Pending > 0 {
		return ReviewMergeRunning
	}
	return merge
}

// TicketOfBranch is the ticket a branch names in the project (ticketref: its branchNaming, else the default naming), 0
// when it names none.
func TicketOfBranch(dir string, branch string) int {
	return ticketref.OfBranch(dir, branch)
}

// prTicket is a PR's ticket through ticketref (its closing issue, else its head branch) and where Reviews says it
// comes from (ReviewTicketFrom…).
func prTicket(res *ticketref.Resolver, refs []struct {
	Number int `json:"number"`
}, branch string) (int, string) {
	closing := make([]int, 0, len(refs))
	for _, ref := range refs {
		closing = append(closing, ref.Number)
	}
	switch n, from := res.Ticket(closing, branch); from {
	case ticketref.FromClosing:
		return n, ReviewTicketFromClosing
	case ticketref.FromBranch:
		return n, ReviewTicketFromBranch
	}
	return 0, ""
}

// prClosesTicket says whether the PR closes its ticket: the issues it closes are read as the merge does (#3079), GitHub's
// link first, then the closing keywords of its body, which a PR into the trunk of a release line has none of in the link.
func prClosesTicket(ticket int, pr ghReviewPr, repo string) string {
	if ticket <= 0 {
		return ""
	}
	refs := make([]int, 0, len(pr.ClosingIssuesReferences))
	for _, ref := range pr.ClosingIssuesReferences {
		refs = append(refs, ref.Number)
	}
	if slices.Contains(ticketref.ClosingIssues(refs, pr.Body, repo), ticket) {
		return ReviewClosesTicket
	}
	return ReviewKeepsTicket
}

// ReviewRollup is one entry of a PR's statusCheckRollup as gh returns it.
type ReviewRollup = ghReviewRollup

// reviewTarget is the branch the reviewed PRs target: the declared PR target branch, else the trunk the collector
// resolved, else the configured one.
func reviewTarget(snap Snapshot) (string, string) {
	if target := molten.PrTargetBranch(snap.Dir); target != "" {
		return target, ReviewTargetFromSaaSFoundry
	}
	if snap.Git != nil && snap.Git.Trunk != "" {
		return snap.Git.Trunk, ReviewTargetFromTrunk
	}
	return molten.ResolvedBranches(snap.Dir).Trunk, ReviewTargetFromTrunk
}

func makeReviewPr(pr ghReviewPr, ticketRes *ticketref.Resolver) ReviewPr {
	rtn := ReviewPr{
		Number:     pr.Number,
		Title:      pr.Title,
		Url:        pr.Url,
		Branch:     pr.HeadRefName,
		Base:       pr.BaseRefName,
		HeadOid:    pr.HeadRefOid,
		BaseOid:    pr.BaseRefOid,
		Author:     pr.Author.Login,
		Draft:      pr.IsDraft,
		CreatedAt:  pr.CreatedAt,
		UpdatedAt:  pr.UpdatedAt,
		Mergeable:  pr.Mergeable,
		MergeState: pr.MergeStateStatus,
		Merge:      ReviewMergeOfPr(pr.Mergeable, pr.MergeStateStatus),
		Ci:         SummarizeReviewChecks(pr.StatusCheckRollup),
		Report:     ReviewReport{State: ReviewReportUnknown},
		// A snapshot cached before the field was asked reads as no decision.
		ReviewDecision: pr.ReviewDecision,
		rebase:         ReviewRebaseOf(pr.Mergeable, pr.MergeStateStatus, pr.Rebaseable),
	}
	rtn.Agents, _ = agentsign.PrAgents(nil, pr.Body)
	rtn.Ticket, rtn.TicketFrom = prTicket(ticketRes, pr.ClosingIssuesReferences, pr.HeadRefName)
	rtn.Merge = reviewMergeWithChecks(rtn.Merge, rtn.Ci)
	rtn.declared = withDeclared(nil, rtn, pr.Body, ReviewWaitFromBody)
	return rtn
}

// BuildReviews derives the review list from a collector snapshot (DS-REV-001): open PRs of the repository itself
// whose base is the target branch, newest update first, drafts apart. Reports stay unknown here.
func BuildReviews(snap Snapshot) ReviewsAnswer {
	answer := ReviewsAnswer{Dir: snap.Dir, Missing: snap.Missing, Ready: []ReviewPr{}, Drafts: []ReviewPr{}, Merged: []ReviewMergedPr{}, GithubAt: snap.GithubAt, Refreshing: snap.Refreshing}
	answer.Target, answer.TargetFrom = reviewTarget(snap)
	gh := snap.Github
	if gh == nil {
		return answer
	}
	answer.State, answer.Message, answer.Repo, answer.Url = gh.State, gh.Message, gh.Repo, gh.Url
	answer.PrsError = gh.Errors["prs"]
	ticketRes := ticketref.For(snap.Dir)
	answer.MergedError = gh.Errors["merged"]
	if merged, err := buildMerged(gh.Merged, answer.Target, snap.GithubAt, ticketRes); err != nil {
		answer.MergedError = "the merged pull requests could not be read: " + err.Error()
	} else {
		answer.Merged = merged
	}
	var prs []ghReviewPr
	if len(gh.Prs) > 0 {
		if err := json.Unmarshal(gh.Prs, &prs); err != nil {
			answer.PrsError = "the pull requests could not be read: " + err.Error()
			return answer
		}
	}
	for _, pr := range prs {
		if pr.IsCrossRepository || pr.BaseRefName != answer.Target {
			continue
		}
		row := makeReviewPr(pr, ticketRes)
		row.TicketCloses = prClosesTicket(row.Ticket, pr, answer.Repo)
		if row.Draft {
			answer.Drafts = append(answer.Drafts, row)
		} else {
			answer.Ready = append(answer.Ready, row)
		}
	}
	newestFirst := func(list []ReviewPr) {
		sort.SliceStable(list, func(i, j int) bool { return list[i].UpdatedAt > list[j].UpdatedAt })
	}
	newestFirst(answer.Ready)
	newestFirst(answer.Drafts)
	return answer
}

type reviewReportsState struct {
	key      string
	at       time.Time
	askedAt  time.Time
	running  bool
	again    bool
	reports  map[int]ReviewReport
	tickets  map[int]reviewTicket
	commits  map[int][]string
	waits    map[int][]ReviewDependency
	threads  map[int]ReviewThreads
	parts    []ReviewTicketParts
	partsOk  bool
	err      string
	usedAt   time.Time
	repoRef  string
	queryFor []ReviewPr
	// The head each PR had when its threads were read (keepThreadsOfUnchangedHeads).
	threadHeads map[int]string
}

type reviewTicket struct {
	Title string
	Url   string
}

type Reviews struct {
	lock      sync.Mutex
	collector *Collector
	run       Runner
	now       func() time.Time
	publish   func(ReviewsAnswer)
	reports   map[string]*reviewReportsState
	// The heads the rail's asks started a reports query for, by project: kept apart from reports, which evictLocked
	// empties (reviews_passive.go).
	passiveAsked map[string]map[askedHead]time.Time
	// Where the merged PRs ship, by project (#843).
	ships map[string]*reviewShipsState
	// The merged history, by project (#960).
	history map[string]*mergedHistoryState
	// The upcoming work and the agents on each branch (#712), made on the first ask.
	upcoming *Upcoming
	// notify tells a rerun's outcome (#797); rerunEvery: how often a rerun run is read (rerunFollowEvery when 0).
	notify     func(ctx context.Context, input molten.NotificationInput) error
	rerunEvery time.Duration
	// The local CI, to reread its statuses on the PRs (#1713); nil leaves them as GitHub has them.
	ci *Ci
	// The pushes being followed (#2145, reviews_heads.go), the last push each PR was followed for, and the reads still
	// going. followEvery: how often a pushed PR is read again (headFollowEvery when 0).
	follows      map[headKey]*headFollow
	followedWant map[headKey]string
	followCount  int
	followEvery  time.Duration
	// How the pull requests merge (reviews_rebase.go): the registered source when nil, and the reads of a base's settings.
	methods     *MergeMethods
	methodReads map[methodKey]*methodRead
	// The failed dependency scans (FR-REV-036, reviews_security.go): what the developer answered about a check that
	// looks like the scan (nil: nothing is kept), what each project's last assessment found, and the reader that keeps
	// what a run's report or log said.
	securityStore  *secfix.Store
	securityReader *secfix.Reader
	scans          map[string]*securityState
	// The fixes of the shared blocks (reviews_securityfix.go); nil: none is kept.
	securityFixes *secfix.FixStore
	// publishLock orders the answers that reach the views (publishCurrent); publishWaiting counts the publishers
	// queued behind it, which the tests wait for.
	publishLock    sync.Mutex
	publishWaiting atomic.Int32
}

func MakeReviews(collector *Collector, run Runner, publish func(ReviewsAnswer)) *Reviews {
	return &Reviews{collector: collector, run: run, now: time.Now, publish: publish, reports: map[string]*reviewReportsState{}, passiveAsked: map[string]map[askedHead]time.Time{}, ships: map[string]*reviewShipsState{}, history: map[string]*mergedHistoryState{},
		follows: map[headKey]*headFollow{}, followedWant: map[headKey]string{}, securityReader: secfix.MakeReader(), scans: map[string]*securityState{}}
}

func publishReviews(answer ReviewsAnswer) {
	wps.Broker.Publish(wps.WaveEvent{
		Event:  ReviewsEvent,
		Scopes: []string{answer.Dir},
		Data:   answer,
	})
}

// reviewReportPrs are the PRs one query reads: the ready ones first, then the drafts.
func reviewReportPrs(answer ReviewsAnswer) []ReviewPr {
	prs := append(append([]ReviewPr{}, answer.Ready...), answer.Drafts...)
	if len(prs) > maxReviewReportPrs {
		prs = prs[:maxReviewReportPrs]
	}
	return prs
}

// reviewReportsKey changes when a listed PR is added, removed or updated (a new comment updates it).
func reviewReportsKey(repoRef string, prs []ReviewPr) string {
	parts := make([]string, 0, len(prs)+1)
	parts = append(parts, repoRef)
	for _, pr := range prs {
		parts = append(parts, fmt.Sprintf("%d@%s#%d", pr.Number, pr.UpdatedAt, pr.Ticket))
	}
	sort.Strings(parts[1:])
	return strings.Join(parts, ",")
}

// Get answers with the review list (FR-REV-001): the collector's snapshot as it is (asking it starts a refresh within
// its limits) with the reports known so far; a reports query that is due runs in the background and its result comes
// as a ReviewsEvent. A passive ask (the rail's) reads the collector's snapshot only, but a window's passive ask starts
// the query too when a listed pull request waits on the read of its threads alone (preparePassiveReports).
func (r *Reviews) Get(req ReviewsRequest) (ReviewsAnswer, error) {
	if err := checkDir(req.Dir); err != nil {
		return ReviewsAnswer{}, err
	}
	dir := filepath.Clean(req.Dir)
	if req.Passive {
		snap, err := r.collector.WarmReviews(dir)
		if err != nil {
			return ReviewsAnswer{}, err
		}
		answer := BuildReviews(snap)
		reconcileAnswerLocalCi(r.ci, &answer, r.now())
		r.applyRebase(&answer, req.window)
		r.applyKnownReports(&answer)
		if req.window && r.preparePassiveReports(&answer) {
			goRecovered("molten:mission:reviews:passive", func() { r.readReports(dir) })
		}
		r.applySecurity(&answer)
		return answer, nil
	}
	maxAge := DefaultMaxAgeSec * time.Second
	if req.Force {
		maxAge = 0
	}
	snap, err := r.collector.Get(dir, maxAge, req.Force)
	if err != nil {
		return ReviewsAnswer{}, err
	}
	answer := BuildReviews(snap)
	reconcileAnswerLocalCi(r.ci, &answer, r.now())
	r.applyRebase(&answer, true)
	if start := r.prepareReports(&answer, req.Force); start {
		go r.readReports(dir)
	}
	in, key := r.applySecurity(&answer)
	r.startSecurity(answer, in, key, req.Force)
	if start := r.prepareShips(&answer, snap, req.Force); start {
		goRecovered("molten:mission:reviews:ships", func() { r.readShips(dir) })
	}
	return answer, nil
}

func (r *Reviews) applyKnownReports(answer *ReviewsAnswer) {
	r.lock.Lock()
	defer r.lock.Unlock()
	r.applyLocked(answer, r.reports[answer.Dir])
	r.applyShipsLocked(answer)
}

// prepareReports fills the answer with the reports known and says whether a query starts now.
func (r *Reviews) prepareReports(answer *ReviewsAnswer, force bool) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	if answer.State != GithubStateOk || answer.Repo == "" {
		r.applyLocked(answer, r.reports[answer.Dir])
		return false
	}
	state := r.reports[answer.Dir]
	if state == nil {
		if len(r.reports) >= maxProjects {
			r.evictLocked()
		}
		state = &reviewReportsState{}
		r.reports[answer.Dir] = state
	}
	now := r.now()
	state.usedAt = now
	r.applyLocked(answer, state)
	prs := reviewReportPrs(*answer)
	repoRef := ghRepoRef(answer.Repo, answer.Url)
	key := reviewReportsKey(repoRef, prs)
	if len(prs) == 0 {
		state.key, state.at, state.err = key, now, ""
		state.reports, state.tickets, state.commits, state.waits = nil, nil, nil, nil
		state.threads, state.threadHeads, state.parts, state.partsOk = nil, nil, nil, false
		return false
	}
	if state.running {
		state.again = state.again || key != state.key || force
		return false
	}
	sinceAsked := now.Sub(state.askedAt)
	due := key != state.key || now.Sub(state.at) >= reviewReportsMaxAge || force
	if !due || sinceAsked < reviewReportsMinInterval {
		return false
	}
	state.running = true
	state.askedAt = now
	state.key = key
	state.repoRef = repoRef
	state.queryFor = prs
	return true
}

func (r *Reviews) evictLocked() {
	var oldest string
	var oldestAt time.Time
	for dir, state := range r.reports {
		if state.running {
			continue
		}
		if oldest == "" || state.usedAt.Before(oldestAt) {
			oldest, oldestAt = dir, state.usedAt
		}
	}
	if oldest != "" {
		delete(r.reports, oldest)
	}
}

func (r *Reviews) applyLocked(answer *ReviewsAnswer, state *reviewReportsState) {
	if state == nil {
		return
	}
	if !state.at.IsZero() {
		answer.ReportsAt = state.at.UnixMilli()
	}
	answer.ReportsError = state.err
	answer.TicketParts = state.parts
	answer.PartsRead = state.partsOk
	fill := func(list []ReviewPr) {
		for i := range list {
			pr := &list[i]
			if report, ok := state.reports[pr.Number]; ok {
				pr.Report = report
			}
			if threads, ok := state.threads[pr.Number]; ok {
				pr.Threads = threads
			}
			if ticket, ok := state.tickets[pr.Ticket]; ok && pr.Ticket > 0 {
				pr.TicketTitle, pr.TicketUrl = ticket.Title, ticket.Url
			}
			if messages, ok := state.commits[pr.Number]; ok {
				pr.Agents = withCommitAgents(messages, pr.Agents)
			}
			pr.WaitsOn = state.waits[pr.Number]
		}
	}
	fill(answer.Ready)
	fill(answer.Drafts)
}

func (r *Reviews) takeQuery(dir string) (string, []ReviewPr) {
	r.lock.Lock()
	defer r.lock.Unlock()
	state := r.reports[dir]
	if state == nil {
		return "", nil
	}
	return state.repoRef, state.queryFor
}

func (r *Reviews) readReports(dir string) {
	var prs []ReviewPr
	defer func() {
		if rec := recover(); rec != nil {
			panichandler.PanicHandler("molten:mission:reviews", rec)
			r.keepThreadsOfUnchangedHeads(dir, prs)
			r.storeReports(dir, nil, nil, "the test reports could not be read")
		}
	}()
	var repoRef string
	repoRef, prs = r.takeQuery(dir)
	ctx, cancel := context.WithTimeout(context.Background(), reviewReportsTimeout)
	defer cancel()
	facts, err := readAllReviewFacts(ctx, r.run, dir, repoRef, prs)
	facts.reports = reportsOfTheWorkflow(dir, facts.reports)
	msg := ""
	if err != nil {
		msg = err.Error()
		log.Printf("molten: reading the review reports of %s: %v\n", dir, err)
		r.keepThreadsOfUnchangedHeads(dir, prs)
	} else {
		r.storeCommits(dir, facts.commits)
		r.storeThreadsAndParts(dir, facts.threads, facts.parts, facts.partsRead, prs)
		if facts.waitsErr != nil {
			log.Printf("molten: reading what the pull requests of %s wait on: %v\n", dir, facts.waitsErr)
		} else {
			r.storeWaits(dir, facts.waits)
		}
	}
	again := r.storeReports(dir, facts.reports, facts.tickets, msg)
	r.publishCurrent(dir)
	if again {
		r.Get(ReviewsRequest{Dir: dir})
	}
}

// reportsOfTheWorkflow: a test report is the SaaSFoundry workflow's (AI Testing), so a project without
// `.saasfoundry.json` misses none (#2701); its PRs without one read as optional, not missing.
func reportsOfTheWorkflow(dir string, reports map[int]ReviewReport) map[int]ReviewReport {
	if len(reports) == 0 || molten.UsesSaaSFoundry(dir) {
		return reports
	}
	for number, report := range reports {
		if report.State == ReviewReportMissing {
			report.State = ReviewReportOptional
			reports[number] = report
		}
	}
	return reports
}

// publishCurrent tells the views the project's list as the collector holds it when this publisher's turn comes: the
// snapshot is taken and the answer published under one lock. Publishers that took their snapshot first and published
// later (the reports, the ships, the CI) could land after the answer of a PR read on its own, and bring a merged PR
// back into the views' list until their next ask (#2343).
func (r *Reviews) publishCurrent(dir string) {
	if r == nil || r.publish == nil || r.collector == nil {
		return
	}
	r.publishWaiting.Add(1)
	r.publishLock.Lock()
	r.publishWaiting.Add(-1)
	defer r.publishLock.Unlock()
	snap, ok := r.collector.Cached(dir)
	if !ok {
		return
	}
	r.publish(r.answerOf(snap))
}

func (r *Reviews) answerOf(snap Snapshot) ReviewsAnswer {
	answer := BuildReviews(snap)
	reconcileAnswerLocalCi(r.ci, &answer, r.now())
	r.applyRebase(&answer, false)
	r.applySecurity(&answer)
	r.lock.Lock()
	defer r.lock.Unlock()
	r.applyLocked(&answer, r.reports[snap.Dir])
	r.applyShipsLocked(&answer)
	return answer
}

// storeCommits keeps the commit messages a query read, each PR's oldest first (#847).
func (r *Reviews) storeCommits(dir string, commits map[int][]string) {
	r.lock.Lock()
	defer r.lock.Unlock()
	if state := r.reports[dir]; state != nil {
		state.commits = commits
	}
}

// storeThreadsAndParts keeps each PR's review threads and the tickets that hold parts, as a query read them
// (FR-REV-037), with the head each PR had in the query's own list (asked), not the collector's now: a PR pushed while
// the query ran was read on its old head.
func (r *Reviews) storeThreadsAndParts(dir string, threads map[int]ReviewThreads, parts []ReviewTicketParts, partsRead bool, asked []ReviewPr) {
	r.lock.Lock()
	defer r.lock.Unlock()
	if state := r.reports[dir]; state != nil {
		state.threads, state.parts, state.partsOk = threads, parts, partsRead
		state.threadHeads = headsOfPrs(asked)
	}
}

func headsOfPrs(prs []ReviewPr) map[int]string {
	rtn := make(map[int]string, len(prs))
	for _, pr := range prs {
		rtn[pr.Number] = pr.HeadOid
	}
	return rtn
}

// keepThreadsOfUnchangedHeads is what a failed query leaves of the threads read before it (FR-REV-037): the threads of
// each PR whose head is the one they were read on, as the reports of the last good query are kept; a PR with a new head
// is unread, so nothing stays ready on a read that its new commits could have outdated. The tickets that hold parts are
// no PR's head: they stay. A failed read must not empty the panel (every PR "not read yet"), and the plan and the click
// read the threads again, so nothing merges on what is kept. asked: the PRs the failed query was made for, with the
// heads they had.
func (r *Reviews) keepThreadsOfUnchangedHeads(dir string, asked []ReviewPr) {
	r.lock.Lock()
	defer r.lock.Unlock()
	state := r.reports[dir]
	if state == nil {
		return
	}
	current := headsOfPrs(asked)
	kept := map[int]ReviewThreads{}
	heads := map[int]string{}
	for number, threads := range state.threads {
		if head := current[number]; head != "" && head == state.threadHeads[number] {
			kept[number], heads[number] = threads, head
		}
	}
	state.threads, state.threadHeads = kept, heads
}

// storeWaits keeps what each PR waits on, as a query read it (#1841).
func (r *Reviews) storeWaits(dir string, waits map[int][]ReviewDependency) {
	r.lock.Lock()
	defer r.lock.Unlock()
	if state := r.reports[dir]; state != nil {
		state.waits = waits
	}
}

// storeReports keeps a query's result; true when the PRs changed while it ran, so another one follows.
func (r *Reviews) storeReports(dir string, reports map[int]ReviewReport, tickets map[int]reviewTicket, errMsg string) bool {
	r.lock.Lock()
	defer r.lock.Unlock()
	state := r.reports[dir]
	if state == nil {
		return false
	}
	state.running = false
	state.at = r.now()
	state.err = errMsg
	if errMsg == "" {
		state.reports, state.tickets = reports, tickets
	}
	again := state.again
	state.again = false
	return again
}

type ghReviewComment struct {
	Body   string `json:"body"`
	Url    string `json:"url"`
	Author *struct {
		Login string `json:"login"`
	} `json:"author"`
}

type ghReviewComments struct {
	Nodes []ghReviewComment `json:"nodes"`
}

type ghReviewNode struct {
	Title    string           `json:"title"`
	Url      string           `json:"url"`
	Body     string           `json:"body"`
	Comments ghReviewComments `json:"comments"`
	// The issues GitHub says block a ticket (#1841).
	BlockedBy *struct {
		Nodes []ghWaitItem `json:"nodes"`
	} `json:"blockedBy"`
	Commits *struct {
		Nodes []struct {
			Commit struct {
				Message string `json:"message"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	// FR-REV-037: a pull request's review threads, and a ticket's state, type, sub-tickets and parent (reviews_parts.go).
	ReviewThreads *ghReviewThreads `json:"reviewThreads"`
	State         string           `json:"state"`
	IssueType     *ghTypeName      `json:"issueType"`
	SubIssues     *ghSubIssues     `json:"subIssues"`
	Parent        *ghParentIssue   `json:"parent"`
}

// IsTestReport says whether a comment is a test report: its heading names one ("## Test report (#N)", the canonical
// heading the agent docs prescribe, or a usual wording). Only the heading is read, so a plan saying "the test report
// will follow" is not one.
func IsTestReport(body string) bool {
	heading := reportHeading(body)
	return heading != "" && testReportHeadingRe.MatchString(heading) && !testReportPlanRe.MatchString(heading)
}

// reportHeading is a comment's first markdown heading, or its first line when that line opens in bold
// ("**Test report**"), as agents posting from a plain text box write it.
func reportHeading(body string) string {
	firstLine := true
	for _, line := range strings.Split(body, "\n") {
		text := strings.TrimSpace(line)
		if text == "" || strings.HasPrefix(text, "<!--") {
			continue
		}
		if strings.HasPrefix(text, "#") {
			return strings.TrimSpace(strings.TrimLeft(text, "# "))
		}
		if firstLine {
			if m := leadingBoldRe.FindStringSubmatch(text); m != nil {
				return strings.TrimSpace(m[1])
			}
		}
		firstLine = false
	}
	return ""
}

func latestTestReport(comments []ghReviewComment) (string, bool) {
	for i := len(comments) - 1; i >= 0; i-- {
		if IsTestReport(comments[i].Body) {
			return comments[i].Url, true
		}
	}
	return "", false
}

// reviewReportsQuery reads, in one GraphQL query, the last comments of each PR and of its ticket, and the ticket's
// title. With relations, also the issues GitHub says block each ticket (#1841). Numbers are integers formatted here,
// never text from GitHub.
func reviewReportsQuery(prs []ReviewPr, relations bool, parts bool) string {
	blockedBy := ""
	if relations {
		blockedBy = fmt.Sprintf(" blockedBy(first:%d){nodes{__typename number title url state}}", reviewBlockedByRead)
	}
	subTickets := ""
	if parts {
		subTickets = reviewPartsFields()
	}
	var sb strings.Builder
	sb.WriteString("query($owner:String!,$name:String!){repository(owner:$owner,name:$name){")
	seen := map[int]bool{}
	for _, pr := range prs {
		fmt.Fprintf(&sb, "p%d:pullRequest(number:%d){title url comments(last:%d){nodes{body url author{login}}} commits(last:%d){nodes{commit{message}}}%s}",
			pr.Number, pr.Number, reviewCommentsRead, reviewCommitsRead, reviewThreadsFields())
		if pr.Ticket <= 0 || pr.Ticket == pr.Number || seen[pr.Ticket] {
			continue
		}
		seen[pr.Ticket] = true
		fmt.Fprintf(&sb, "t%d:issueOrPullRequest(number:%d){...on Issue{title url body comments(last:%d){nodes{body url}}%s%s}}", pr.Ticket, pr.Ticket, reviewCommentsRead, blockedBy, subTickets)
	}
	sb.WriteString("}}")
	return sb.String()
}

func shortGhError(err error) string {
	msg := err.Error()
	if i := strings.LastIndex(msg, ": "); i >= 0 {
		msg = msg[i+2:]
	}
	return "gh api graphql: " + msg
}

// ReadReviewReports asks GitHub, through the developer's gh and for the named repository only, which PRs have a test
// report (on the PR, else on its ticket) and the tickets' titles.
func ReadReviewReports(ctx context.Context, run Runner, dir string, repoRef string, prs []ReviewPr) (map[int]ReviewReport, map[int]reviewTicket, error) {
	reports, tickets, _, err := readReviewFacts(ctx, run, dir, repoRef, prs)
	return reports, tickets, err
}

// readReviewFacts is ReadReviewReports with the messages of each PR's last commits, oldest first (#847).
func readReviewFacts(ctx context.Context, run Runner, dir string, repoRef string, prs []ReviewPr) (map[int]ReviewReport, map[int]reviewTicket, map[int][]string, error) {
	f, err := readAllReviewFacts(ctx, run, dir, repoRef, prs)
	return f.reports, f.tickets, f.commits, err
}

// reviewFacts is what one reports query reads, with what the PRs wait on (#1841), read right after it.
type reviewFacts struct {
	reports  map[int]ReviewReport
	tickets  map[int]reviewTicket
	commits  map[int][]string
	waits    map[int][]ReviewDependency
	waitsErr error
	// FR-REV-037: each PR's review threads, and the tickets that hold parts; parts stays empty when GitHub of this
	// project does not know sub-tickets.
	threads   map[int]ReviewThreads
	parts     []ReviewTicketParts
	partsRead bool
}

// ghRepoBaseArgs: the query variables naming the repository, and its host for GitHub Enterprise.
func ghRepoBaseArgs(repoRef string) ([]string, bool) {
	parts := strings.Split(repoRef, "/")
	if len(parts) < 2 {
		return nil, false
	}
	base := []string{"-f", "owner=" + parts[len(parts)-2], "-f", "name=" + parts[len(parts)-1]}
	if len(parts) == 3 {
		base = append(base, "--hostname", parts[0])
	}
	return base, true
}

// authorComments: the bodies of the comments the PR's author wrote, the account its agents post with.
func authorComments(comments []ghReviewComment, author string) []string {
	var rtn []string
	for _, c := range comments {
		if c.Author != nil && author != "" && strings.EqualFold(c.Author.Login, author) {
			rtn = append(rtn, c.Body)
		}
	}
	return rtn
}

// reviewQueryError is a reports query that failed, with what GitHub printed, which names the field it refused.
type reviewQueryError struct {
	msg  string
	text string
}

func (e *reviewQueryError) Error() string {
	return e.msg
}

func queryReviewNodes(ctx context.Context, run Runner, dir string, base []string, prs []ReviewPr, relations bool, parts bool) (map[string]*ghReviewNode, error) {
	args := append([]string{"api", "graphql", "-f", "query=" + reviewReportsQuery(prs, relations, parts)}, base...)
	out, err := run(ctx, dir, "gh", args...)
	var answer struct {
		Data struct {
			Repository map[string]*ghReviewNode `json:"repository"`
		} `json:"data"`
	}
	// gh prints the data it got along with GraphQL errors (a ticket number that is not an issue): keep what came.
	if jsonErr := json.Unmarshal(out, &answer); jsonErr != nil || answer.Data.Repository == nil {
		if err != nil {
			return nil, &reviewQueryError{msg: shortGhError(err), text: string(out) + err.Error()}
		}
		return nil, &reviewQueryError{msg: "gh api graphql: unreadable answer"}
	}
	return answer.Data.Repository, nil
}

// unknownField: GitHub answered that the field does not exist on its type, which is how a GitHub without issue
// relationships or sub-tickets (an older GitHub Enterprise) refuses a query. A rate limit, a timeout or a lost network
// names no field, so it is never taken for a refusal.
func unknownField(text string, fields ...string) bool {
	if !strings.Contains(text, "doesn't exist") && !strings.Contains(text, "undefinedField") {
		return false
	}
	for _, field := range fields {
		if strings.Contains(text, field) {
			return true
		}
	}
	return false
}

// refusedFields says which of the optional parts of the reports query the failure names as unknown to GitHub.
func refusedFields(err error) (relations bool, parts bool) {
	var failed *reviewQueryError
	if !errors.As(err, &failed) {
		return false, false
	}
	return unknownField(failed.text, "blockedBy"), unknownField(failed.text, "subIssues", "issueType", "parent")
}

func readAllReviewFacts(ctx context.Context, run Runner, dir string, repoRef string, prs []ReviewPr) (reviewFacts, error) {
	base, ok := ghRepoBaseArgs(repoRef)
	if !ok {
		return reviewFacts{}, fmt.Errorf("no repository to read the test reports from")
	}
	relations, partsRead := true, true
	nodes, err := queryReviewNodes(ctx, run, dir, base, prs, relations, partsRead)
	for err != nil {
		// A GitHub without issue relationships or sub-tickets (an older GitHub Enterprise) refuses the whole query for the
		// field it does not know: it is asked again without that field, and the panel shows the pull requests as it
		// always did. Any other failure ends the read at once: asking again would only cost more queries, and a failure
		// that passes must not drop the sub-tickets of an answer that would have come.
		noRelations, noParts := refusedFields(err)
		noRelations, noParts = noRelations && relations, noParts && partsRead
		if !noRelations && !noParts {
			return reviewFacts{}, err
		}
		relations, partsRead = relations && !noRelations, partsRead && !noParts
		nodes, err = queryReviewNodes(ctx, run, dir, base, prs, relations, partsRead)
	}
	reports := map[int]ReviewReport{}
	tickets := map[int]reviewTicket{}
	commits := map[int][]string{}
	declared := map[int][]reviewDeclared{}
	blocked := map[int][]ghWaitItem{}
	for _, pr := range prs {
		report := ReviewReport{State: ReviewReportMissing}
		waits := append([]reviewDeclared{}, pr.declared...)
		if node := nodes[fmt.Sprintf("p%d", pr.Number)]; node != nil {
			for _, body := range authorComments(node.Comments.Nodes, pr.Author) {
				waits = withDeclared(waits, pr, body, ReviewWaitFromComment)
			}
			if node.Commits != nil {
				messages := []string{}
				for _, c := range node.Commits.Nodes {
					messages = append(messages, c.Commit.Message)
				}
				commits[pr.Number] = messages
			}
			if url, ok := latestTestReport(node.Comments.Nodes); ok {
				report = ReviewReport{State: ReviewReportPresent, Url: url, Where: "pr"}
			}
			if pr.Ticket == pr.Number {
				tickets[pr.Ticket] = reviewTicket{Title: node.Title, Url: node.Url}
			}
		} else {
			report.State = ReviewReportUnknown
		}
		if pr.Ticket > 0 && pr.Ticket != pr.Number {
			if node := nodes[fmt.Sprintf("t%d", pr.Ticket)]; node != nil {
				if node.Title != "" {
					tickets[pr.Ticket] = reviewTicket{Title: node.Title, Url: node.Url}
				}
				if report.State != ReviewReportPresent {
					if url, ok := latestTestReport(node.Comments.Nodes); ok {
						report = ReviewReport{State: ReviewReportPresent, Url: url, Where: "ticket"}
					}
				}
				waits = withDeclared(waits, pr, node.Body, ReviewWaitFromTicket)
				if node.BlockedBy != nil {
					blocked[pr.Number] = node.BlockedBy.Nodes
				}
			}
		}
		reports[pr.Number] = report
		if len(waits) > 0 {
			declared[pr.Number] = waits
		}
	}
	facts := reviewFacts{reports: reports, tickets: tickets, commits: commits, threads: threadsOfPrs(nodes, prs)}
	if partsRead {
		facts.parts = ticketPartsOf(nodes, prs)
		facts.partsRead = true
	}
	facts.waits, facts.waitsErr = readReviewWaits(ctx, run, dir, base, prs, declared, blocked)
	return facts, nil
}

// withCommitAgents puts the agents the commit trailers name first, the last one leading, before those only the PR
// body's block names (#847).
func withCommitAgents(messages []string, bodyAgents []agentsign.Signature) []agentsign.Signature {
	agents, _ := agentsign.PrAgents(messages, "")
	for _, a := range bodyAgents {
		known := false
		for _, b := range agents {
			if a.SameAgent(b) {
				known = true
				break
			}
		}
		if !known {
			agents = append(agents, a)
		}
	}
	return agents
}
