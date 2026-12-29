// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The cut in two halves, as Notulia's release.sh --prepare / --finalize, so the public notes can be read and edited
// between them (in Mission Control, before the click that pushes the tag).

// checkNumber refuses a tag that is not the next one of its channel: a candidate number already passed or skipped, a
// public version already released or not above the last public release.
func (p *Project) checkNumber(v versions.Version, tags []string) error {
	if v.IsRc() {
		publicTag := p.Rules.Tag(v.Base())
		for _, tag := range tags {
			if tag == publicTag {
				return fmt.Errorf("%s is already released: its candidates are closed", tag)
			}
		}
		if last := p.Rules.LastPublic(tags); last != "" {
			lastVersion, _ := p.Rules.ReleaseOf(last)
			if versions.Compare(v.Base(), lastVersion) <= 0 {
				return fmt.Errorf("%s leads to %s, not above the last public release, %s", p.Rules.Tag(v), v.Base(), last)
			}
		}
		// Either form is taken (a project switching versions.rcformat), except X.Y.Z-N after an X.Y.Z-rc.N: it would sort
		// below it.
		if next := p.Rules.NextCandidate(v.Base(), tags); next.Rc != v.Rc || (next.RcLabel != "" && v.RcLabel == "") {
			return fmt.Errorf("the next release candidate of %s is %s, not %s", v.Base(), p.Rules.Tag(next), p.Rules.Tag(v))
		}
		return nil
	}
	if last := p.Rules.LastPublic(tags); last != "" {
		lastVersion, _ := p.Rules.ReleaseOf(last)
		if versions.Compare(v, lastVersion) <= 0 {
			return fmt.Errorf("%s is not above the last public release, %s", p.Rules.Tag(v), last)
		}
	}
	return nil
}

// Prepare sets up the cut of a tag in the release worktree, on the release branch as origin has it: the version
// written in every declared file (read back), the notes drafted unless the release branch already carries them. Nothing
// is committed: Finalize does it once the notes are reviewed.
func (e *Env) Prepare(ctx context.Context, tag string) error {
	return e.prepare(ctx, tag, false)
}

// PreparePr sets up the cut of a tag for a release branch that takes pull requests only (#1046): the same bump and
// notes, on the RC branch (rc-X.Y.Z) made from the trunk as origin has it, in the release worktree. OpenPr commits it
// and opens its pull request to the release branch.
func (e *Env) PreparePr(ctx context.Context, tag string) error {
	return e.prepare(ctx, tag, true)
}

