// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"context"
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A trunk that is red with no open pull request (FR-REV-036 AC16): the scan the project declared, or the developer
// confirmed, fails on the trunk's own latest commit. No pull request is blocked, so no pull request's check leads here: the
// trunk's checks are read instead, and a block with no pull request says the scan blocks the trunk.

// watchesTrunk: the assessment is asked to read the trunk, and the project names its scan, so its trunk is worth reading
// even when every pull request is green.
func (in Input) watchesTrunk() bool {
	return in.WatchTrunk && in.Trunk != "" && ((in.Policy.Declaration != nil && len(in.Policy.Declaration.Checks) > 0) || len(in.Policy.Confirmed) > 0)
}

// TrunkOnly is what the result holds that no pull request is part of: the blocks of the trunk's own red scan.
func (r Result) TrunkOnly() Result {
	out := Result{Blocks: []Block{}, Offers: []Offer{}, Unread: []Unread{}}
	for _, block := range r.Blocks {
		if len(block.Prs) == 0 {
			out.Blocks = append(out.Blocks, block)
		}
	}
	return out
}

type ghTrunkCheckRun struct {
	Id          int64  `json:"id"`
	Name        string `json:"name"`
	Conclusion  string `json:"conclusion"`
	HtmlUrl     string `json:"html_url"`
	StartedAt   string `json:"started_at"`
	CompletedAt string `json:"completed_at"`
}

type ghTrunkCheckRuns struct {
	CheckRuns []ghTrunkCheckRun `json:"check_runs"`
}

var actionsUrlRe = regexp.MustCompile(`/actions/runs/(\d+)(?:/job/(\d+))?`)

// trunkCheckRuns reads the latest check runs of the trunk's head commit, once a minute at most.
func (r *Reader) trunkCheckRuns(ctx context.Context, gh Gh, dir string, trunk string) (ghTrunkCheckRuns, error) {
	key := "trunkchecks:" + trunk
	if value, ok := r.recall(key); ok {
		cached := value.(trunkChecksReading)
		return cached.runs, cached.err
	}
	out, err := callGh(ctx, gh, dir, "api", "repos/{owner}/{repo}/commits/"+trunk+"/check-runs?per_page=100&filter=latest")
	var runs ghTrunkCheckRuns
	if err == nil {
		err = json.Unmarshal(out, &runs)
	}
	// What could not be read is tried again after a while, never at each refresh.
	ttl := listTtl
	if err != nil {
		runs, ttl = ghTrunkCheckRuns{}, errorTtl
	}
	r.remember(key, trunkChecksReading{runs: runs, err: err}, ttl)
	return runs, err
}

type trunkChecksReading struct {
	runs ghTrunkCheckRuns
	err  error
}

func failedConclusion(conclusion string) bool {
	switch strings.ToLower(conclusion) {
	case "failure", "timed_out", "startup_failure":
		return true
	}
	return false
}

// verdictConclusion: the run ended on a verdict. A skipped, cancelled or unfinished run says nothing of the scan.
func verdictConclusion(conclusion string) bool {
	return failedConclusion(conclusion) || strings.ToLower(conclusion) == "success"
}

// runTime is when the run started, or ended when it never said; the zero time when it says neither.
func runTime(run ghTrunkCheckRun) time.Time {
	for _, at := range []string{run.StartedAt, run.CompletedAt} {
		if t, err := time.Parse(time.RFC3339, at); err == nil {
			return t
		}
	}
	return time.Time{}
}

func laterRun(a ghTrunkCheckRun, b ghTrunkCheckRun) bool {
	ta, tb := runTime(a), runTime(b)
	if !ta.Equal(tb) {
		return ta.After(tb)
	}
	return a.Id > b.Id
}

// verdictsByCheck groups the runs of the commit that ended on a verdict by check, latest first, in the order the checks
// first appear. One commit can have several runs of one check (the push, then a scheduled run, or a rerun in another
// suite): filter=latest folds reruns within a suite only, and each run reads the advisory database of its own day.
func verdictsByCheck(runs []ghTrunkCheckRun) [][]ghTrunkCheckRun {
	index := map[string]int{}
	var out [][]ghTrunkCheckRun
	for _, run := range runs {
		if !verdictConclusion(run.Conclusion) {
			continue
		}
		key := normalizeName(run.Name)
		at, ok := index[key]
		if !ok {
			index[key] = len(out)
			out = append(out, nil)
			at = len(out) - 1
		}
		out[at] = append(out[at], run)
	}
	for _, group := range out {
		sort.SliceStable(group, func(i, j int) bool { return laterRun(group[i], group[j]) })
	}
	return out
}

