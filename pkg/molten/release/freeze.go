// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/sfticket"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// `molten release freeze` and `unfreeze` (FR-REL-006, DS-REL-006): the developer freezes the milestone they test. The
// freeze cuts the version's release line from one commit of the trunk as origin has it, and pushes it, creating a
// branch and the record of the freeze (freezeRef) and nothing else: it never moves the trunk or the release branch, and
// never forces the branch. The record alone is pushed with a force, to replace one a deleted line left behind. The
// checkout is never touched: the commit is resolved on origin after a fetch, and the push sends a commit, not a branch of
// the checkout.

const (
	goldManifestName     = "manifest.json"
	maxGoldManifestBytes = 1 << 20
)

var atCommitRegex = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)
var fullCommitRegex = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

type FreezeOptions struct {
	// A commit of the trunk to cut the line at (--at); "" takes the default.
	At string
	// Freeze a version that has no open milestone (--no-milestone).
	NoMilestone bool
	// Freeze a milestone that still holds open issues (--allow-open): they block it otherwise.
	AllowOpen bool
}

// Where the commit a line is cut at was taken from, for the panel that shows the choice (FR-REL-010): the commit the
// installed gold was built from, the last public release of a patch version, the commit the developer named, or the
// trunk's head.
const (
	FreezeKindGold    = "gold"
	FreezeKindRelease = "release"
	FreezeKindNamed   = "named"
	FreezeKindHead    = "head"
)

// freezeCut is the commit a line is cut at and where it was taken from, for the log.
type freezeCut struct {
	Sha  string
	From string
	// FreezeKindGold, FreezeKindRelease, FreezeKindNamed or FreezeKindHead.
	Kind string
}

// Freeze cuts the release line of a public version (X.Y.Z) and pushes it to origin. Every refusal comes before the
// push and says why; the release ticket's status is moved last before it, so that a refusal of the workflow's guards
// stops the freeze with nothing pushed.
func (e *Env) Freeze(ctx context.Context, version string, opts FreezeOptions) error {
	_, err := e.FreezeLine(ctx, version, opts)
	return err
}

// FreezeLine is Freeze that says what it created: the line, the version it carries and the commit it was cut at (the
// gold built for a release names them, FR-REL-009).
func (e *Env) FreezeLine(ctx context.Context, version string, opts FreezeOptions) (*ReleaseLine, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	v, line, err := p.lineOf(version)
	if err != nil {
		return nil, err
	}
	// Two freezes at once, or a freeze beside a release step, would each see the line they are about to create as free.
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return nil, err
	}
	defer unlock()
	cut, err := e.checkFreeze(ctx, p, v, line, opts)
	if err != nil {
		return nil, fmt.Errorf("nothing was pushed: %w", err)
	}
	// The freeze's record goes with the line in one atomic push (forced: a record left by a line that is gone is replaced),
	// since the chain tells a line from the pull-request flow's own branch by it (freezeRef).
	if _, err := e.git(ctx, p.Root, "push", "--quiet", "--atomic", "origin", cut.Sha+":refs/heads/"+line, "+"+cut.Sha+":"+freezeRef(v)); err != nil {
		return nil, fmt.Errorf("could not push %s to origin, nothing was created there: %w", line, err)
	}
	e.printf("Frozen: %s is on origin at %s.\n", line, e.describeCommit(ctx, p.Root, cut.Sha))
	e.printf("%s goes on with the next milestone; a fix for %s goes to %s by pull request, and %s is released from it.\n", p.Trunk, v, line, v)
	return &ReleaseLine{Name: line, Version: v.String(), Commit: cut.Sha, cut: cut.Sha}, nil
}

