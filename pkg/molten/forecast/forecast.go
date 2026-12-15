// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package forecast simulates merging open pull requests one onto another (FR-REV-023, DS-REV-016, NFR-REV-009): for
// each PR A waiting for review, the base with A merged by the repository's method, then every other open PR B on top
// of that result. B is impacted when it merges cleanly onto the base today and conflicts once A is in.
//
// Everything runs in a private bare repository that borrows the project's objects through objects/info/alternates:
// git merge-tree computes the merges in memory, the merge results become commits of that private store only, and a
// commit the project lacks is fetched from origin into it. The developer's checkout, worktrees, branches and GitHub are
// never written. Results are cached by commit ids, so a push to one PR recomputes only that PR's pairs.
package forecast

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

const (
	MethodMerge  = "merge"
	MethodSquash = "squash"
	MethodRebase = "rebase"

	// A row's state: its merge was simulated, it conflicts with the base already, or its head commit is not available.
	RowSimulated     = "simulated"
	RowConflictsBase = "conflictsbase"
	RowMissing       = "missing"

	// The conflicting paths kept per pair; PathCount says how many there were.
	MaxPaths = 30

	// Work that reached the base by a squash or a rebase merge is searched in branches of up to maxLandedCommits commits
	// of their own, among the base's last maxBaseCommits commits since the branch forked (#2953); past them the commit
	// ids decide, as before.
	maxLandedCommits = 60
	maxBaseCommits   = 400

	// The identity and date of the merge results written in the private store: fixed, so the same merge always gives
	// the same commit.
	resultName  = "MoltenTerm forecast"
	resultEmail = "forecast@moltenterm.invalid"
	resultDate  = "1700000000 +0000"
)

var oidRe = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)
var branchRe = regexp.MustCompile(`^[A-Za-z0-9._/@+-]+$`)

// ErrBaseMissing: the base commit is neither in the project nor on origin.
var ErrBaseMissing = errors.New("the base commit could not be found in the project or on origin")

// Git runs git with input on its standard input (none when nil) and env added to its environment.
type Git func(ctx context.Context, input []byte, env []string, args ...string) ([]byte, error)

// Pr is an open PR of the forecast. Ready: waiting for review, its merge is simulated; the others (drafts) are only
// checked on top of the ready ones' merges.
type Pr struct {
	Number  int    `json:"number"`
	Branch  string `json:"branch"`
	HeadOid string `json:"headoid"`
	Ready   bool   `json:"ready,omitempty"`
}

type Input struct {
	// Dir is the project's checkout, only read: its object store and its origin's URL.
	Dir     string
	Base    string
	BaseOid string
	Method  string
	Prs     []Pr
}

// Impact is a PR a merge puts in conflict, with the paths that conflict.
type Impact struct {
	Number    int      `json:"number"`
	HeadOid   string   `json:"headoid"`
	Paths     []string `json:"paths"`
	PathCount int      `json:"pathcount"`
}

type Row struct {
	Number  int    `json:"number"`
	HeadOid string `json:"headoid"`
	State   string `json:"state"`
	// Impacts: the open PRs merging this one puts in conflict (ready PRs only), by number.
	Impacts []Impact `json:"impacts"`
	// BasePaths: the paths in conflict with the base (RowConflictsBase).
	BasePaths []string `json:"basepaths,omitempty"`
	// Stacked: the other PRs whose head is in this PR's history and not in the base (#2946): its branch is built on
	// them, so it merges after them.
	Stacked []int `json:"stacked,omitempty"`
}

// Stats says what a computation ran: merges onto the base and pairs simulated, pairs answered from the cache, and
// heads fetched from origin.
type Stats struct {
	Merges  int `json:"merges"`
	Pairs   int `json:"pairs"`
	Reused  int `json:"reused"`
	Fetched int `json:"fetched"`
}

type Result struct {
	BaseOid string `json:"baseoid"`
	Method  string `json:"method"`
	// Approximate: a rebase merge is simulated as the tree of a merge of the PR (the commits are not replayed one by
	// one), which differs only when a rebase stops on a conflict a merge resolves.
	Approximate bool  `json:"approximate,omitempty"`
	Rows        []Row `json:"rows"`
	Stats       Stats `json:"stats"`
}

