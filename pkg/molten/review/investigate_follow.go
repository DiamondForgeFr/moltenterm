// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Investigate and fix (#896): green means solved. The agent's hooks say when its turn ends, not when the PR's CI
// passes, so MoltenTerm owns the agent's state for the run (attention's holds): fixing while the agent works; once it
// stops, waiting for the CI while the PR's required checks run on the pushed head; green only when they all pass there;
// needs you, with the reason and a notification, when they fail again, when the agent left work unpushed, or when it
// stopped on a question (its outcome line starts with "needs you:"). Its own question (a permission, a waiting hook)
// shows through. The PR's checks are read only once the agent stopped, at most every followRecheck.

const (
	// ciWatchMax: a CI still running this long after the agent stopped is handed to the developer.
	ciWatchMax = 2 * time.Hour
	// localCiWait: how long the head a stopped agent pushed may wait for its local CI statuses (posted in the
	// background) before the developer is told the local CI did not run there (#1020).
	localCiWait = 10 * time.Minute
	// outcomeMaxLength: the outcome line a notification quotes.
	outcomeMaxLength = 200
	needsYouPrefix   = "needs you:"
	outcomeExt       = ".outcome"

	ciPending = "pending"
	ciFailed  = "failed"
	ciPassed  = "passed"
	ciGone    = "gone"
)

type ghCheckBucket struct {
	Name   string `json:"name"`
	Bucket string `json:"bucket"`
}

type prCiVerdict struct {
	state string
	// failed: the names of the required checks that failed.
	failed []string
	// localWait: the head has no local CI status yet (#1020).
	localWait bool
}

func investigateOutcomePath(briefPath string) string {
	if briefPath == "" {
		return ""
	}
	return strings.TrimSuffix(briefPath, ".md") + outcomeExt
}

// readOutcome is the agent's outcome line (the brief's last step), its first line, cleaned; "" without one.
func readOutcome(path string) string {
	if path == "" {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			text := molten.CleanAgentMessage(line)
			if runes := []rune(text); len(runes) > outcomeMaxLength {
				text = string(runes[:outcomeMaxLength-1]) + "…"
			}
			return text
		}
	}
	return ""
}

// outcomeNeedsYou: the agent stopped for a decision; the rest of the line says why.
func outcomeNeedsYou(outcome string) (string, bool) {
	if len(outcome) < len(needsYouPrefix) || !strings.EqualFold(outcome[:len(needsYouPrefix)], needsYouPrefix) {
		return "", false
	}
	return strings.TrimSpace(outcome[len(needsYouPrefix):]), true
}

// The kinds of a broken local CI an agent stops on (#1020), as the brief tells it to start its outcome line after
// "needs you:".
const (
	needsDeclaration = "local CI declaration:"
	needsEnvironment = "environment:"
	needsMoltenBug   = "MoltenTerm bug:"
)

// cutPrefixFold: text after prefix, matched without case.
func cutPrefixFold(text string, prefix string) (string, bool) {
	if len(text) < len(prefix) || !strings.EqualFold(text[:len(prefix)], prefix) {
		return "", false
	}
	return strings.TrimSpace(text[len(prefix):]), true
}

// needsYouReason: the notification for the agent's "needs you:" line; a broken local CI is named as such.
func needsYouReason(reason string) (string, *uimsg.Text) {
	if rest, ok := cutPrefixFold(reason, needsDeclaration); ok {
		return "The project's local CI declaration is wrong: " + rest, uimsg.Make("notif.review.ciDeclaration", "reason", rest)
	}
	if rest, ok := cutPrefixFold(reason, needsEnvironment); ok {
		return "The local CI's environment misses something: " + rest, uimsg.Make("notif.review.ciEnvironment", "reason", rest)
	}
	if rest, ok := cutPrefixFold(reason, needsMoltenBug); ok {
		return "MoltenTerm misbehaved while running the local CI: " + rest, uimsg.Make("notif.review.moltenBug", "reason", rest)
	}
	return reason, uimsg.Make("notif.review.asks", "reason", reason)
}

// stillFailing: the checks that still fail on the pushed head; when they are all the local CI's, the developer is told
// how to see why rather than only "still red".
func stillFailing(number string, branch string, failed []string) (string, *uimsg.Text) {
	names := strings.Join(failed, ", ")
	for _, name := range failed {
		if !IsLocalCiCheck(name) {
			return "Still failing on #" + number + ": " + names, uimsg.Make("notif.review.stillFailing", "number", number, "names", names)
		}
	}
	return "The local CI still fails on the pushed head of #" + number + ": " + names + ". Run molten ci run " + branch + " in the agent's copy to see why.",
		uimsg.Make("notif.review.localStillFailing", "number", number, "names", names, "branch", branch)
}

