// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// What a build is made from (FR-REL-009, DS-REL-008). While a release line is open, a build starts from the line's head on
// origin, so the developer tests what will ship, unless the developer chose the trunk for this project; with no line open
// it starts from the trunk. A gold built for a release freezes the version's milestone at the commit it verified, then
// builds that commit from the line it created. The line is verified as the trunk is (builds_verify.go), and the run names
// the branch and the commit.

const (
	// BuildSourceLine and BuildSourceTrunk are what a build may be asked to start from.
	BuildSourceLine  = "line"
	BuildSourceTrunk = "trunk"

	buildSourceFile = "source.json"
	// How long the open release line read for the panels is kept: the Project panel asks again whenever a run ends.
	lineFactsTTL = 30 * time.Second
)

var fullShaRegex = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

// buildOptions are what a build run is asked besides its declaration.
type buildOptions struct {
	// BuildSourceLine, BuildSourceTrunk, or "" for the one kept for the project.
	Source string
	// The version (X.Y.Z) whose milestone is frozen at the verified commit before it is built (a gold for a release).
	Freeze string
	// The commit the developer confirmed for that freeze: the trunk's head the confirmation named. Empty takes the head.
	Commit string
}

// buildSource is the branch a build starts from.
type buildSource struct {
	Branch string
	Line   bool
}

type keptBuildSource struct {
	Source string `json:"source"`
}

func (r *Runs) buildSourceFile(dir string) string {
	return filepath.Join(filepath.Dir(r.baseDir), "build", projectKey(canonicalRunDir(dir)), buildSourceFile)
}

// KeptBuildSource is the source the developer chose for the project's builds: the line while one is open unless the
// trunk was chosen.
func (r *Runs) KeptBuildSource(dir string) string {
	data, err := os.ReadFile(r.buildSourceFile(dir))
	if err != nil {
		return BuildSourceLine
	}
	var kept keptBuildSource
	if json.Unmarshal(data, &kept) != nil || kept.Source != BuildSourceTrunk {
		return BuildSourceLine
	}
	return BuildSourceTrunk
}