type mergeResult struct {
	clean bool
	tree  string
	paths []string
}

// Engine is one project's forecast: its private store and its cache. One computation runs at a time.
type Engine struct {
	git   Git
	store string

	run sync.Mutex

	lock    sync.Mutex
	base    string
	merges  map[string]mergeResult
	commits map[string]string
	pairs   map[string]mergeResult
	// landed: by PR head, its commits whose work already reached the base by a squash or a rebase merge (#2953).
	landed map[string]map[string]bool
}

// MakeEngine makes the forecast of a project whose private store is the bare repository at store.
func MakeEngine(git Git, store string) *Engine {
	return &Engine{git: git, store: store, merges: map[string]mergeResult{}, commits: map[string]string{}, pairs: map[string]mergeResult{},
		landed: map[string]map[string]bool{}}
}

func ValidOid(oid string) bool {
	return oidRe.MatchString(oid)
}

func validBranch(name string) bool {
	return branchRe.MatchString(name) && !strings.Contains(name, "..") && !strings.HasPrefix(name, "-") &&
		!strings.HasPrefix(name, "/") && !strings.HasSuffix(name, "/") && !strings.HasSuffix(name, ".lock")
}

func validMethod(method string) bool {
	return method == MethodMerge || method == MethodSquash || method == MethodRebase
}

func checkInput(in Input) error {
	if !filepath.IsAbs(in.Dir) {
		return errors.New("the project folder must be an absolute path")
	}
	if !validBranch(in.Base) || !ValidOid(in.BaseOid) {
		return errors.New("the base must be a branch name and a commit id")
	}
	if !validMethod(in.Method) {
		return fmt.Errorf("unknown merge method %q", in.Method)
	}
	seen := map[int]bool{}
	for _, pr := range in.Prs {
		if pr.Number <= 0 || seen[pr.Number] || !validBranch(pr.Branch) || !ValidOid(pr.HeadOid) {
			return fmt.Errorf("PR #%d must name its branch and head commit once", pr.Number)
		}
		seen[pr.Number] = true
	}
	return nil
}

func (e *Engine) storeGit(ctx context.Context, input []byte, env []string, args ...string) ([]byte, error) {
	// No hook of the developer's configuration runs in the private store.
	full := append([]string{"--git-dir=" + e.store, "-c", "core.hooksPath=" + os.DevNull}, args...)
	return e.git(ctx, input, env, full...)
}

// Compute runs the forecast of in, reusing every merge and pair already simulated on the same commits.
func (e *Engine) Compute(ctx context.Context, in Input) (Result, error) {
	if err := checkInput(in); err != nil {
		return Result{}, err
	}
	e.run.Lock()
	defer e.run.Unlock()
	if err := e.ensureStore(ctx, in.Dir); err != nil {
		return Result{}, err
	}
	result := Result{BaseOid: in.BaseOid, Method: in.Method, Approximate: in.Method == MethodRebase, Rows: []Row{}}
	present, fetched, err := e.ensureCommits(ctx, in)
	if err != nil {
		return Result{}, err
	}
	result.Stats.Fetched = fetched
	e.resetFor(in.BaseOid)
	if err := e.mergeOntoBase(ctx, in, present, &result.Stats); err != nil {
		e.resetFor("")
		return Result{}, err
	}
	// A merge result the store's housekeeping dropped fails the merges: the cache is dropped with it.
	if err := e.mergePairs(ctx, in, present, &result.Stats); err != nil {
		e.resetFor("")
		return Result{}, err
	}
	result.Rows = e.rowsOf(in, present)
	stacked := e.stackedOf(ctx, in, present)
	for i := range result.Rows {
		result.Rows[i].Stacked = stacked[result.Rows[i].Number]
	}
	e.prune(in)
	// Housekeeping of the private store only: the merge results' loose objects are packed and old ones dropped.
	_, _ = e.storeGit(ctx, nil, nil, "gc", "--auto", "--quiet")
	return result, nil
}