// foldChecks reads gh pr checks' buckets: failed when one failed or was cancelled, pending while one runs or none
// is reported yet (a push GitHub has not picked up), passed when every one passed or was skipped.
func foldChecks(checks []ghCheckBucket) prCiVerdict {
	var failed []string
	pending := len(checks) == 0
	for _, c := range checks {
		switch c.Bucket {
		case "fail", "cancel":
			failed = append(failed, c.Name)
		case "pending":
			pending = true
		}
	}
	if len(failed) > 0 {
		sort.Strings(failed)
		return prCiVerdict{state: ciFailed, failed: failed}
	}
	if pending {
		return prCiVerdict{state: ciPending}
	}
	return prCiVerdict{state: ciPassed}
}

// readChecks: the PR's required checks, all its checks when the repository requires none. gh exits 8 while checks
// are pending and 1 when none is reported; its JSON still comes on stdout.
func (r *Restarter) readChecks(ctx context.Context, f agentFollow) ([]ghCheckBucket, error) {
	number := strconv.Itoa(f.req.Number)
	var lastErr error
	for _, args := range [][]string{
		{"pr", "checks", number, "--required", "--json", "name,bucket", "--repo", f.req.Repo},
		{"pr", "checks", number, "--json", "name,bucket", "--repo", f.req.Repo},
	} {
		out, err := r.env.Gh(ctx, f.req.Dir, args...)
		var checks []ghCheckBucket
		if jerr := json.Unmarshal(out, &checks); jerr == nil && len(checks) > 0 {
			return checks, nil
		}
		lastErr = err
	}
	if lastErr != nil && !strings.Contains(lastErr.Error(), "no checks reported") && !strings.Contains(lastErr.Error(), "no required checks") {
		return nil, lastErr
	}
	return nil, nil
}

// readCi: the PR's checks on its current head, which must be the head the agent pushed (localHead).
func (r *Restarter) readCi(ctx context.Context, f agentFollow, localHead string) (prCiVerdict, error) {
	if r.env.Gh == nil {
		return prCiVerdict{state: ciPending}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, ghCallTimeout)
	defer cancel()
	out, err := r.env.Gh(ctx, f.req.Dir, "pr", "view", strconv.Itoa(f.req.Number), "--json", "state,headRefOid", "--repo", f.req.Repo)
	if err != nil {
		return prCiVerdict{}, err
	}
	var pr struct {
		State      string `json:"state"`
		HeadRefOid string `json:"headRefOid"`
	}
	if err := json.Unmarshal(out, &pr); err != nil {
		return prCiVerdict{}, err
	}
	if !strings.EqualFold(pr.State, "OPEN") {
		return prCiVerdict{state: ciGone}, nil
	}
	if localHead != "" && pr.HeadRefOid != localHead {
		return prCiVerdict{state: ciPending}, nil
	}
	checks, err := r.readChecks(ctx, f)
	if err != nil {
		return prCiVerdict{}, err
	}
	out, _ = r.env.Gh(ctx, f.req.Dir, "pr", "checks", strconv.Itoa(f.req.Number), "--json", "name,bucket", "--repo", f.req.Repo)
	var all []ghCheckBucket
	if json.Unmarshal(out, &all) != nil {
		all = checks
	}
	return judgeChecks(checks, all, publishesLocalStatuses(f.req.Dir)), nil
}

// judgeChecks: the verdict on the pushed head (#1020). The required checks first; once they pass, a red check GitHub
// does not require (a local CI status) still keeps the run from green: the Reviews row shows it. The local CI posts
// its statuses on a head only once it ran there, so a head without any local-* status is waiting for it, not red: its
// failed checks named after the local CI (a gate job reading those statuses) are not judged yet.
func judgeChecks(required []ghCheckBucket, all []ghCheckBucket, localExpected bool) prCiVerdict {
	verdict := foldChecks(required)
	if verdict.state == ciPassed {
		var failed []ghCheckBucket
		for _, c := range all {
			if c.Bucket == "fail" || c.Bucket == "cancel" {
				failed = append(failed, c)
			}
		}
		if len(failed) > 0 {
			verdict = foldChecks(failed)
		}
	}
	localStatus, localNamed := false, false
	for _, c := range append(append([]ghCheckBucket{}, required...), all...) {
		lower := strings.ToLower(c.Name)
		localStatus = localStatus || strings.HasPrefix(lower, "local-")
		localNamed = localNamed || IsLocalCiCheck(c.Name)
	}
	if localStatus || (!localExpected && !localNamed) {
		return verdict
	}
	switch verdict.state {
	case ciPassed:
		if !localExpected {
			return verdict
		}
		return prCiVerdict{state: ciPending, localWait: true}
	case ciFailed:
		for _, name := range verdict.failed {
			if !IsLocalCiCheck(name) {
				return verdict
			}
		}
		return prCiVerdict{state: ciPending, localWait: true}
	}
	verdict.localWait = true
	return verdict
}