func (e *Env) prepare(ctx context.Context, tag string, pr bool) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, channel, err := p.releaseOf(tag)
	if err != nil {
		return err
	}
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return err
	}
	defer unlock()
	if err := e.readyToPrepare(ctx, p, tag, v, pr); err != nil {
		return err
	}
	line, err := e.liveLine(ctx, p, v)
	if err != nil {
		return err
	}
	if line != nil && !pr && !v.IsRc() {
		if err := e.requireLinePromoted(ctx, p, line, tag, "nothing was prepared"); err != nil {
			return err
		}
	}
	// Before anything is written: a workflow that refuses leaves nothing to undo, and the step is run again as it was.
	if err := e.moveTicket(ctx, p, v.Base().String(), MomentPrepared); err != nil {
		return err
	}
	start, onBranch := "origin/"+p.Release, p.Release
	rcBranch := ""
	if pr {
		if rcBranch, err = p.RcBranch(v); err != nil {
			return err
		}
		start, onBranch = "origin/"+p.Trunk, rcBranch
		if line != nil {
			start = "origin/" + line.Name
		}
	} else if line != nil && v.IsRc() {
		start, onBranch = "origin/"+line.Name, line.Name
	}
	wt, err := e.ReleaseWorktree(ctx, p.Root)
	if err != nil {
		return err
	}
	if err := e.resetWorktree(ctx, p.Root, wt, start); err != nil {
		return err
	}
	switch {
	case pr && line != nil:
		if _, err := e.git(ctx, wt, "checkout", "--quiet", "-B", rcBranch, start); err != nil {
			return fmt.Errorf("could not continue %s from %s: %w", rcBranch, start, err)
		}
		e.printf("Preparing %s (%s) in %s, on %s, which goes on from its head on origin (%s).\n", tag, channel, wt, rcBranch, shortSha(line.Commit))
	case pr:
		if _, err := e.git(ctx, wt, "checkout", "--quiet", "-B", rcBranch, start); err != nil {
			return fmt.Errorf("could not make %s from %s: %w", rcBranch, start, err)
		}
		e.printf("Preparing %s (%s) in %s, on %s made from %s.\n", tag, channel, wt, rcBranch, start)
	case line != nil && v.IsRc():
		e.printf("Preparing %s (%s) in %s, on %s, the release line (%s): %s is not in it.\n", tag, channel, wt, start, shortSha(line.Commit), p.Trunk)
	default:
		e.printf("Preparing %s (%s) in %s, on %s.\n", tag, channel, wt, start)
	}
	if err := e.installForHooks(ctx, p, wt); err != nil {
		return err
	}
	if pr {
		e.mergeReleaseBranch(ctx, p, wt, rcBranch, tag, v)
	}
	if err := versions.WriteVersion(wt, p.Files, v.String()); err != nil {
		return fmt.Errorf("the version bump did not take: %w", err)
	}
	paths := make([]string, 0, len(p.Files))
	for _, f := range p.Files {
		paths = append(paths, f.Path)
	}
	e.printf("Version %s written in %s.\n", v, strings.Join(paths, ", "))

	notesRel := p.NotesFile(tag)
	notesPath := filepath.Join(wt, notesRel)
	if !insideDir(wt, notesPath) {
		return fmt.Errorf("versions.notes (%s) leaves the project", p.Notes)
	}
	if existing, err := os.ReadFile(notesPath); err == nil && strings.TrimSpace(string(existing)) != "" {
		e.printf("Notes kept: %s is already on %s.\n", notesRel, onBranch)
		facts, err := e.gatherNotesFacts(ctx, wt, p, tag, v)
		if err != nil {
			return err
		}
		internalPath := filepath.Join(wt, p.InternalNotesFile(tag))
		if !insideDir(wt, internalPath) {
			return fmt.Errorf("versions.notes (%s) leaves the project", p.Notes)
		}
		if err := os.WriteFile(internalPath, []byte(InternalRecord(facts)), 0644); err != nil {
			return err
		}
		e.printf("Engineering record written: %s.\n", p.InternalNotesFile(tag))
		if err := e.keepNotes(notesPath, notesRel, facts.Repo); err != nil {
			return err
		}
		if err := e.keepTranslations(ctx, wt, p, tag, facts.Repo); err != nil {
			return err
		}
	} else if _, err := e.writeNotes(ctx, wt, p, tag, v, false); err != nil {
		return err
	}
	e.formatRelease(ctx, p, wt, tag)
	if pr {
		e.printf("\n%s prepared on %s, nothing committed. Review the notes, then open the pull request (molten release open-pr %s).\n", tag, rcBranch, tag)
	} else {
		e.printf("\n%s prepared, nothing committed. Review the notes, then finalize to commit, tag and push.\n", tag)
	}
	e.printf("%s%s\n", NotesMarker, notesPath)
	return nil
}

