// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package linewatch carries the fixes of a frozen milestone while MoltenTerm runs (FR-REL-008, DS-REL-007). Each minute
// it looks, for every project the workspaces are linked to, at the open release line on origin: when a pull request was
// merged into it, the carry pull request into the trunk is opened (release.CarryPending); a carry that conflicts says so on
// the ticket and in a notification that hands it to the project's coding agent; a line that moved says its installed gold
// is out of date and offers the Project panel, where a new gold is built. Nothing is built, merged or pushed to the line
// by itself: the carries are pull requests of their own.
package linewatch

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	// Every is how often a project's line is looked at.
	Every = time.Minute
	// A pass fetches, cherry-picks and pushes: a slow network is waited for this long, no longer.
	passTimeout = 5 * time.Minute
	// A pass that failed (the network, a sign-in) is made again after this, not every minute.
	retryAfter = 5 * time.Minute

	noticePrefix = "release:line:"
	// CarryGesture hands a conflicting carry to the project's coding agent; must match
	// frontend/moltenterm-shell/reviews/carry-gesture.ts.
	CarryGesture = "release:carry"
	// ProjectViewName opens the Project panel from a notification; must match mission.ProjectView.
	ProjectViewName = "molten-project"
)

// Project is a folder the workspaces are linked to.
type Project struct {
	Dir         string
	WorkspaceId string
}

// Carrier is what a pass asks of a project's release commands.
type Carrier interface {
	LineHeads(ctx context.Context) (*release.LineHeads, error)
	CarryPending(ctx context.Context, opts release.PendingOptions) (*release.PendingRun, error)
	CommentConflict(ctx context.Context, c *release.CarryConflict) (bool, error)
}

// Env is what the watch needs from the app; tests replace every part.
type Env struct {
	Projects func(ctx context.Context) ([]Project, error)
	Carrier  func(dir string) Carrier
	Notify   func(ctx context.Context, input molten.NotificationInput) error
	// ResolveExcept resolves the open notifications of a key prefix that are not kept; Resolve, one key.
	ResolveExcept func(ctx context.Context, prefix string, keep map[string]bool) error
	Resolve       func(ctx context.Context, key string) error
	// GoldCommit is the commit the installed gold was built from, "" when none is known.
	GoldCommit func(dir string) string
	// Handed says that a coding agent works on the carry of a source (release.CarryHanded when nil): the watch leaves it to
	// the agent, neither telling its conflict again nor opening a carry pull request of its own beside the agent's.
	Handed func(dir string, key string) bool
	Now    func() time.Time
	Logf   func(format string, args ...any)
}

type projectState struct {
	line      string
	lineHead  string
	trunkHead string
	// The sources that conflicted, with the heads they conflicted at: tried again once one moves.
	conflicts map[string]string
	retryAt   time.Time
	// The last error logged, so that a pass that fails the same way each time says it once.
	lastError string
	// The error each source failed with in the last pass, so that a carry that fails the same way at each retry says it
	// once too.
	failures map[string]string
}

// Watcher looks at the release lines of the projects.
type Watcher struct {
	env    Env
	lock   sync.Mutex
	states map[string]*projectState
}

func MakeWatcher(env Env) *Watcher {
	if env.Now == nil {
		env.Now = time.Now
	}
	if env.Logf == nil {
		env.Logf = log.Printf
	}
	if env.Handed == nil {
		env.Handed = release.CarryHanded
	}
	return &Watcher{env: env, states: map[string]*projectState{}}
}

func (w *Watcher) state(dir string) *projectState {
	w.lock.Lock()
	defer w.lock.Unlock()
	st := w.states[dir]
	if st == nil {
		st = &projectState{conflicts: map[string]string{}}
		w.states[dir] = st
	}
	return st
}

func (w *Watcher) forget(dir string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	delete(w.states, dir)
	release.ForgetCarryConflicts(dir)
}