func (r *Restarter) holdState(f agentFollow, st *followState, state string, message string, text *uimsg.Text) {
	if r.env.HoldState == nil || st.hold == state+"/"+message {
		return
	}
	st.hold = state + "/" + message
	r.env.HoldState(f.blockId, state, message, text)
}

func (r *Restarter) releaseState(f agentFollow, state string, message string, text *uimsg.Text) {
	if r.env.ReleaseState == nil {
		return
	}
	r.env.ReleaseState(f.blockId, state, message, text)
}

// holdNumber: the number the agent's line names, the one its Reviews card shows (#1108): the ticket,
// else the PR number.
func holdNumber(req RestartRequest) string {
	return mission.MakePrCard(req.Number, restartTicket(req)).Number()
}

// holdFixing: the agent works on the CI (from its start, and whenever it works again).
func (r *Restarter) holdFixing(f agentFollow, st *followState) {
	number := holdNumber(f.req)
	st.stoppedAt, st.failSeen = time.Time{}, ""
	r.holdState(f, st, molten.AgentStateWorking, "Resolving what blocks #"+number, uimsg.Make("agentHold.fixing", "number", number))
}

func (r *Restarter) holdCi(f agentFollow, st *followState) {
	number := holdNumber(f.req)
	r.holdState(f, st, molten.AgentStateWorking, "Waiting for the CI of #"+number, uimsg.Make("agentHold.ci", "number", number))
}

// followInvestigation judges a stopped investigation; false when the follow ends (the PR is green, merged or closed).
func (r *Restarter) followInvestigation(ctx context.Context, f agentFollow, st *followState, run molten.AgentRunInfo, running bool) bool {
	waiting := running && (run.State == molten.AgentStateWaiting || run.State == molten.AgentStateError)
	if waiting {
		// The agent's question shows through the hold, with its own notification.
		return true
	}
	stopped := (st.sawRun && !running) || st.sawWorking || run.State == molten.AgentStateDone
	if !stopped {
		r.holdFixing(f, st)
		return true
	}
	if st.stoppedAt.IsZero() {
		st.stoppedAt = r.env.Now()
	}
	name := agentName(run, f.agent)
	number := holdNumber(f.req)
	outcome := readOutcome(f.outcomePath)
	if reason, ok := outcomeNeedsYou(outcome); ok {
		message, text := needsYouReason(reason)
		r.needsYou(ctx, f, st, name, message, text)
		return true
	}
	facts, err := r.readTree(ctx, f)
	if err != nil {
		log.Printf("%s %s#%d: the agent's worktree could not be read: %v\n", logPrefix, f.req.Repo, f.req.Number, err)
		r.holdCi(f, st)
		return true
	}
	r.notePush(f, st, facts)
	if message, text, ok := treeNeeds(name, f.req.HeadRef, facts); ok {
		r.needsYou(ctx, f, st, name, message, text)
		return true
	}
	verdict, err := r.readCi(ctx, f, facts.head)
	if err != nil {
		log.Printf("%s %s#%d: the PR's checks could not be read: %v\n", logPrefix, f.req.Repo, f.req.Number, err)
		r.holdCi(f, st)
		return true
	}
	switch verdict.state {
	case ciGone:
		r.releaseState(f, "", "", nil)
		r.resolveNotice(ctx, f)
		return false
	case ciPassed:
		r.ciGreen(ctx, f, name, outcome)
		return false
	case ciFailed:
		// A failure is told once seen twice: right after a rerun or a push GitHub may still show the last one.
		names := strings.Join(verdict.failed, ", ")
		if st.failSeen != facts.head+"/"+names {
			st.failSeen = facts.head + "/" + names
			r.holdCi(f, st)
			return true
		}
		message, text := stillFailing(number, f.req.HeadRef, verdict.failed)
		r.needsYou(ctx, f, st, name, message, text)
		return true
	}
	st.failSeen = ""
	if verdict.localWait {
		// The agent stopped and the pushed head still has no local CI status: it did not run the local CI there.
		if r.env.Now().Sub(st.stoppedAt) > localCiWait {
			message := "The local CI has not run on the pushed head of #" + number + ": run molten ci run " + f.req.HeadRef + "."
			r.needsYou(ctx, f, st, name, message, uimsg.Make("notif.review.localCiMissing", "number", number, "branch", f.req.HeadRef))
			return true
		}
		held := holdNumber(f.req)
		r.holdState(f, st, molten.AgentStateWorking, "Waiting for the local CI of #"+held, uimsg.Make("agentHold.localCi", "number", held))
		return true
	}
	if r.env.Now().Sub(st.stoppedAt) > ciWatchMax {
		r.needsYou(ctx, f, st, name, "The CI of #"+number+" is still running after 2 hours.", uimsg.Make("notif.review.ciSlow", "number", number))
		return true
	}
	r.holdCi(f, st)
	return true
}