func insideDir(dir string, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// releasesNotCarriedBack lists the release commits on the release branch whose change the trunk does not hold yet:
// cutting another release before they are carried back would make its sync-back conflict, and its notes start from a
// trunk that never saw the previous version. The commits of the release line are not pending: the promotion brought them
// onto the release branch, and the sync-back of the public release brings them to the trunk with it (FR-REL-007).
func (e *Env) releasesNotCarriedBack(ctx context.Context, p *Project, line *ReleaseLine) []string {
	trunk := "origin/" + p.Trunk
	args := []string{"log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", trunk + "..origin/" + p.Release}
	if line != nil {
		args = append(args, "^"+line.Commit)
	}
	out, err := e.git(ctx, p.Root, args...)
	if err != nil {
		return nil
	}
	var pending []string
	for _, record := range strings.Split(out, "\x1e") {
		fields := strings.SplitN(strings.TrimSpace(record), "\x1f", 3)
		if len(fields) < 3 {
			continue
		}
		sha, name := fields[0], ReleaseTagOf(fields[1], fields[2])
		if name == "" {
			continue
		}
		// Each commit on its own, as Mission Control reads a release back on the trunk: once a promotion merged the
		// trunk, its cherry-pick is reachable from both branches and a branch-wide comparison no longer sees it.
		if missing, err := e.lacksEquivalent(ctx, p.Root, trunk, sha); err == nil && missing {
			pending = append(pending, name)
		}
	}
	return pending
}

// releaseFiles are the paths a prepared tree may change: the version files and the tag's notes.
func (p *Project) releaseFiles(tag string) map[string]bool {
	allowed := map[string]bool{filepath.ToSlash(p.NotesFile(tag)): true, filepath.ToSlash(p.InternalNotesFile(tag)): true}
	for _, language := range p.NoteLanguages {
		allowed[filepath.ToSlash(p.NotesFileIn(tag, language))] = true
	}
	for _, f := range p.Files {
		allowed[filepath.ToSlash(filepath.Clean(f.Path))] = true
	}
	for _, path := range p.Changelogs {
		allowed[filepath.ToSlash(filepath.Clean(path))] = true
	}
	return allowed
}

// changedPaths lists the paths git status reports, untracked files included, as git writes them (slash-separated).
func (e *Env) changedPaths(ctx context.Context, wt string) ([]string, error) {
	out, err := e.run(ctx, wt, "git", "status", "--porcelain", "-z", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	var paths []string
	entries := strings.Split(string(out), "\x00")
	for i := 0; i < len(entries); i++ {
		entry := entries[i]
		if len(entry) < 4 {
			continue
		}
		paths = append(paths, entry[3:])
		// A rename or copy is followed by its source.
		if entry[0] == 'R' || entry[0] == 'C' {
			i++
		}
	}
	return paths, nil
}

// Finalize commits what Prepare left, tags it and pushes the release branch and the tag atomically, after checking
// the prepared tree again: the notes may have been edited, and the release branch may have moved meanwhile. The
// version is read back from the files, never recomputed: a tag cut meanwhile must not renumber what the notes were
// written for. The project's preflight checks (release.preflight) are part of that check: a release a later workflow
// would refuse is not tagged.
func (e *Env) Finalize(ctx context.Context, tag string) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, channel, err := p.releaseOf(tag)
	if err != nil {
		return err
	}
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return err
	}
	defer unlock()
	wt, err := e.ReleaseWorktree(ctx, p.Root)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(wt, ".git")); err != nil {
		return fmt.Errorf("nothing is prepared: %s does not exist, prepare %s first", wt, tag)
	}
	if err := e.fetch(ctx, p.Root); err != nil {
		return err
	}
	ready := e.beginReadiness(tag, "be committed")
	if where := e.tagTaken(ctx, p.Root, tag); where != "" {
		ready.problem("%s already exists %s: nothing was committed", tag, where)
	} else {
		ready.ok("%s is not taken", tag)
	}
	line, err := e.liveLine(ctx, p, v)
	if err != nil {
		return err
	}
	// A candidate of a release line is cut on the line, and only on it: the release branch and the trunk are not touched.
	target, onLine := p.Release, line != nil && v.IsRc()
	if onLine {
		target = line.Name
	}
	head := e.revParse(ctx, wt, "HEAD")
	prepared := head != "" && head == e.revParse(ctx, p.Root, "origin/"+target)
	if !prepared {
		ready.problem("%s moved since the preparation (or nothing is prepared): prepare %s again", target, tag)
	} else {
		ready.ok("%s is where the preparation left it", target)
	}
	if prepared && onLine {
		if err := e.requireLineVerified(ctx, p.Root, tag, line.Name, head); err != nil {
			ready.problem("%v", err)
		}
	}
	if prepared && line != nil && !onLine {
		if err := e.requireLinePromoted(ctx, p, line, tag, "nothing was committed"); err != nil {
			ready.problem("%v", err)
		} else {
			ready.ok("%s holds exactly %s", p.Release, line.Name)
		}
	}
	e.formatRelease(ctx, p, wt, tag)
	allowed, ticket := e.readyToCommit(ctx, ready, p, wt, tag, v)
	// Last, because a check can take minutes (a dependency scan), and not on a tree that is not the release's: it is
	// prepared again before anything is tagged.
	if prepared {
		e.checkPreflight(ctx, ready, p, wt, tag, v)
	}
	if err := ready.finish(tag, "nothing was committed"); err != nil {
		return err
	}
	if err := e.commitRelease(ctx, p, wt, allowed, tag, channel, ticket); err != nil {
		return err
	}
	if _, err := e.git(ctx, wt, "tag", tag); err != nil {
		e.git(ctx, wt, "reset", "--quiet", "--soft", "HEAD~1")
		return fmt.Errorf("could not tag the release: %w", err)
	}
	// --atomic: without it the two refs go independently, and a refused tag would leave the release branch carrying a
	// release commit with no tag and no build.
	push := []string{"push", "--quiet", "--atomic"}
	if onLine {
		// The line is only ever moved from the commit that was read: a fix merged on it meanwhile refuses this push.
		push = append(push, "--force-with-lease=refs/heads/"+target+":"+head)
	}
	push = append(push, "origin", "HEAD:refs/heads/"+target, "refs/tags/"+tag)
	if _, err := e.git(ctx, wt, push...); err != nil {
		e.git(ctx, wt, "tag", "-d", tag)
		e.git(ctx, wt, "reset", "--quiet", "--soft", "HEAD~1")
		return fmt.Errorf("the push was refused, nothing reached origin and the prepared tree is back as it was (finalize again, or prepare again if %s moved): %w", target, err)
	}
	commit := e.revParse(ctx, wt, "HEAD")
	e.printf("%s committed (%s), tagged and pushed with %s.\n", tag, commit[:min(7, len(commit))], target)
	if onLine {
		e.printf("A release candidate cut on %s: the release workflow builds it as a prerelease. %s and %s are untouched, and there is nothing to carry back.\n", target, p.Release, p.Trunk)
		return e.moveTicket(ctx, p, v.Base().String(), MomentPushed)
	}
	e.printTagged(p, tag, channel)
	return nil
}