// Run looks every interval until the context ends.
func (w *Watcher) Run(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		w.Tick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Tick looks at every project once.
func (w *Watcher) Tick(ctx context.Context) {
	projects, err := w.env.Projects(ctx)
	if err != nil {
		w.env.Logf("release lines: the projects could not be listed: %v\n", err)
		return
	}
	seen := map[string]bool{}
	for _, project := range projects {
		dir := filepath.Clean(project.Dir)
		if seen[dir] {
			continue
		}
		seen[dir] = true
		project.Dir = dir
		w.safePass(ctx, project)
	}
}

func (w *Watcher) safePass(ctx context.Context, project Project) {
	defer func() {
		panichandler.PanicHandler("molten:linewatch:pass", recover())
	}()
	passCtx, cancel := context.WithTimeout(ctx, passTimeout)
	defer cancel()
	w.Pass(passCtx, project)
}

func noticeKey(dir string, what string) string {
	sum := sha256.Sum256([]byte(dir))
	return noticePrefix + hex.EncodeToString(sum[:6]) + ":" + what
}

func conflictPrefix(dir string) string {
	return noticeKey(dir, "conflict:")
}

// Pass looks at one project's line, and does what it finds.
func (w *Watcher) Pass(ctx context.Context, project Project) {
	carrier := w.env.Carrier(project.Dir)
	heads, err := carrier.LineHeads(ctx)
	st := w.state(project.Dir)
	if err != nil {
		w.said(project.Dir, st, err)
		return
	}
	if heads.Line == nil {
		if st.line != "" {
			w.resolveAll(ctx, project.Dir)
		}
		w.forget(project.Dir)
		return
	}
	line := heads.Line
	if st.line != line.Name {
		*st = projectState{line: line.Name, conflicts: map[string]string{}}
		release.ForgetCarryConflicts(project.Dir)
	}
	first := st.lineHead == ""
	moved := !first && st.lineHead != line.Commit
	retrying := !st.retryAt.IsZero() && !w.env.Now().Before(st.retryAt)
	if !first && !moved && !retrying && st.trunkHead == heads.TrunkHead {
		return
	}
	st.retryAt = time.Time{}
	st.lineHead, st.trunkHead = line.Commit, heads.TrunkHead
	asked := map[string]bool{}
	run, err := carrier.CarryPending(ctx, release.PendingOptions{Skip: func(key string, trunk string, lineHead string) bool {
		asked[key] = true
		if w.env.Handed(project.Dir, key) {
			return true
		}
		at, ok := st.conflicts[key]
		return ok && at == trunk+"/"+lineHead
	}})
	if err != nil {
		st.retryAt = w.env.Now().Add(retryAfter)
		w.said(project.Dir, st, err)
	} else {
		st.lastError = ""
		w.tellRun(ctx, project, carrier, st, line, run, asked)
	}
	w.tellMoved(ctx, project, line, moved, first)
}

func (w *Watcher) said(dir string, st *projectState, err error) {
	text := err.Error()
	if st.lastError == text {
		return
	}
	st.lastError = text
	w.env.Logf("release lines: %s: %v\n", dir, err)
}

func (w *Watcher) resolveAll(ctx context.Context, dir string) {
	if w.env.ResolveExcept == nil {
		return
	}
	if err := w.env.ResolveExcept(ctx, noticeKey(dir, ""), nil); err != nil {
		w.env.Logf("release lines: %s: the notifications could not be resolved: %v\n", dir, err)
	}
}

// tellRun says what a pass did: a conflict on its ticket and to the developer, a carry that opened quietly.
func (w *Watcher) tellRun(ctx context.Context, project Project, carrier Carrier, st *projectState, line *release.ReleaseLine, run *release.PendingRun, asked map[string]bool) {
	failed := map[string]string{}
	defer func() { st.failures = failed }()
	for _, outcome := range run.Outcomes {
		switch {
		case len(outcome.Conflict) > 0:
			st.conflicts[outcome.Key] = run.TrunkHead + "/" + line.Commit
			release.NoteCarryConflict(project.Dir, outcome.Key, conflictFactsOf(outcome))
			w.tellConflict(ctx, project, carrier, line, run, outcome)
		case outcome.Error != "":
			failed[outcome.Key] = outcome.Error
			if st.failures[outcome.Key] != outcome.Error {
				w.env.Logf("release lines: %s: carrying #%d: %s\n", project.Dir, outcome.Pr, outcome.Error)
			}
			st.retryAt = w.env.Now().Add(retryAfter)
		case outcome.CarryPr > 0 && (outcome.State == release.CarryStateOpened || outcome.State == release.CarryStateUpdated):
			delete(st.conflicts, outcome.Key)
			release.NoteCarryConflict(project.Dir, outcome.Key, nil)
			w.tellCarried(ctx, project, run, outcome)
		default:
			delete(st.conflicts, outcome.Key)
			release.NoteCarryConflict(project.Dir, outcome.Key, nil)
		}
	}
	// A source that conflicted and is no longer pending (the agent opened its carry, someone merged it) is over; one the
	// pass skipped is still a conflict.
	keep := map[string]bool{}
	for key := range st.conflicts {
		if !asked[key] {
			delete(st.conflicts, key)
			release.NoteCarryConflict(project.Dir, key, nil)
			continue
		}
		keep[noticeKey(project.Dir, "conflict:"+key)] = true
	}
	if w.env.ResolveExcept == nil {
		return
	}
	if err := w.env.ResolveExcept(ctx, conflictPrefix(project.Dir), keep); err != nil {
		w.env.Logf("release lines: %s: the notifications could not be resolved: %v\n", project.Dir, err)
	}
}

// conflictFactsOf is what the Project panel needs of a conflict to hand it to the agent as the notification does.
func conflictFactsOf(outcome release.CarryOutcome) *release.CarryConflictFacts {
	facts := &release.CarryConflictFacts{Files: outcome.Conflict, Branch: outcome.Branch}
	if c := outcome.ConflictOf; c != nil {
		facts.Commits, facts.Mainline, facts.PrTitle, facts.Source = c.Commits, c.Mainline, c.PrTitle, c.SourceLine
	}
	return facts
}

func (w *Watcher) tellConflict(ctx context.Context, project Project, carrier Carrier, line *release.ReleaseLine, run *release.PendingRun, outcome release.CarryOutcome) {
	if outcome.ConflictOf != nil {
		if _, err := carrier.CommentConflict(ctx, outcome.ConflictOf); err != nil {
			w.env.Logf("release lines: %s: #%d: the ticket could not be told: %v\n", project.Dir, outcome.Ticket, err)
		}
	}
	to := run.Trunk
	files := strings.Join(outcome.Conflict, ", ")
	pr := strconv.Itoa(outcome.Pr)
	args := map[string]any{"dir": project.Dir, "workspaceid": project.WorkspaceId, "pr": outcome.Pr, "ticket": outcome.Ticket,
		"from": line.Name, "to": to, "branch": outcome.Branch, "files": outcome.Conflict, "title": outcome.Title}
	if c := outcome.ConflictOf; c != nil {
		args["prtitle"], args["commits"], args["mainline"], args["source"] = c.PrTitle, c.Commits, c.Mainline, c.SourceLine
	}
	input := molten.NotificationInput{
		Key:         noticeKey(project.Dir, "conflict:"+outcome.Key),
		Source:      "release",
		Kind:        "warning",
		Title:       fmt.Sprintf("Carrying #%s to %s needs you", pr, to),
		TitleText:   uimsg.Make("notif.carry.conflictTitle", "pr", pr, "to", to),
		Message:     fmt.Sprintf("The fix conflicts with %s in %s. Nothing was pushed and no pull request was opened.", to, files),
		MessageText: uimsg.Make("notif.carry.conflict", "to", to, "files", files),
		WorkspaceId: project.WorkspaceId,
		Actions: []molten.NotificationAction{{Id: "agent", Label: "Hand it to the agent", Kind: "gesture", Gesture: CarryGesture,
			Lasting: true, Args: args, LabelText: uimsg.Make("notif.carry.handToAgent")}},
		KeepDismissed: true,
	}
	w.notify(ctx, project.Dir, input)
}

func (w *Watcher) tellCarried(ctx context.Context, project Project, run *release.PendingRun, outcome release.CarryOutcome) {
	pr, carry := strconv.Itoa(outcome.Pr), strconv.Itoa(outcome.CarryPr)
	to := run.Trunk
	w.notify(ctx, project.Dir, molten.NotificationInput{
		Key:         noticeKey(project.Dir, "carried:"+outcome.Key+":"+carry),
		Source:      "release",
		Kind:        "info",
		Title:       fmt.Sprintf("#%s carried to %s", pr, to),
		TitleText:   uimsg.Make("notif.carry.carriedTitle", "pr", pr, "to", to),
		Message:     fmt.Sprintf("The fix of #%s is carried by pull request #%s: merge it to keep %s in step.", pr, carry, to),
		MessageText: uimsg.Make("notif.carry.carried", "pr", pr, "carry", carry, "to", to),
		WorkspaceId: project.WorkspaceId,
		Quiet:       true,
	})
}

// tellMoved says the line moved and its installed gold is out of date, and offers the Project panel: nothing builds
// unasked. A line seen for the first time says it only when the installed gold is known to differ.
func (w *Watcher) tellMoved(ctx context.Context, project Project, line *release.ReleaseLine, moved bool, first bool) {
	gold := ""
	if w.env.GoldCommit != nil {
		gold = w.env.GoldCommit(project.Dir)
	}
	key := noticeKey(project.Dir, "moved")
	if gold == line.Commit {
		if w.env.Resolve != nil {
			if err := w.env.Resolve(ctx, key); err != nil {
				w.env.Logf("release lines: %s: the notification could not be resolved: %v\n", project.Dir, err)
			}
		}
		return
	}
	if !moved && !(first && gold != "") {
		return
	}
	sha := line.Commit[:min(7, len(line.Commit))]
	input := molten.NotificationInput{
		Key:         key,
		Source:      "release",
		Kind:        "info",
		Title:       fmt.Sprintf("%s moved: the installed gold is out of date", line.Name),
		TitleText:   uimsg.Make("notif.carry.movedTitle", "line", line.Name),
		WorkspaceId: project.WorkspaceId,
		Actions: []molten.NotificationAction{{Id: "project", Label: "Open the Project panel", Kind: "open", View: ProjectViewName,
			LabelText: uimsg.Make("notif.carry.openProject")}},
		KeepDismissed: true,
	}
	if gold != "" {
		built := gold[:min(7, len(gold))]
		input.Message = fmt.Sprintf("%s is now at %s and the installed gold was built from %s. Nothing is built unless you ask.", line.Name, sha, built)
		input.MessageText = uimsg.Make("notif.carry.moved", "line", line.Name, "sha", sha, "gold", built)
	} else {
		input.Message = fmt.Sprintf("%s is now at %s. Nothing is built unless you ask.", line.Name, sha)
		input.MessageText = uimsg.Make("notif.carry.movedNoGold", "line", line.Name, "sha", sha)
	}
	w.notify(ctx, project.Dir, input)
}

func (w *Watcher) notify(ctx context.Context, dir string, input molten.NotificationInput) {
	if w.env.Notify == nil {
		return
	}
	if err := w.env.Notify(ctx, input); err != nil {
		w.env.Logf("release lines: %s: the notification %s could not be published: %v\n", dir, input.Key, err)
	}
}

// SortedConflicts lists the sources that conflicted, for the tests and the logs.
func (w *Watcher) SortedConflicts(dir string) []string {
	st := w.state(dir)
	keys := make([]string, 0, len(st.conflicts))
	for key := range st.conflicts {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