// checkFreeze runs everything that can refuse the freeze, and the release ticket's move, in the order that leaves
// nothing to undo: the ticket moves only once the line is certain to be pushed.
func (e *Env) checkFreeze(ctx context.Context, p *Project, v versions.Version, line string, opts FreezeOptions) (freezeCut, error) {
	root, base, tag := p.Root, v.String(), p.Rules.Tag(v)
	if err := e.fetch(ctx, root); err != nil {
		return freezeCut{}, fmt.Errorf("origin cannot be reached, the line is cut from what it holds: %w", err)
	}
	trunkRef := "origin/" + p.Trunk
	if e.revParse(ctx, root, trunkRef) == "" {
		return freezeCut{}, fmt.Errorf("origin has no %s branch, the trunk the line is cut from", p.Trunk)
	}
	if where := e.tagTaken(ctx, root, tag); where != "" {
		return freezeCut{}, fmt.Errorf("%s is already tagged %s", tag, where)
	}
	tags := e.releaseTags(ctx, root, p)
	if err := p.checkNumber(v, tags); err != nil {
		return freezeCut{}, err
	}
	at, err := e.remoteHead(ctx, root, line)
	if err != nil {
		return freezeCut{}, fmt.Errorf("origin cannot be reached: %w", err)
	}
	if at != "" {
		return freezeCut{}, fmt.Errorf("the release line %s already exists on origin, at %s: molten release unfreeze %s abandons it", line, e.describeCommit(ctx, root, at), base)
	}
	open, err := e.OpenReleaseLine(ctx, p)
	if err != nil {
		return freezeCut{}, err
	}
	if open != nil {
		return freezeCut{}, fmt.Errorf("the release line %s (version %s) is open, at %s: a project has one open release line, release it or abandon it first (molten release unfreeze %s)", open.Name, open.Version, e.describeCommit(ctx, root, open.Commit), open.Version)
	}
	cut, err := e.freezeCommit(ctx, p, v, opts, tags)
	if err != nil {
		return freezeCut{}, err
	}
	github := e.OnGithub(ctx, root)
	m, err := e.checkFreezeMilestone(ctx, p, v, opts, github)
	if err != nil {
		return freezeCut{}, err
	}
	e.printf("Freezing %s on its release line %s.\n", base, line)
	e.printf("Commit %s (%s).\n", e.describeCommit(ctx, root, cut.Sha), cut.From)
	e.reportFrozenTickets(ctx, p, cut.Sha, p.Rules.LastPublic(tags), m, github)
	if err := e.moveFreezeTicket(ctx, p, base, opts, github); err != nil {
		return freezeCut{}, err
	}
	// Asked again right before the push: the checks and the ticket's move take a while, and a push of a commit that
	// follows a line another freeze created meanwhile would move that line instead of refusing.
	if again, err := e.remoteHead(ctx, root, line); err != nil {
		return freezeCut{}, fmt.Errorf("origin cannot be reached: %w", err)
	} else if again != "" {
		return freezeCut{}, fmt.Errorf("the release line %s was created on origin meanwhile, at %s", line, e.describeCommit(ctx, root, again))
	}
	return cut, nil
}