// treeNeeds: work the agent left in its copy of the branch.
func treeNeeds(name string, branch string, facts treeFacts) (string, *uimsg.Text, bool) {
	switch {
	case facts.rebasing:
		return name + " stopped in the middle of the rebase of " + branch + ": its terminal says what it needs.",
			uimsg.Make("notif.review.midRebase", "name", name, "branch", branch), true
	case facts.unpushed > 0:
		count := strconv.Itoa(facts.unpushed)
		return "Commits not pushed on " + branch + ": " + count + ".", uimsg.Make("notif.review.commits", "branch", branch, "count", count), true
	case len(facts.changes) > 0:
		count, names := strconv.Itoa(len(facts.changes)), namesOf(facts.changes)
		return name + " left uncommitted files in its copy of " + branch + " (" + count + "): " + names,
			uimsg.Make("notif.review.uncommitted", "name", name, "branch", branch, "count", count, "names", names), true
	}
	return "", nil, false
}

// needsYou: the run waits for the developer, with the reason in its state and, once per reason, a notification.
func (r *Restarter) needsYou(ctx context.Context, f agentFollow, st *followState, name string, message string, text *uimsg.Text) {
	r.holdState(f, st, molten.AgentStateWaiting, message, text)
	if r.env.StopSettled != nil && r.env.StopSettled(f.blockId) {
		// Settled by the lead or the developer (#1876): the question no longer needs anyone, and its notification goes.
		if st.notice == message {
			st.notice = ""
			r.resolveNotice(ctx, f)
		}
		return
	}
	if st.notice == message {
		return
	}
	st.notice = message
	card := f.card()
	r.notify(ctx, molten.NotificationInput{
		Key:         agentNoticeKey(f.req.PrKey),
		Source:      "agent",
		Kind:        "warning",
		Boss:        true,
		Title:       name + " needs you on " + card.English(),
		TitleText:   card.Aside(uimsg.Make("notif.review.needsTitle", "name", name, "number", card.Number())),
		Message:     message,
		MessageText: text,
		WorkspaceId: f.req.WorkspaceId,
		TabId:       f.tabId,
		BlockId:     f.blockId,
		Actions:     []molten.NotificationAction{card.Action(f.req.Dir)},
	})
}

// terminalAction: the agent's account is in its terminal; a warning gets the way there from the windows already.
func (f agentFollow) terminalAction() molten.NotificationAction {
	return molten.NotificationAction{Id: "terminal", Label: "Go to the terminal", LabelText: uimsg.Make("notif.review.batch.goTo"),
		Kind: "open", WorkspaceId: f.req.WorkspaceId, TabId: f.tabId, BlockId: f.blockId}
}

// ciGreen: the PR's required checks pass on the pushed head; the run turns green and says what the agent did.
func (r *Restarter) ciGreen(ctx context.Context, f agentFollow, name string, outcome string) {
	card := f.card()
	held := card.Number()
	r.releaseState(f, molten.AgentStateDone, "The CI of #"+held+" passes", uimsg.Make("agentHold.green", "number", held))
	r.resolveNotice(ctx, f)
	input := molten.NotificationInput{
		Key:         agentDoneKey(f.req.PrKey),
		Source:      "agent",
		Kind:        "success",
		Boss:        true,
		Title:       card.English() + ": CI green again",
		TitleText:   card.Aside(uimsg.Make("notif.review.ciGreenTitle", "number", held)),
		Message:     name + " stopped and the required checks of #" + held + " pass.",
		MessageText: uimsg.Make("notif.review.ciGreenPlain", "name", name, "number", held),
		WorkspaceId: f.req.WorkspaceId,
		TabId:       f.tabId,
		BlockId:     f.blockId,
		Actions: []molten.NotificationAction{f.terminalAction(), {Id: "review", Label: "Open the review", LabelText: uimsg.Make("notif.review.openReview"),
			Kind: "gesture", Gesture: ReviewOpenGesture, Args: map[string]any{"pr": f.prInfo()}}, card.Action(f.req.Dir)},
	}
	if outcome != "" {
		input.Message = name + ": " + outcome
		input.MessageText = uimsg.Make("notif.review.ciGreen", "name", name, "outcome", outcome)
	}
	r.notify(ctx, input)
}