// ensureStore creates the private bare store and points its alternates at the project's object store.
func (e *Engine) ensureStore(ctx context.Context, dir string) error {
	if _, err := os.Stat(filepath.Join(e.store, "HEAD")); err != nil {
		if err := os.MkdirAll(filepath.Dir(e.store), 0700); err != nil {
			return err
		}
		if _, err := e.git(ctx, nil, nil, "init", "--bare", "--quiet", e.store); err != nil {
			return err
		}
	}
	out, err := e.git(ctx, nil, nil, "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return fmt.Errorf("the project is not a git repository: %w", err)
	}
	objects := filepath.Join(strings.TrimSpace(string(out)), "objects")
	file := filepath.Join(e.store, "objects", "info", "alternates")
	if current, err := os.ReadFile(file); err == nil && strings.TrimSpace(string(current)) == objects {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	return os.WriteFile(file, []byte(objects+"\n"), 0600)
}

// missingCommits lists the oids the store (with the project's objects) cannot read as commits.
func (e *Engine) missingCommits(ctx context.Context, oids []string) (map[string]bool, error) {
	var input strings.Builder
	for _, oid := range oids {
		input.WriteString(oid + "\n")
	}
	out, err := e.storeGit(ctx, []byte(input.String()), nil, "cat-file", "--batch-check")
	if err != nil {
		return nil, err
	}
	missing := map[string]bool{}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	for i, oid := range oids {
		if i >= len(lines) {
			missing[oid] = true
			continue
		}
		fields := strings.Fields(lines[i])
		if len(fields) < 2 || fields[0] != oid || fields[1] != "commit" {
			missing[oid] = true
		}
	}
	return missing, nil
}

// ensureCommits fetches from origin the branches whose commit is missing, into the private store's refs/forecast/.
// It answers the PR heads now present; the base must be.
func (e *Engine) ensureCommits(ctx context.Context, in Input) (map[string]bool, int, error) {
	oids := []string{in.BaseOid}
	for _, pr := range in.Prs {
		oids = append(oids, pr.HeadOid)
	}
	missing, err := e.missingCommits(ctx, oids)
	if err != nil {
		return nil, 0, err
	}
	fetched := 0
	if len(missing) > 0 {
		var refspecs []string
		if missing[in.BaseOid] {
			refspecs = append(refspecs, "+refs/heads/"+in.Base+":refs/forecast/heads/"+in.Base)
		}
		for _, pr := range in.Prs {
			if missing[pr.HeadOid] {
				refspecs = append(refspecs, "+refs/heads/"+pr.Branch+":refs/forecast/heads/"+pr.Branch)
			}
		}
		e.fetch(ctx, in.Dir, refspecs)
		again, err := e.missingCommits(ctx, oids)
		if err != nil {
			return nil, 0, err
		}
		fetched = len(missing) - len(again)
		missing = again
	}
	if missing[in.BaseOid] {
		return nil, fetched, ErrBaseMissing
	}
	present := map[string]bool{in.BaseOid: true}
	for _, pr := range in.Prs {
		if !missing[pr.HeadOid] {
			present[pr.HeadOid] = true
		}
	}
	return present, fetched, nil
}

// fetch reads branches from the project's origin into the private store. A branch gone from origin is not an error:
// its PR is reported missing.
func (e *Engine) fetch(ctx context.Context, dir string, refspecs []string) {
	out, err := e.git(ctx, nil, nil, "-C", dir, "remote", "get-url", "origin")
	if err != nil {
		return
	}
	url := strings.TrimSpace(string(out))
	if url == "" || strings.HasPrefix(url, "-") {
		return
	}
	env := []string{"GIT_TERMINAL_PROMPT=0"}
	args := append([]string{"fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", url}, refspecs...)
	if _, err := e.storeGit(ctx, nil, env, args...); err == nil {
		return
	}
	// One branch gone makes the whole fetch fail: each is tried alone then.
	for _, refspec := range refspecs {
		_, _ = e.storeGit(ctx, nil, env, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", url, refspec)
	}
}

// resetFor drops the cache when the base moved: every merge depends on it.
func (e *Engine) resetFor(baseOid string) {
	e.lock.Lock()
	defer e.lock.Unlock()
	if e.base == baseOid {
		return
	}
	e.base = baseOid
	e.merges = map[string]mergeResult{}
	e.commits = map[string]string{}
	e.pairs = map[string]mergeResult{}
	e.landed = map[string]map[string]bool{}
}

func (e *Engine) cachedLanded(head string) (map[string]bool, bool) {
	e.lock.Lock()
	defer e.lock.Unlock()
	r, ok := e.landed[head]
	return r, ok
}

func (e *Engine) keepLanded(head string, r map[string]bool) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.landed[head] = r
}

func (e *Engine) cachedMerge(head string) (mergeResult, bool) {
	e.lock.Lock()
	defer e.lock.Unlock()
	r, ok := e.merges[head]
	return r, ok
}

func (e *Engine) keepMerge(head string, r mergeResult) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.merges[head] = r
}

