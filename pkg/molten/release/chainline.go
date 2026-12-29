// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The release chain on a release line (FR-REL-007, DS-REL-008): a version that is frozen on its line (rc-X.Y.Z, cut by
// `molten release freeze`) is released from the line, never from the trunk, so that what the developer tested in the gold
// is what ships. A candidate is cut on the line itself, and the public release takes the line onto the release branch as
// it is. A project that never froze a version takes every step as it always did.
//
// Whether a version is frozen is the freeze's own record on origin (freezeRef), never the shape of a branch: the
// pull-request flow leaves an rc-X.Y.Z branch of its own on origin, at the same place a line is after a candidate, and the
// two cannot be told apart by their branch and tags. What a step knows about a line besides, it reads on origin after a
// fetch, and compares trees and ancestry: never a name, a date or a count.

// freezeRefPrefix is where `molten release freeze` records a freeze on origin: one ref per version, at the commit the
// line was cut at, pushed with the line in one atomic push and deleted with it. It is no branch and no tag: no workflow
// starts on it and no branch list shows it. A line cut by a version of MoltenTerm that did not record it is read as no
// line by the chain, and `ready` warns of it in the direct flow (warnLinePredatesRecord): its freeze is recorded in place, at the commit it
// was cut from, without touching the line.
const freezeRefPrefix = "refs/molten/freeze/"

func freezeRef(v versions.Version) string {
	return freezeRefPrefix + v.Base().String()
}

// frozenCuts reads the freezes origin records now: the public version (X.Y.Z) and the commit its line was cut at.
func (e *Env) frozenCuts(ctx context.Context, root string) (map[string]string, error) {
	out, err := e.git(ctx, root, "ls-remote", "origin", freezeRefPrefix+"*")
	if err != nil {
		return nil, fmt.Errorf("could not read the freezes of origin: %w", err)
	}
	cuts := map[string]string{}
	for _, line := range strings.Split(out, "\n") {
		sha, ref, ok := strings.Cut(strings.TrimSpace(line), "\t")
		version, isFreeze := strings.CutPrefix(ref, freezeRefPrefix)
		if !ok || !isFreeze || sha == "" {
			continue
		}
		cuts[version] = sha
	}
	return cuts, nil
}

// lineBranch reads the branch the release branch naming gives a version, as origin has it now. nil: origin has none.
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

// liveLine is the line a version is released from: the branch of a version a freeze recorded on origin (freezeRef). nil:
// the version was never frozen, whatever branch of that name origin holds (the pull-request flow's own), and the steps
// take it as they always did. A freeze whose branch is gone is an error and not a reason to make the line again from the
// trunk: unfreezing clears it.
func (e *Env) liveLine(ctx context.Context, p *Project, v versions.Version) (*ReleaseLine, error) {
	cuts, err := e.frozenCuts(ctx, p.Root)
	if err != nil {
		return nil, err
	}
	cut := cuts[v.Base().String()]
	if cut == "" {
		return nil, nil
	}
	line, err := e.lineBranch(ctx, p, v)
	if err != nil {
		return nil, err
	}
	if line == nil {
		return nil, fmt.Errorf("%s was frozen but its release line is gone from origin: molten release unfreeze %s clears the freeze, then freeze it again", v.Base(), v.Base())
	}
	line.cut = cut
	return line, nil
}

// frozenLines are the lines of the freezes origin records, whose version has no public release yet: the lines that are open
// for the chain. A line whose release is out holds nothing more, and a freeze whose branch is gone is no line.
func (e *Env) frozenLines(ctx context.Context, p *Project) ([]ReleaseLine, error) {
	cuts, err := e.frozenCuts(ctx, p.Root)
	if err != nil || len(cuts) == 0 {
		return nil, err
	}
	published := e.originReleaseTags(ctx, p)
	var lines []ReleaseLine
	for version, cut := range cuts {
		v, err := versions.ParseBase(version)
		if err != nil || slices.Contains(published, p.Rules.Tag(v)) {
			continue
		}
		line, err := e.lineBranch(ctx, p, v)
		if err != nil {
			return nil, err
		}
		if line == nil {
			continue
		}
		line.cut = cut
		lines = append(lines, *line)
	}
	slices.SortFunc(lines, func(a, b ReleaseLine) int {
		return versions.Compare(mustBase(a.Version), mustBase(b.Version))
	})
	return lines, nil
}

// openLineOtherThan is the open release line of another version than v, nil when there is none (or when the open line is
// v's own).
func (e *Env) openLineOtherThan(ctx context.Context, p *Project, v versions.Version) (*ReleaseLine, error) {
	lines, err := e.frozenLines(ctx, p)
	if err != nil {
		return nil, err
	}
	for i := range lines {
		if lines[i].Version != v.Base().String() {
			return &lines[i], nil
		}
	}
	return nil, nil
}

// originReleaseTagCommits are the release tags origin holds and the commit each one points to there (an annotated tag's
// peeled commit): a tag only this checkout has (left by an interrupted step), or one this checkout has moved, is not what
// origin has, and never decides.
func (e *Env) originReleaseTagCommits(ctx context.Context, p *Project) map[string]string {
	out, err := e.git(ctx, p.Root, "ls-remote", "--tags", "origin")
	if err != nil {
		return nil
	}
	commits := map[string]string{}
	peeled := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		sha, ref, ok := strings.Cut(strings.TrimSpace(line), "\t")
		name, isTag := strings.CutPrefix(ref, "refs/tags/")
		if !ok || !isTag || sha == "" {
			continue
		}
		isPeeled := strings.HasSuffix(name, "^{}")
		name = strings.TrimSuffix(name, "^{}")
		if _, release := p.Rules.ReleaseOf(name); !release {
			continue
		}
		if isPeeled || !peeled[name] {
			commits[name] = sha
			peeled[name] = peeled[name] || isPeeled
		}
	}
	return commits
}