type trunkReading struct {
	check   Check
	class   string
	reading Reading
}

// checkReading is what one check says on the trunk, walking its runs from the latest: a green run says the scan passes
// now, and a failed run that names advisories is the check's reading. A failed run that names none (it could not run, its
// report and log say nothing) says nothing either way, so the next older run is read: a scan that merely could not run
// must not hide advisories a run before it named. Older runs are read only when the newer ones said nothing.
func (r *Reader) checkReading(ctx context.Context, gh Gh, in Input, runs []ghTrunkCheckRun) (trunkReading, bool) {
	for _, run := range runs {
		if !failedConclusion(run.Conclusion) {
			return trunkReading{}, false
		}
		check := Check{Name: run.Name, Failed: true}
		if m := actionsUrlRe.FindStringSubmatch(run.HtmlUrl); m != nil {
			check.RunId, _ = strconv.ParseInt(m[1], 10, 64)
			check.JobId, _ = strconv.ParseInt(m[2], 10, 64)
		}
		class := in.Policy.Classify(check)
		if class != ClassDeclared && class != ClassConfirmed {
			return trunkReading{}, false
		}
		var decl *Declaration
		if class == ClassDeclared {
			decl = in.Policy.Declaration
		}
		reading := r.ReadCheck(ctx, gh, in.Dir, decl, check)
		if len(reading.Advisories) > 0 {
			return trunkReading{check: check, class: class, reading: reading}, true
		}
	}
	return trunkReading{}, false
}

// joinBlock adds a trunk block's set to another whose advisories overlap it: one fix stands for both, so they are one block.
func joinBlock(into Block, other Block) Block {
	into.Advisories = mergeAdvisories(into.Advisories, other.Advisories)
	into.Fingerprint = Fingerprint(Ids(into.Advisories))
	if other.Origin != OriginDeclared {
		into.Origin = OriginConfirmed
	}
	if other.Source != SourceReport {
		into.Source = SourceLog
	}
	if other.TrunkRun > into.TrunkRun {
		into.TrunkRun = other.TrunkRun
	}
	return into
}

// trunkOnlyBlocks are the blocks of the scan failing on the trunk with advisories no pull request's block holds. A scan
// that fails with no advisory to read (it could not run, its report and log say none) makes no block: nothing is there to
// fix. Each check counts once, by its latest run that says something (checkReading), and checks whose advisories overlap
// make one block, the way one fix stands for them. gh failing says nothing.
func (r *Reader) trunkOnlyBlocks(ctx context.Context, gh Gh, in Input, existing []Block) []Block {
	if !in.watchesTrunk() {
		return nil
	}
	runs, err := r.trunkCheckRuns(ctx, gh, in.Dir, in.Trunk)
	if err != nil {
		return nil
	}
	taken := map[string]bool{}
	for _, block := range existing {
		for _, advisory := range block.Advisories {
			taken[advisory.Id] = true
		}
	}
	var blocks []Block
	for _, group := range verdictsByCheck(runs.CheckRuns) {
		read, ok := r.checkReading(ctx, gh, in, group)
		if !ok {
			continue
		}
		check, class, reading := read.check, read.class, read.reading
		ids := Ids(reading.Advisories)
		fresh := false
		for _, id := range ids {
			fresh = fresh || !taken[id]
		}
		if !fresh {
			continue
		}
		block := Block{Fingerprint: Fingerprint(ids), Check: CleanLine(check.Name, 80), Origin: class, Source: reading.Source,
			Advisories: reading.Advisories, TrunkFailing: true, TrunkNamed: true, TrunkRun: check.RunId, Shared: true, Prs: []BlockPr{}}
		// The new set may bridge two blocks that did not overlap each other: every block it touches joins it, in the place
		// of the first.
		at := -1
		var kept []Block
		for _, other := range blocks {
			if !overlaps(idSet(block.Advisories), idSet(other.Advisories)) {
				kept = append(kept, other)
				continue
			}
			if at < 0 {
				at = len(kept)
				kept = append(kept, other)
				continue
			}
			kept[at] = joinBlock(kept[at], other)
		}
		if at < 0 {
			blocks = append(kept, block)
			continue
		}
		kept[at] = joinBlock(kept[at], block)
		blocks = kept
	}
	return blocks
}