// SetBuildSource keeps the developer's choice of source for the project's builds.
func (r *Runs) SetBuildSource(dir string, source string) error {
	if err := checkDir(dir); err != nil {
		return err
	}
	if source != BuildSourceLine && source != BuildSourceTrunk {
		return fmt.Errorf("a build is made from %q or %q, not %q", BuildSourceLine, BuildSourceTrunk, source)
	}
	path := r.buildSourceFile(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(keptBuildSource{Source: source})
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (r *Runs) releaseEnv(dir string, out io.Writer) *release.Env {
	return &release.Env{Dir: dir, Run: release.Runner(r.git), Out: out}
}

// lineSeen is the sources of a project's builds as last read, for the panels that ask often.
type lineSeen struct {
	at      time.Time
	sources *release.GoldSources
	err     string
}

// goldSources reads the sources of a gold. fresh reads origin now; otherwise what was read in the last lineFactsTTL
// answers. The sources are never nil once the project is readable; err says what could not be read.
func (r *Runs) goldSources(ctx context.Context, dir string, fresh bool) (*release.GoldSources, string) {
	r.lock.Lock()
	seen, ok := r.linesSeen[dir]
	r.lock.Unlock()
	if ok && !fresh && r.now().Sub(seen.at) < lineFactsTTL {
		return seen.sources, seen.err
	}
	// Fetched, so that the line's new commits are in the repository when the marker counts what came since the gold; the
	// answer is kept for lineFactsTTL, so origin is not asked at every redraw.
	sources, err := r.releaseEnv(dir, nil).GoldSources(ctx, true)
	next := lineSeen{at: r.now(), sources: sources}
	if err != nil {
		next.err = err.Error()
	}
	r.lock.Lock()
	if r.linesSeen == nil {
		r.linesSeen = map[string]lineSeen{}
	}
	r.linesSeen[dir] = next
	r.lock.Unlock()
	return next.sources, next.err
}

// chooseBuildSource says where a build starts from. A build that freezes a milestone, or that was asked for the trunk
// (or was not asked and the developer kept the trunk), starts from the trunk. Any other starts from the open release line;
// with none open it starts from the trunk, unless it was asked for the line by name: a gold from a line refuses a line
// that is not on origin, and says to freeze or pick the trunk.
func (r *Runs) chooseBuildSource(ctx context.Context, b *buildLog) (buildSource, error) {
	dir := b.rec.storageProject()
	trunk, _ := r.buildTrunk(ctx, dir)
	if trunk == "" {
		return buildSource{}, errors.New("the project has no trunk branch to build from")
	}
	asked := b.opts.Source
	if b.opts.Freeze != "" || asked == BuildSourceTrunk || (asked == "" && r.KeptBuildSource(dir) == BuildSourceTrunk) {
		return buildSource{Branch: trunk}, nil
	}
	lineCtx, cancel := context.WithTimeout(ctx, r.stepBound())
	defer cancel()
	sources, err := r.releaseEnv(dir, nil).GoldSources(lineCtx, false)
	switch {
	case err != nil && asked == BuildSourceLine:
		b.stop(uimsg.Make("mission.build.lineUnread", "detail", err.Error()), "Stopped: the release line could not be read: %v", err)
		return buildSource{}, fmt.Errorf("the release line could not be read: %w", err)
	case err != nil:
		b.say("the release line could not be read (%v): building %s", err, trunk)
		return buildSource{Branch: trunk}, nil
	case sources.Line == nil && asked == BuildSourceLine:
		b.stop(uimsg.Make("mission.build.noLine", "trunk", trunk), "Stopped: no release line is on origin. Freeze the milestone first, or build %s.", trunk)
		return buildSource{}, fmt.Errorf("no release line is on origin: freeze the milestone first, or build %s", trunk)
	case sources.Line == nil:
		return buildSource{Branch: trunk}, nil
	}
	return buildSource{Branch: sources.Line.Name, Line: true}, nil
}

// checkBuildOptions refuses a build request whose freeze or commit cannot be a gold for a release.
func checkBuildOptions(build molten.PipelineBuild, opts buildOptions) error {
	switch opts.Source {
	case "", BuildSourceLine, BuildSourceTrunk:
	default:
		return fmt.Errorf("a build is made from %q or %q, not %q", BuildSourceLine, BuildSourceTrunk, opts.Source)
	}
	if opts.Commit != "" && opts.Freeze == "" {
		return errors.New("a commit is named only for a build that freezes a milestone")
	}
	if opts.Freeze == "" {
		return nil
	}
	if build.Kind != molten.PipelineBuildKindGold {
		return fmt.Errorf("%s is not a gold: only a gold build freezes a milestone", build.Id)
	}
	if _, err := versions.ParseBase(opts.Freeze); err != nil {
		return fmt.Errorf("%q is not a public version (X.Y.Z)", opts.Freeze)
	}
	if opts.Commit != "" && !fullShaRegex.MatchString(opts.Commit) {
		return fmt.Errorf("%q is not a full commit id", opts.Commit)
	}
	return nil
}

// pinCommit makes the build's commit the one the developer confirmed, when it is one of origin's trunk.
func (r *Runs) pinCommit(ctx context.Context, b *buildLog, dir string, ref string) error {
	pinned := b.opts.Commit
	if _, err := r.buildGit(ctx, dir, "rev-parse", "--verify", "--quiet", pinned+"^{commit}"); err != nil {
		return fmt.Errorf("the commit %s you confirmed is not in this repository", shortSha(pinned))
	}
	if _, err := r.buildGit(ctx, dir, "merge-base", "--is-ancestor", pinned, ref); err != nil {
		return fmt.Errorf("the commit %s you confirmed is not on %s", shortSha(pinned), ref)
	}
	b.rec.Commit = pinned
	return nil
}

// freezeForBuild freezes the milestone at the commit the build verified, before it builds it; the build goes on from the
// line the freeze created. false: the freeze was refused or failed, nothing was built.
func (r *Runs) freezeForBuild(ctx context.Context, b *buildLog) bool {
	b.say("freezing %s at %s", b.opts.Freeze, shortSha(b.rec.Commit))
	stepCtx, cancel := context.WithTimeout(ctx, r.stepBound())
	defer cancel()
	line, err := r.releaseEnv(b.rec.storageProject(), b.file).FreezeLine(stepCtx, b.opts.Freeze, release.FreezeOptions{At: b.rec.Commit})
	if err != nil {
		b.say("%v", err)
		b.stop(uimsg.Make("mission.build.freezeFailed", "version", b.opts.Freeze, "detail", err.Error()), "Stopped: %s could not be frozen: %v", b.opts.Freeze, err)
		return false
	}
	b.rec.Branch = line.Name
	b.say("building %s @ %s", line.Name, shortSha(line.Commit))
	return true
}

// GoldMarker says where the installed gold stands against the open release line (FR-REL-009 AC-5): how many fixes the
// line holds since the gold's commit. Nothing builds from it unasked.
type GoldMarker struct {
	// The gold's commit and the branch it was built from; empty for a manifest written before the gold recorded it.
	Commit string `json:"commit"`
	Branch string `json:"branch,omitempty"`
	// The gold was built from the line's head.
	Current bool `json:"current"`
	release.FixesSince
}

// goldMarkerOf reads the installed gold of the project's gold build against the open line; nil when there is no line, no
// gold build or no gold delivered.
func (r *Runs) goldMarkerOf(ctx context.Context, dir string, line *release.ReleaseLine, builds []BuildFacts) *GoldMarker {
	if line == nil {
		return nil
	}
	for _, build := range builds {
		if build.Kind != molten.PipelineBuildKindGold || build.Last == nil {
			continue
		}
		marker := &GoldMarker{Commit: build.Last.Commit, Branch: build.Last.Branch, Current: build.Last.Commit == line.Commit}
		if !marker.Current {
			marker.FixesSince = r.releaseEnv(dir, nil).FixesSince(ctx, dir, line.Commit, build.Last.Commit)
		} else {
			marker.FixesSince = release.FixesSince{Known: true, OnLine: true}
		}
		return marker
	}
	return nil
}

// GoldFreezePreview is what the confirmation of a gold for a release says: the version, the trunk's commit, the tickets,
// what blocks it. nil: there is no milestone to freeze.
func (r *Runs) GoldFreezePreview(dir string) (*release.FreezePreview, error) {
	if err := checkDir(dir); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciCommandTimeout)
	defer cancel()
	return r.releaseEnv(filepath.Clean(dir), nil).FreezePreview(ctx, true)
}