func (e *Engine) cachedCommit(key string) (string, bool) {
	e.lock.Lock()
	defer e.lock.Unlock()
	c, ok := e.commits[key]
	return c, ok
}

func (e *Engine) keepCommit(key string, commit string) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.commits[key] = commit
}

func (e *Engine) cachedPair(key string) (mergeResult, bool) {
	e.lock.Lock()
	defer e.lock.Unlock()
	r, ok := e.pairs[key]
	return r, ok
}

func (e *Engine) keepPair(key string, r mergeResult) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.pairs[key] = r
}

func pairKey(method string, a string, b string) string {
	return method + ":" + a + ":" + b
}

func commitKey(method string, a string) string {
	return method + ":" + a
}

// mergeTree runs every merge of lines ("<commit> <commit>") in one git merge-tree process, in memory.
func (e *Engine) mergeTree(ctx context.Context, lines [][2]string) ([]mergeResult, error) {
	if len(lines) == 0 {
		return nil, nil
	}
	var input strings.Builder
	for _, l := range lines {
		input.WriteString(l[0] + " " + l[1] + "\n")
	}
	out, err := e.storeGit(ctx, []byte(input.String()), nil, "merge-tree", "--stdin", "-z", "--name-only", "--no-messages")
	if err != nil {
		return nil, err
	}
	return parseMergeTree(out, len(lines))
}

// parseMergeTree reads merge-tree --stdin -z --name-only --no-messages: per merge, its status (1 clean, 0 conflicts),
// the result tree, the conflicting paths, then an empty field.
func parseMergeTree(out []byte, count int) ([]mergeResult, error) {
	fields := strings.Split(string(out), "\x00")
	rtn := make([]mergeResult, 0, count)
	i := 0
	for len(rtn) < count {
		if i+1 >= len(fields) {
			return nil, errors.New("git merge-tree answered fewer merges than asked")
		}
		status, tree := fields[i], fields[i+1]
		if (status != "0" && status != "1") || !ValidOid(tree) {
			return nil, errors.New("git merge-tree answered something unreadable")
		}
		i += 2
		r := mergeResult{clean: status == "1", tree: tree}
		seen := map[string]bool{}
		for i < len(fields) && fields[i] != "" {
			if !seen[fields[i]] {
				seen[fields[i]] = true
				r.paths = append(r.paths, fields[i])
			}
			i++
		}
		i++
		sort.Strings(r.paths)
		rtn = append(rtn, r)
	}
	return rtn, nil
}

// mergeOntoBase simulates every present PR merged onto the base: the ready ones' results are the bases of the pairs,
// and a PR already in conflict with the base is not counted as impacted.
func (e *Engine) mergeOntoBase(ctx context.Context, in Input, present map[string]bool, stats *Stats) error {
	var lines [][2]string
	var heads []string
	for _, pr := range in.Prs {
		if !present[pr.HeadOid] {
			continue
		}
		if _, ok := e.cachedMerge(pr.HeadOid); ok {
			continue
		}
		lines = append(lines, [2]string{in.BaseOid, pr.HeadOid})
		heads = append(heads, pr.HeadOid)
	}
	results, err := e.mergeTree(ctx, lines)
	if err != nil {
		return err
	}
	for i, r := range results {
		e.keepMerge(heads[i], r)
	}
	stats.Merges = len(results)
	for _, pr := range in.Prs {
		if !pr.Ready || !present[pr.HeadOid] {
			continue
		}
		merged, _ := e.cachedMerge(pr.HeadOid)
		if !merged.clean {
			continue
		}
		key := commitKey(in.Method, pr.HeadOid)
		if _, ok := e.cachedCommit(key); ok {
			continue
		}
		commit, err := e.resultCommit(ctx, in, pr.HeadOid, merged.tree)
		if err != nil {
			return err
		}
		e.keepCommit(key, commit)
	}
	return nil
}

