// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The release line (FR-REL-006, DS-REL-006): the branch that sets a milestone aside for testing and for its release,
// named by the project's release branch naming (rc-X.Y.Z by default). `molten release freeze` cuts it, `unfreeze`
// abandons it, and the stories that follow (the chain taking the line as its source, the fixes carried both ways, the
// gold built from it) find it with OpenReleaseLine.

// ReleaseLine is a release line on origin.
type ReleaseLine struct {
	Name string `json:"name"`
	// The public version it carries, X.Y.Z.
	Version string `json:"version"`
	// Where it points on origin.
	Commit string `json:"commit"`
	// The commit of the trunk the freeze cut it at, read from the freeze's record on origin; only a line the chain reads
	// as frozen (frozenLine) has it.
	cut string
}

type remoteHead struct {
	Name string
	Sha  string
}

// lineOf reads the version a freeze or an unfreeze is asked for and names its line, checked as a branch name before any
// git command (RcBranch). The line is never the trunk or the release branch: what the freeze creates, and the unfreeze
// deletes, must never be one of them.
func (p *Project) lineOf(version string) (versions.Version, string, error) {
	v, err := versions.ParseBase(version)
	if err != nil {
		return versions.Version{}, "", fmt.Errorf("%q is not a public version (X.Y.Z)", version)
	}
	line, err := p.RcBranch(v)
	if err != nil {
		return versions.Version{}, "", err
	}
	if line == p.Trunk || line == p.Release {
		return versions.Version{}, "", fmt.Errorf("the release branch naming gives %q for %s, which is the project's own %s branch", line, v, line)
	}
	return v, line, nil
}

// lineVersionOf reads the public version a branch name carries under the release branch naming ("rc-1.2.0" is 1.2.0 under
// rc-{version}); false for any other branch.
func (p *Project) lineVersionOf(name string) (versions.Version, bool) {
	pattern := p.RcPattern
	if !strings.Contains(pattern, "{version}") {
		pattern = DefaultRcBranchPattern
	}
	before, after, _ := strings.Cut(pattern, "{version}")
	rest, ok := strings.CutPrefix(name, before)
	if !ok {
		return versions.Version{}, false
	}
	rest, ok = strings.CutSuffix(rest, after)
	if !ok {
		return versions.Version{}, false
	}
	v, err := versions.ParseBase(rest)
	if err != nil {
		return versions.Version{}, false
	}
	return v, true
}

// remoteHeads lists origin's branches as origin has them now, not as the last fetch left them.
func (e *Env) remoteHeads(ctx context.Context, root string) ([]remoteHead, error) {
	out, err := e.git(ctx, root, "ls-remote", "--heads", "origin")
	if err != nil {
		return nil, err
	}
	var heads []remoteHead
	for _, line := range strings.Split(out, "\n") {
		sha, ref, ok := strings.Cut(strings.TrimSpace(line), "\t")
		name, isHead := strings.CutPrefix(ref, "refs/heads/")
		if !ok || !isHead || sha == "" {
			continue
		}
		heads = append(heads, remoteHead{Name: name, Sha: sha})
	}
	return heads, nil
}

// remoteHead is where a branch points on origin now, "" when origin has none.
func (e *Env) remoteHead(ctx context.Context, root string, name string) (string, error) {
	heads, err := e.remoteHeads(ctx, root)
	if err != nil {
		return "", err
	}
	for _, h := range heads {
		if h.Name == name {
			return h.Sha, nil
		}
	}
	return "", nil
}

// OpenReleaseLine finds the project's open release line on origin: a branch that matches the release branch naming and
// whose version is the title of an open milestone, so that a branch left by a release long shipped is not one. Off
// GitHub, where there are no milestones, it is a branch whose version is above the last public release (the tags as
// the last fetch left them). nil, nil: there is none. Two at once are an error: this version of the release lines
// allows one.
func (e *Env) OpenReleaseLine(ctx context.Context, p *Project) (*ReleaseLine, error) {
	lines, err := e.openReleaseLines(ctx, p)
	if err != nil {
		return nil, err
	}
	return onlyLine(lines)
}

func onlyLine(lines []ReleaseLine) (*ReleaseLine, error) {
	switch len(lines) {
	case 0:
		return nil, nil
	case 1:
		return &lines[0], nil
	}
	names := make([]string, 0, len(lines))
	for _, line := range lines {
		names = append(names, line.Name)
	}
	return nil, fmt.Errorf("%d release lines are open at once (%s): a project has one open release line, release or unfreeze the others", len(lines), strings.Join(names, ", "))
}

func (e *Env) openReleaseLines(ctx context.Context, p *Project) ([]ReleaseLine, error) {
	heads, err := e.remoteHeads(ctx, p.Root)
	if err != nil {
		return nil, fmt.Errorf("could not list the branches of origin: %w", err)
	}
	return e.openLinesAmong(ctx, p, heads)
}

// openLinesAmong keeps, of the branches of origin, the open release lines (see OpenReleaseLine).
func (e *Env) openLinesAmong(ctx context.Context, p *Project, heads []remoteHead) ([]ReleaseLine, error) {
	type candidate struct {
		line    ReleaseLine
		version versions.Version
	}
	var candidates []candidate
	for _, h := range heads {
		if v, ok := p.lineVersionOf(h.Name); ok {
			candidates = append(candidates, candidate{ReleaseLine{Name: h.Name, Version: v.String(), Commit: h.Sha}, v})
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	slices.SortFunc(candidates, func(a, b candidate) int { return versions.Compare(a.version, b.version) })
	var isOpen func(v versions.Version) bool
	if e.OnGithub(ctx, p.Root) {
		list, err := e.openMilestones(ctx, p.Root)
		if err != nil {
			return nil, fmt.Errorf("could not read the milestones to tell which release lines are open: %w", err)
		}
		titled := map[string]bool{}
		for _, m := range list {
			if v, err := versions.ParseBase(MilestoneKey(m.Title)); err == nil {
				titled[v.String()] = true
			}
		}
		isOpen = func(v versions.Version) bool { return titled[v.String()] }
	} else {
		tags := e.releaseTags(ctx, p.Root, p)
		isOpen = func(v versions.Version) bool { return p.checkNumber(v, tags) == nil }
	}
	var open []ReleaseLine
	for _, c := range candidates {
		if isOpen(c.version) {
			open = append(open, c.line)
		}
	}
	return open, nil
}

// describeCommit says what a commit is for a message: its short id and its subject.
func (e *Env) describeCommit(ctx context.Context, dir string, sha string) string {
	out, err := e.git(ctx, dir, "log", "-1", "--format=%h %s", sha)
	if err != nil || out == "" {
		return sha[:min(7, len(sha))]
	}
	return out
}