func (e *Env) printTagged(p *Project, tag string, channel string) {
	if channel == versions.ChannelRc {
		e.printf("A release candidate: the release workflow builds it and publishes it as a prerelease, offered to users who opted in to release candidates.\n")
	} else {
		e.printf("A public release: the release workflow builds it and leaves a draft; publishing it makes it the latest release.\n")
	}
	e.printf("Carry the release commit back to %s next (molten release sync-back %s).\n", p.Trunk, tag)
}

// commitRelease commits the prepared release files as the release commit.
func (e *Env) commitRelease(ctx context.Context, p *Project, wt string, allowed map[string]bool, tag string, channel string, ticket int) error {
	addArgs := []string{"add", "--"}
	for path := range allowed {
		if _, err := os.Stat(filepath.Join(wt, path)); err == nil {
			addArgs = append(addArgs, path)
		}
	}
	if _, err := e.git(ctx, wt, addArgs...); err != nil {
		return err
	}
	if _, err := e.git(ctx, wt, "commit", "--quiet", "-m", p.Convention.ReleaseMessage(ticket, tag, channel)); err != nil {
		return fmt.Errorf("could not commit the release: %w", err)
	}
	return nil
}

// ReleaseCommitSubject is the subject of a release's commit, which sync-back and the release facts look for.
func ReleaseCommitSubject(tag string, channel string) string {
	return fmt.Sprintf("chore(release): %s (%s)", tag, channel)
}

// checkPrepared checks the prepared tree again before it is committed: the version in every file, nothing but the
// release's files changed, the public notes there and fit to publish. It returns the paths the release may commit.
func (e *Env) checkPrepared(ctx context.Context, p *Project, wt string, tag string, v versions.Version) (map[string]bool, error) {
	for _, f := range p.Files {
		found, err := versions.ReadFileVersions(wt, f)
		if err != nil {
			return nil, fmt.Errorf("%s: %w; prepare %s again", f.Path, err, tag)
		}
		for _, got := range found {
			if got != v.String() {
				return nil, fmt.Errorf("the prepared tree reads %s in %s, not %s: prepare %s again", got, f.Path, v, tag)
			}
		}
	}
	allowed := p.releaseFiles(tag)
	changed, err := e.changedPaths(ctx, wt)
	if err != nil {
		return nil, err
	}
	unexpected := []string{}
	for _, path := range changed {
		if !allowed[path] {
			unexpected = append(unexpected, path)
		}
	}
	if len(unexpected) > 0 {
		return nil, fmt.Errorf("the prepared tree holds more than the release (%s): prepare %s again", strings.Join(unexpected, ", "), tag)
	}
	if _, err := e.checkNotesFiles(ctx, p, wt, tag); err != nil {
		return nil, err
	}
	return allowed, nil
}