// resultCommit writes the base after the merge as a commit of the private store: a merge commit has the base and the
// PR as parents; a squash, and a rebase as approximated, a single parent, the base.
func (e *Engine) resultCommit(ctx context.Context, in Input, head string, tree string) (string, error) {
	// A signing configured by the developer would ask for a key: these commits never leave the private store.
	args := []string{"commit-tree", "--no-gpg-sign", tree, "-p", in.BaseOid}
	if in.Method == MethodMerge {
		args = append(args, "-p", head)
	}
	args = append(args, "-m", "forecast")
	env := []string{
		"GIT_AUTHOR_NAME=" + resultName, "GIT_AUTHOR_EMAIL=" + resultEmail, "GIT_AUTHOR_DATE=" + resultDate,
		"GIT_COMMITTER_NAME=" + resultName, "GIT_COMMITTER_EMAIL=" + resultEmail, "GIT_COMMITTER_DATE=" + resultDate,
	}
	out, err := e.storeGit(ctx, nil, env, args...)
	if err != nil {
		return "", err
	}
	commit := strings.TrimSpace(string(out))
	if !ValidOid(commit) {
		return "", errors.New("git commit-tree answered something unreadable")
	}
	return commit, nil
}

// cleanOnBase: the PR is present and merges cleanly onto the base.
func (e *Engine) cleanOnBase(pr Pr, present map[string]bool) bool {
	if !present[pr.HeadOid] {
		return false
	}
	merged, ok := e.cachedMerge(pr.HeadOid)
	return ok && merged.clean
}

// mergePairs simulates every other PR B on top of each ready PR A's merge, unless the cache has the pair.
func (e *Engine) mergePairs(ctx context.Context, in Input, present map[string]bool, stats *Stats) error {
	var lines [][2]string
	var keys []string
	for _, a := range in.Prs {
		if !a.Ready || !e.cleanOnBase(a, present) {
			continue
		}
		commit, _ := e.cachedCommit(commitKey(in.Method, a.HeadOid))
		for _, b := range in.Prs {
			if b.Number == a.Number || !e.cleanOnBase(b, present) {
				continue
			}
			key := pairKey(in.Method, a.HeadOid, b.HeadOid)
			if _, ok := e.cachedPair(key); ok {
				stats.Reused++
				continue
			}
			lines = append(lines, [2]string{commit, b.HeadOid})
			keys = append(keys, key)
		}
	}
	results, err := e.mergeTree(ctx, lines)
	if err != nil {
		return err
	}
	for i, r := range results {
		e.keepPair(keys[i], mergeResult{clean: r.clean, paths: r.paths})
	}
	stats.Pairs = len(results)
	return nil
}

func capPaths(paths []string) []string {
	if len(paths) > MaxPaths {
		return append([]string{}, paths[:MaxPaths]...)
	}
	return append([]string{}, paths...)
}

func (e *Engine) rowsOf(in Input, present map[string]bool) []Row {
	rows := []Row{}
	for _, a := range in.Prs {
		row := Row{Number: a.Number, HeadOid: a.HeadOid, State: RowSimulated, Impacts: []Impact{}}
		merged, ok := e.cachedMerge(a.HeadOid)
		switch {
		case !present[a.HeadOid] || !ok:
			row.State = RowMissing
		case !merged.clean:
			row.State = RowConflictsBase
			row.BasePaths = capPaths(merged.paths)
		case a.Ready:
			for _, b := range in.Prs {
				if b.Number == a.Number {
					continue
				}
				pair, ok := e.cachedPair(pairKey(in.Method, a.HeadOid, b.HeadOid))
				if !ok || pair.clean {
					continue
				}
				row.Impacts = append(row.Impacts, Impact{Number: b.Number, HeadOid: b.HeadOid, Paths: capPaths(pair.paths), PathCount: len(pair.paths)})
			}
			sort.Slice(row.Impacts, func(i, j int) bool { return row.Impacts[i].Number < row.Impacts[j].Number })
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Number < rows[j].Number })
	return rows
}