// freezeCommit picks the commit the line is cut at. --at names a commit of the trunk; a patch version (Z above 0) is
// cut from the last public release of its X.Y, for a release with fixes only; any other version from the commit the
// installed gold was built from when it is a trunk commit that holds something the last public release does not, else
// from the trunk's head.
func (e *Env) freezeCommit(ctx context.Context, p *Project, v versions.Version, opts FreezeOptions, tags []string) (freezeCut, error) {
	root := p.Root
	trunkRef := "origin/" + p.Trunk
	lastPublic := p.Rules.LastPublic(tags)
	if opts.At != "" {
		if !atCommitRegex.MatchString(opts.At) {
			return freezeCut{}, fmt.Errorf("--at takes a commit id (7 to 40 hexadecimal digits), not %q: a name would be read in this checkout, which the freeze never uses", opts.At)
		}
		sha := e.revParse(ctx, root, opts.At)
		if sha == "" {
			return freezeCut{}, fmt.Errorf("%s is not a commit this repository holds, even after fetching origin", opts.At)
		}
		if !e.isAncestor(ctx, root, sha, trunkRef) {
			return freezeCut{}, fmt.Errorf("commit %s is not on origin's %s: a line is cut from the trunk", opts.At, p.Trunk)
		}
		if base := p.patchBase(v, tags); v.Patch > 0 && base != "" && !e.afterRelease(ctx, root, sha, base) {
			return freezeCut{}, fmt.Errorf("commit %s is not after %s, the last public release of %d.%d: a patch version is cut from it or from a later trunk commit", opts.At, base, v.Major, v.Minor)
		}
		return freezeCut{Sha: sha, From: fmt.Sprintf("--at, a commit of origin's %s", p.Trunk), Kind: FreezeKindNamed}, nil
	}
	if v.Patch > 0 {
		base := p.patchBase(v, tags)
		if base == "" {
			return freezeCut{}, fmt.Errorf("%s is a patch version and no public release of %d.%d exists to patch: name a commit of origin's %s with --at", v, v.Major, v.Minor, p.Trunk)
		}
		return freezeCut{Sha: e.revParse(ctx, root, "refs/tags/"+base), From: fmt.Sprintf("%s, the last public release of %d.%d: a patch version holds fixes only", base, v.Major, v.Minor), Kind: FreezeKindRelease}, nil
	}
	head := e.revParse(ctx, root, trunkRef)
	installed := installedGold(root)
	gold, manifest := installed.Commit, installed.Path
	headCut := func(why string) freezeCut {
		return freezeCut{Sha: head, From: fmt.Sprintf("the head of origin's %s: %s", p.Trunk, why), Kind: FreezeKindHead}
	}
	switch {
	case gold == "":
		return headCut("no commit of an installed gold is known (no gold build declared, or no manifest delivered)"), nil
	case installed.Branch != "" && installed.Branch != p.Trunk:
		return headCut(fmt.Sprintf("the installed gold was built from %s, not from %s: its commit is never taken for one of %s (FR-REL-009)", installed.Branch, p.Trunk, p.Trunk)), nil
	case e.revParse(ctx, root, gold) == "":
		return headCut(fmt.Sprintf("the gold's commit %s is not in this repository", gold[:7])), nil
	case !e.isAncestor(ctx, root, gold, trunkRef):
		return headCut(fmt.Sprintf("the gold's commit %s is not on origin's %s", gold[:7], p.Trunk)), nil
	case !e.afterRelease(ctx, root, gold, lastPublic):
		return headCut(fmt.Sprintf("the gold's commit %s is not after %s, the last public release", gold[:7], lastPublic)), nil
	}
	return freezeCut{Sha: e.revParse(ctx, root, gold), From: fmt.Sprintf("the commit the installed gold was built from, read in its manifest %s", manifest), Kind: FreezeKindGold}, nil
}

// patchBase is the last public release of the line a patch version belongs to (v1.1.0 for 1.1.1, v1.1.1 for 1.1.2),
// "" when there is none.
func (p *Project) patchBase(v versions.Version, tags []string) string {
	best := ""
	var bestVersion versions.Version
	for _, tag := range tags {
		tv, ok := p.Rules.ReleaseOf(tag)
		if !ok || tv.IsRc() || tv.Major != v.Major || tv.Minor != v.Minor || versions.Compare(tv, v) >= 0 {
			continue
		}
		if best == "" || versions.Compare(tv, bestVersion) > 0 {
			best, bestVersion = tag, tv
		}
	}
	return best
}

// afterRelease tells whether a commit holds something a release does not: it is not in the tag's history. That is the
// test that works whether the release came back to the trunk by a merge or by a cherry-pick, which a descendant test
// would refuse every commit of.
func (e *Env) afterRelease(ctx context.Context, root string, sha string, tag string) bool {
	if tag == "" {
		return true
	}
	released := e.revParse(ctx, root, "refs/tags/"+tag)
	return released == "" || !e.isAncestor(ctx, root, sha, released)
}