// originReleaseTags are the release tags origin holds.
func (e *Env) originReleaseTags(ctx context.Context, p *Project) []string {
	return slices.Sorted(maps.Keys(e.originReleaseTagCommits(ctx, p)))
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

// lastCandidateOn is the last release candidate of the line's version that was cut from the line, "" when there is none:
// a tag on the line itself (its head or behind it), or on the commit that merged the line's pull request into the release
// branch (the pull-request flow), which holds the freeze's cut. Candidates are ordered by number, as the project's rules
// number them, and only the ones origin holds count.
func (e *Env) lastCandidateOn(ctx context.Context, p *Project, line *ReleaseLine) (string, string) {
	best, bestTag, bestCommit := versions.Version{}, "", ""
	for tag, originCommit := range e.originReleaseTagCommits(ctx, p) {
		tv, ok := p.Rules.ReleaseOf(tag)
		if !ok || !tv.IsRc() || tv.Base().String() != line.Version {
			continue
		}
		// The commit is the one origin's tag points to, as a commit this checkout has: a local tag of the same name that
		// points elsewhere (a stale one, or one moved by hand) decides nothing.
		commit := e.revParse(ctx, p.Root, originCommit)
		if commit == "" || !(e.isAncestor(ctx, p.Root, commit, line.Commit) || (line.cut != "" && e.isAncestor(ctx, p.Root, line.cut, commit))) {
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

// movedPastMessage is what a public release of a line is refused for when the line holds commits no candidate carried:
// what ships must be what a candidate was cut from and tested as, in the pull-request flow and in the direct one.
func movedPastMessage(line *ReleaseLine, tag string, after []string) string {
	return fmt.Sprintf("%s moved past its last candidate %s by %d commit(s) (%s): cut another release candidate first", line.Name, tag, len(after), listCommits(after))
}

// refuseStableAfterCandidate is nil when the line is where its last candidate left it, or has no candidate.
func (e *Env) refuseStableAfterCandidate(ctx context.Context, p *Project, line *ReleaseLine) error {
	tag, after, err := e.movedPastLastCandidate(ctx, p, line)
	if err != nil {
		return err
	}
	if len(after) > 0 {
		return errors.New(movedPastMessage(line, tag, after))
	}
	return nil
}

// warnLinePredatesRecord says that origin holds the branch of a version for which no freeze is recorded: the chain takes it
// for the pull-request flow's own branch, which is made again from the trunk, never for a release line. A line that
// `molten release freeze` cut before the record existed looks the same, so the warning says how to record its freeze in
// place: the line and its commits are not touched, and unfreezing it would refuse while it holds a fix the trunk lacks.
func (e *Env) warnLinePredatesRecord(ctx context.Context, r *readiness, p *Project, v versions.Version) {
	branch, err := e.lineBranch(ctx, p, v)
	if err != nil || branch == nil {
		return
	}
	r.warn("%s is on origin, but no freeze of %s is recorded there: it is taken for the pull-request flow's own branch, which is made again from %s, and not for a release line. If molten release freeze cut it before the freeze was recorded (the line predates the record), record the freeze in place, at the commit the line was cut from, so that %s is released from it: git push origin <the commit printed by git merge-base origin/%s origin/%s>:%s",
		branch.Name, v.Base(), p.Trunk, v.Base(), branch.Name, p.Trunk, freezeRef(v))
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

// A candidate cut on a line is cut on the commit its promote step verified (H3 of #3008): the promotion of a candidate
// answers for the line's CI, and says where it did, in a file of the release folder of the repository's git directory,
// one per tag. A cut that follows (finalize, tag --rc-branch) goes on only from that very commit: a fix merged on the line
// since has no CI behind it. A cut whose tag has no record (a pipeline with no promote step, the pull-request flow's own)
// is gated by what its pipeline holds, as it always was.
const verifiedFilePrefix = "line-ci-"

func (e *Env) verifiedPath(ctx context.Context, root string, tag string) (string, error) {
	common, err := e.commonDir(ctx, root)
	if err != nil {
		return "", err
	}
	name := strings.NewReplacer("/", "_", "\\", "_", "..", "_").Replace(tag)
	return filepath.Join(common, lockDirName, verifiedFilePrefix+name), nil
}

func (e *Env) recordLineVerified(ctx context.Context, root string, tag string, sha string) error {
	path, err := e.verifiedPath(ctx, root, tag)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(sha+"\n"), 0644)
}

// requireLineVerified is nil when the tag's promotion verified the line at base, or verified nothing.
func (e *Env) requireLineVerified(ctx context.Context, root string, tag string, line string, base string) error {
	path, err := e.verifiedPath(ctx, root, tag)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	verified := strings.TrimSpace(string(data))
	if verified == "" || verified == base {
		return nil
	}
	return fmt.Errorf("%s moved since its CI was checked for %s (green at %s, the release would be cut on %s): promote %s again (molten release promote --tag %s), then prepare it again", line, tag, shortSha(verified), shortSha(base), tag, tag)
}

// tagOnLine tells whether a tag is the line's head or behind it: a candidate that was cut on the line.
func (e *Env) tagOnLine(ctx context.Context, p *Project, tag string, line *ReleaseLine) bool {
	tagged := e.revParse(ctx, p.Root, "refs/tags/"+tag)
	return tagged != "" && e.isAncestor(ctx, p.Root, tagged, line.Commit)
}