// stackedOf finds, for each PR, the other PRs its branch is built on (#2946): their head is one of the commits its head
// has and the base lacks. One rev-list per PR head, in the private store.
func (e *Engine) stackedOf(ctx context.Context, in Input, present map[string]bool) map[int][]int {
	// Two PRs are stacked when they share commits the base lacks, not only when one's current head is in the other: a
	// base PR amended or rebased after the other branched from it keeps its older commits in the other's history only.
	own := map[int]map[string]bool{}
	chains := map[int][]string{}
	heads := map[int]string{}
	for _, pr := range in.Prs {
		if !present[pr.HeadOid] || pr.HeadOid == in.BaseOid {
			continue
		}
		out, err := e.storeGit(ctx, nil, nil, "rev-list", "--reverse", "--topo-order", pr.HeadOid, "^"+in.BaseOid, "--")
		if err != nil {
			// The order then knows nothing of this PR's stack, as before; the conflicts it found still hold.
			continue
		}
		chain := strings.Fields(string(out))
		set := map[string]bool{}
		for _, oid := range chain {
			set[oid] = true
		}
		if len(set) > 0 {
			own[pr.Number], chains[pr.Number], heads[pr.Number] = set, chain, pr.HeadOid
		}
	}
	// A commit whose work reached the base through a squash or a rebase merge of an earlier PR is part of the base
	// (#2953): two PRs that both grew from a squash-merged one share its commits, which say nothing of the two. Identity
	// by content: only the PRs that share commits are read, once per head.
	for number := range sharingPrs(own) {
		landed, ok := e.cachedLanded(heads[number])
		if !ok {
			landed = e.landedOf(ctx, in.BaseOid, heads[number], chains[number])
			e.keepLanded(heads[number], landed)
		}
		for oid := range landed {
			delete(own[number], oid)
		}
	}
	var numbers []int
	for number, set := range own {
		if len(set) > 0 {
			numbers = append(numbers, number)
		}
	}
	sort.Ints(numbers)
	rtn := map[int][]int{}
	for _, b := range numbers {
		for _, a := range numbers {
			if a == b {
				continue
			}
			shared := sharedCommits(own[b], own[a])
			extra := len(own[a]) - len(shared)
			if len(shared) == 0 || extra > len(own[b])-len(shared) || extra > 0 && ownedByAnother(shared, own, a, b) {
				continue
			}
			rtn[b] = append(rtn[b], a)
		}
		sort.Ints(rtn[b])
	}
	return rtn
}

// B is built on A when all of A is in B, or, A amended or rebased since, when they share commits and A adds no more to
// them than B: the shared commits sit under both, and the PR that adds the least is the one the other grew from. Two
// that add as much name each other, and the order leaves them free. Commits shared only because both grew from a third
// PR say nothing of these two (siblings on one base).
func sharedCommits(top map[string]bool, under map[string]bool) map[string]bool {
	rtn := map[string]bool{}
	for oid := range under {
		if top[oid] {
			rtn[oid] = true
		}
	}
	return rtn
}

// sharingPrs: the PRs that share at least one commit with another PR, the only ones whose stack can be misread.
func sharingPrs(own map[int]map[string]bool) map[int]bool {
	seen := map[string]int{}
	rtn := map[int]bool{}
	for number, set := range own {
		for oid := range set {
			if other, ok := seen[oid]; ok && other != number {
				rtn[number], rtn[other] = true, true
				continue
			}
			seen[oid] = number
		}
	}
	return rtn
}

