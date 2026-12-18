// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The release chain on a release line (FR-REL-007, DS-REL-008): a version that is frozen on its line (rc-X.Y.Z, cut by
// `molten release freeze`) is released from the line, never from the trunk, so that what the developer tested in the gold
// is what ships. A candidate is cut on the line itself, and the public release takes the line onto the release branch as
// it is. A project without a line, and a version whose branch is spent, takes every step as it always did.
//
// What a step knows about a line, it reads on origin after a fetch, and compares trees and ancestry: never a name, a
// date or a count.

// lineBranch reads the branch the release branch naming gives a version, as origin has it now. nil: origin has none. Any
// branch of that name is read, spent or not: the sync-back closes it, and a promotion refuses it.
func (e *Env) lineBranch(ctx context.Context, p *Project, v versions.Version) (*ReleaseLine, error) {
	name, err := p.RcBranch(v)
	if err != nil || name == p.Trunk || name == p.Release {
		return nil, nil
	}
	sha, err := e.remoteHead(ctx, p.Root, name)
	if err != nil {
		return nil, fmt.Errorf("could not read the branches of origin: %w", err)
	}
	if sha == "" {
		return nil, nil
	}
	if e.revParse(ctx, p.Root, sha) == "" {
		return nil, fmt.Errorf("%s moved on origin since the last fetch: run the step again", name)
	}
	return &ReleaseLine{Name: name, Version: v.Base().String(), Commit: sha}, nil
}

// liveLine is the line a version is released from: its branch on origin, unless the branch is spent. A branch of the
// pull-request flow whose release was merged into the release branch (its head is strictly behind a tag of the version)
// has given everything it had: the next candidate is made again from the trunk, as that flow always did.
func (e *Env) liveLine(ctx context.Context, p *Project, v versions.Version) (*ReleaseLine, error) {
	line, err := e.lineBranch(ctx, p, v)
	if err != nil || line == nil {
		return nil, err
	}
	if e.lineSpent(ctx, p, line) {
		return nil, nil
	}
	return line, nil
}

// lineSpent tells that the head of the line is strictly behind one of the tags of its version.
func (e *Env) lineSpent(ctx context.Context, p *Project, line *ReleaseLine) bool {
	for _, tag := range e.releaseTags(ctx, p.Root, p) {
		tv, ok := p.Rules.ReleaseOf(tag)
		if !ok || tv.Base().String() != line.Version {
			continue
		}
		tagged := e.revParse(ctx, p.Root, "refs/tags/"+tag)
		if tagged != "" && tagged != line.Commit && e.isAncestor(ctx, p.Root, line.Commit, tagged) {
			return true
		}
	}
	return false
}

// openLineOtherThan is the open release line of another version than v, nil when there is none (or when the open line is
// v's own). A line whose release is out, or whose branch is spent, is not open for this purpose: it holds nothing more.
func (e *Env) openLineOtherThan(ctx context.Context, p *Project, v versions.Version) (*ReleaseLine, error) {
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil || line == nil || line.Version == v.Base().String() {
		return nil, err
	}
	if e.lineSpent(ctx, p, line) {
		return nil, nil
	}
	if lv, err := versions.ParseBase(line.Version); err == nil {
		published := p.Rules.Tag(lv)
		for _, tag := range e.releaseTags(ctx, p.Root, p) {
			if tag == published {
				return nil, nil
			}
		}
	}
	return line, nil
}

// errOtherLine refuses a release of a version while another one is on its line.
func errOtherLine(line *ReleaseLine, tag string) error {
	return fmt.Errorf("the release line %s is open: release %s from it first, or abandon it (molten release unfreeze %s), before starting %s", line.Name, line.Version, line.Version, tag)
}

// refuseOtherLine is nil when no release line other than the tag's own is open.
func (e *Env) refuseOtherLine(ctx context.Context, p *Project, tag string, v versions.Version) error {
	line, err := e.openLineOtherThan(ctx, p, v)
	if err != nil {
		return err
	}
	if line != nil {
		return errOtherLine(line, tag)
	}
	return nil
}

// sameTree tells that two refs hold the same tree, whatever the history that led to each.
func (e *Env) sameTree(ctx context.Context, dir string, a string, b string) bool {
	_, err := e.git(ctx, dir, "diff", "--quiet", a, b)
	return err == nil
}

// requireLinePromoted refuses a public release whose release branch is not exactly the line: the version files and the
// notes are the only difference the release may make (FR-REL-007). The line moved since its promotion, or it was not
// promoted.
func (e *Env) requireLinePromoted(ctx context.Context, p *Project, line *ReleaseLine, tag string, nothing string) error {
	rel := "origin/" + p.Release
	if e.revParse(ctx, p.Root, rel) == "" {
		return p.releaseBranchMissing()
	}
	if e.sameTree(ctx, p.Root, rel, line.Commit) {
		return nil
	}
	drift, _ := e.gitLines(ctx, p.Root, "diff", "--name-only", rel, line.Commit)
	return fmt.Errorf("%s does not hold exactly %s (they differ in %s): promote the line first (molten release promote --tag %s), or it moved since it was promoted; %s", p.Release, line.Name, strings.Join(drift[:min(maxListedCommits, len(drift))], ", "), tag, nothing)
}

// lastCandidateOn is the last release candidate of the line's version that the line holds (its tag is the line's head or
// behind it), "" when it holds none. Candidates are ordered by number, as the project's rules number them.
func (e *Env) lastCandidateOn(ctx context.Context, p *Project, line *ReleaseLine) (string, string) {
	best, bestTag, bestCommit := versions.Version{}, "", ""
	for _, tag := range e.releaseTags(ctx, p.Root, p) {
		tv, ok := p.Rules.ReleaseOf(tag)
		if !ok || !tv.IsRc() || tv.Base().String() != line.Version {
			continue
		}
		commit := e.revParse(ctx, p.Root, "refs/tags/"+tag)
		if commit == "" || !e.isAncestor(ctx, p.Root, commit, line.Commit) {
			continue
		}
		if bestTag == "" || tv.Rc > best.Rc {
			best, bestTag, bestCommit = tv, tag, commit
		}
	}
	return bestTag, bestCommit
}

// movedPastLastCandidate says what the line holds beyond its last candidate: the commits listed, nil when the line is
// where the candidate left it (or has none).
func (e *Env) movedPastLastCandidate(ctx context.Context, p *Project, line *ReleaseLine) (string, []string, error) {
	tag, commit := e.lastCandidateOn(ctx, p, line)
	if tag == "" || commit == line.Commit {
		return tag, nil, nil
	}
	after, err := e.gitLines(ctx, p.Root, "log", "--format=%h %s", commit+".."+line.Commit)
	if err != nil {
		return tag, nil, err
	}
	return tag, after, nil
}

// listCommits writes commits for a message: at most maxListedCommits of them, the rest counted.
func listCommits(commits []string) string {
	listed := commits
	if len(listed) > maxListedCommits {
		listed = listed[:maxListedCommits]
	}
	text := strings.Join(listed, "; ")
	if len(commits) > len(listed) {
		text += fmt.Sprintf(" and %d more", len(commits)-len(listed))
	}
	return text
}

// tagOnLine tells whether a tag is the line's head or behind it: a candidate that was cut on the line.
func (e *Env) tagOnLine(ctx context.Context, p *Project, tag string, line *ReleaseLine) bool {
	tagged := e.revParse(ctx, p.Root, "refs/tags/"+tag)
	return tagged != "" && e.isAncestor(ctx, p.Root, tagged, line.Commit)
}