// InstalledGoldFacts is what the manifest of the pipeline's gold build says of the installed gold: the commit it was built
// from, the branch that commit was taken from (the trunk or a release line; empty in a manifest written before the gold
// recorded it), and the manifest's path.
type InstalledGoldFacts struct {
	Commit string
	Branch string
	Path   string
}

// installedGold reads the manifest of the pipeline's gold build; the zero value when no gold build is declared or no
// manifest was delivered.
func installedGold(root string) InstalledGoldFacts {
	report := molten.ValidatePipeline(root)
	if !report.Valid || report.Pipeline == nil {
		return InstalledGoldFacts{}
	}
	for _, build := range report.Pipeline.Builds {
		if build.Kind != molten.PipelineBuildKindGold {
			continue
		}
		path := goldManifestPath(root, build)
		if commit, branch := readGoldManifest(path); commit != "" {
			return InstalledGoldFacts{Commit: commit, Branch: branch, Path: path}
		}
	}
	return InstalledGoldFacts{}
}

// goldCommit is the commit the installed gold was built from, whatever branch it came from, and the manifest's path.
func goldCommit(root string) (string, string) {
	installed := installedGold(root)
	return installed.Commit, installed.Path
}

func goldManifestPath(root string, build molten.PipelineBuild) string {
	path := build.Manifest
	if path == "" {
		if build.Artifact == "" {
			return ""
		}
		path = filepath.Join(filepath.Dir(expandHome(build.Artifact)), goldManifestName)
	}
	path = expandHome(path)
	if !filepath.IsAbs(path) {
		path = filepath.Join(root, path)
	}
	return filepath.Clean(path)
}