// landedOf: the commits of a PR's chain (oldest first, not in the base) whose work the base already holds, by patch
// identity (#2953). A rebase merge or a cherry-pick gives each commit's own patch; a squash merge gives one patch for a
// run of commits, matched by the diff from the run's start to its end. Nil when nothing matches or git cannot say: the
// commit ids then decide, as before.
func (e *Engine) landedOf(ctx context.Context, base string, head string, chain []string) map[string]bool {
	if len(chain) == 0 || len(chain) > maxLandedCommits {
		return nil
	}
	out, err := e.storeGit(ctx, nil, nil, "merge-base", base, head)
	if err != nil {
		return nil
	}
	anchor := strings.TrimSpace(string(out))
	baseIds := map[string]bool{}
	for _, id := range e.patchIds(ctx, e.logPatches(ctx, base, head)) {
		baseIds[id] = true
	}
	if len(baseIds) == 0 {
		return nil
	}
	rtn := map[string]bool{}
	for oid, id := range e.patchIds(ctx, e.logPatches(ctx, head, base)) {
		if baseIds[id] {
			rtn[oid] = true
		}
	}
	// The longest run from the anchor whose whole diff is a base commit's, then the next run from its end.
	for start := 0; start < len(chain); {
		var input bytes.Buffer
		for _, oid := range chain[start:] {
			diff, err := e.storeGit(ctx, nil, nil, "diff", "--no-color", "--no-ext-diff", "--no-renames", "--no-textconv", anchor, oid, "--")
			if err != nil {
				return rtn
			}
			input.WriteString("commit " + oid + "\n")
			input.Write(diff)
		}
		ends := e.patchIds(ctx, input.Bytes())
		end := -1
		for i := len(chain) - 1; i >= start; i-- {
			if id, ok := ends[chain[i]]; ok && baseIds[id] {
				end = i
				break
			}
		}
		if end < 0 {
			break
		}
		for _, oid := range chain[start : end+1] {
			rtn[oid] = true
		}
		anchor, start = chain[end], end+1
	}
	return rtn
}

// logPatches: the patches of the commits from the first range end not in the second, merges left out, newest first and
// bounded: the base's commits since a branch forked, or a branch's own.
func (e *Engine) logPatches(ctx context.Context, from string, not string) []byte {
	out, err := e.storeGit(ctx, nil, nil, "log", "-p", "--no-merges", "--no-color", "--no-ext-diff", "--no-renames", "--no-textconv",
		"--format=commit %H", fmt.Sprintf("--max-count=%d", maxBaseCommits), from, "^"+not, "--")
	if err != nil {
		return nil
	}
	return out
}

// patchIds runs git patch-id over patches that each start with "commit <oid>": by commit, its stable patch id.
func (e *Engine) patchIds(ctx context.Context, patches []byte) map[string]string {
	if len(bytes.TrimSpace(patches)) == 0 {
		return nil
	}
	out, err := e.storeGit(ctx, patches, nil, "patch-id", "--stable")
	if err != nil {
		return nil
	}
	rtn := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		if fields := strings.Fields(line); len(fields) == 2 {
			rtn[fields[1]] = fields[0]
		}
	}
	return rtn
}

func ownedByAnother(shared map[string]bool, own map[int]map[string]bool, a int, b int) bool {
	for n, set := range own {
		if n == a || n == b {
			continue
		}
		all := true
		for oid := range shared {
			if !set[oid] {
				all = false
				break
			}
		}
		if all {
			return true
		}
	}
	return false
}

// prune keeps in the cache only the heads still listed.
func (e *Engine) prune(in Input) {
	heads := map[string]bool{}
	for _, pr := range in.Prs {
		heads[pr.HeadOid] = true
	}
	e.lock.Lock()
	defer e.lock.Unlock()
	for head := range e.merges {
		if !heads[head] {
			delete(e.merges, head)
		}
	}
	for head := range e.landed {
		if !heads[head] {
			delete(e.landed, head)
		}
	}
	for key := range e.commits {
		if parts := strings.Split(key, ":"); !heads[parts[len(parts)-1]] {
			delete(e.commits, key)
		}
	}
	for key := range e.pairs {
		parts := strings.Split(key, ":")
		if len(parts) != 3 || !heads[parts[1]] || !heads[parts[2]] {
			delete(e.pairs, key)
		}
	}
}