func readGoldManifest(path string) (string, string) {
	if path == "" {
		return "", ""
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxGoldManifestBytes {
		return "", ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", ""
	}
	var manifest struct {
		Commit string `json:"commit"`
		Branch string `json:"branch"`
	}
	if json.Unmarshal(data, &manifest) != nil || !fullCommitRegex.MatchString(manifest.Commit) {
		return "", ""
	}
	return manifest.Commit, strings.TrimSpace(manifest.Branch)
}

// checkFreezeMilestone reads the version's open milestone, the one whose title is X.Y.Z, and applies the rule on its open
// issues. nil, nil: nothing to read (off GitHub, or --no-milestone).
func (e *Env) checkFreezeMilestone(ctx context.Context, p *Project, v versions.Version, opts FreezeOptions, github bool) (*Milestone, error) {
	base := v.String()
	if !github {
		e.printf("origin is not on GitHub: the milestone and the release ticket are skipped.\n")
		return nil, nil
	}
	if opts.NoMilestone {
		e.printf("--no-milestone: no milestone is read for %s, and the release ticket, which lives in it, is skipped unless --ticket names it.\n", base)
		return nil, nil
	}
	m, err := e.milestoneOf(ctx, p.Root, base, true)
	if err != nil {
		return nil, fmt.Errorf("GitHub did not answer (is gh installed and signed in? gh auth login): %w", err)
	}
	if m == nil {
		return nil, fmt.Errorf("no open milestone is titled %s: create it, or pass --no-milestone to freeze a version without one", base)
	}
	e.printf("Milestone %s is open (%s).\n", m.Title, m.Url)
	refusal := m.OpenIssuesRefusal("freezing it")
	switch {
	case refusal == nil:
	case opts.AllowOpen:
		e.printf("Warning: --allow-open, so %s is frozen with %d open issue(s), which are not in the frozen version unless they are finished before it is released:\n", m.Title, len(m.Issues))
		for _, issue := range m.Issues {
			e.printf("  #%d %s\n", issue.Number, issue.Title)
		}
	default:
		return nil, fmt.Errorf("%w (--allow-open freezes it anyway)", refusal)
	}
	return m, nil
}

// moveFreezeTicket finds or creates the version's release ticket (FR-REL-002) and moves it to In progress through the
// project's workflow, so that its guards run: a refusal stops the freeze. A project that SaaSFoundry does not manage has
// none. The freeze asks for the ticket whatever the project's commit format says: the freeze is where the release
// begins, and its ticket is the version's.
func (e *Env) moveFreezeTicket(ctx context.Context, p *Project, base string, opts FreezeOptions, github bool) error {
	if !github {
		return nil
	}
	if sfticket.WorkflowOf(p.Root) == nil {
		e.printf("No SaaSFoundry workflow in this project: the release ticket is skipped.\n")
		return nil
	}
	if opts.NoMilestone && e.givenTicket() == 0 {
		return nil
	}
	asked := *p
	asked.Convention.TicketScope = true
	return e.moveTicket(ctx, &asked, base, MomentPrepared)
}

// Unfreeze abandons the release line of a version: it deletes the line on origin, once every commit of the line has its
// equivalent on the trunk. Tags already cut on the line stay.
func (e *Env) Unfreeze(ctx context.Context, version string) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, line, err := p.lineOf(version)
	if err != nil {
		return err
	}
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return err
	}
	defer unlock()
	root := p.Root
	if err := e.fetch(ctx, root); err != nil {
		return fmt.Errorf("nothing was deleted: origin cannot be reached, the line is compared with what it holds: %w", err)
	}
	trunkRef := "origin/" + p.Trunk
	if e.revParse(ctx, root, trunkRef) == "" {
		return fmt.Errorf("nothing was deleted: origin has no %s branch, the trunk the line is compared with", p.Trunk)
	}
	sha, err := e.remoteHead(ctx, root, line)
	if err != nil {
		return fmt.Errorf("nothing was deleted: origin cannot be reached: %w", err)
	}
	cuts, err := e.frozenCuts(ctx, root)
	if err != nil {
		return fmt.Errorf("nothing was deleted: %w", err)
	}
	_, recorded := cuts[v.Base().String()]
	if sha == "" && recorded {
		if _, err := e.git(ctx, root, "push", "--quiet", "origin", "--delete", freezeRef(v)); err != nil {
			return fmt.Errorf("could not delete the record of the freeze of %s on origin: %w", v, err)
		}
		e.printf("Abandoned: the freeze of %s was recorded on origin, but its line %s was gone; the record is deleted.\n", v, line)
		return nil
	}
	if sha == "" {
		return fmt.Errorf("nothing was deleted: origin has no release line %s for %s", line, v)
	}
	if e.revParse(ctx, root, sha) == "" {
		return fmt.Errorf("nothing was deleted: %s moved on origin since the fetch, run it again", line)
	}
	lacking, err := e.lacksOnTrunk(ctx, root, trunkRef, sha)
	if err != nil {
		return fmt.Errorf("nothing was deleted: could not compare %s with %s: %w", line, p.Trunk, err)
	}
	if len(lacking) > 0 && e.carriedAsAWhole(ctx, p, &ReleaseLine{Name: line, Version: v.String(), Commit: sha}) {
		lacking = nil
	}
	if len(lacking) > 0 {
		listed := lacking
		if len(listed) > maxListedCommits {
			listed = listed[:maxListedCommits]
		}
		more := ""
		if len(lacking) > len(listed) {
			more = fmt.Sprintf(" and %d more", len(lacking)-len(listed))
		}
		return fmt.Errorf("nothing was deleted: %s holds %d commit(s) %s has no equivalent of, fixes not carried yet (%s%s): carry them to %s first", line, len(lacking), p.Trunk, strings.Join(listed, "; "), more, p.Trunk)
	}
	deletion := []string{"push", "--quiet", "origin", "--delete", "refs/heads/" + line}
	if recorded {
		deletion = []string{"push", "--quiet", "--atomic", "origin", "--delete", "refs/heads/" + line, freezeRef(v)}
	}
	if _, err := e.git(ctx, root, deletion...); err != nil {
		return fmt.Errorf("could not delete %s on origin: %w", line, err)
	}
	e.printf("Abandoned: %s, at %s, is deleted on origin; every commit of it has its equivalent on %s. The tags cut on it stay.\n", line, e.describeCommit(ctx, root, sha), p.Trunk)
	return nil
}
