// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
)

// #2844. The numbers a read costs are in the PR; these tests hold the rules behind them: a read after no change asks git
// only about the repository itself, a read after a change runs the calls of what changed, and what is kept never says
// anything a fresh read would not.

// repositoryCalls are the calls a read always makes: the ref listing, the worktrees and the remote's address. They look at
// the repository itself, which no commit names.
var repositoryCalls = map[string]int{"git for-each-ref": 1, "git worktree": 1, "git remote": 1}

func readBusy(t *testing.T, run Runner, dir string, memo *gitMemo) (*GitSnapshot, string) {
	t.Helper()
	snap, err := collectGit(context.Background(), run, dir, false, memo)
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	return snap, string(data)
}

func expectCalls(t *testing.T, calls *gitCalls, want map[string]int) {
	t.Helper()
	if got := calls.kinds(); !reflect.DeepEqual(got, want) {
		t.Fatalf("git was asked %s, want %v", calls.describe(), want)
	}
}

func withCalls(base map[string]int, more map[string]int) map[string]int {
	rtn := map[string]int{}
	for key, n := range base {
		rtn[key] = n
	}
	for key, n := range more {
		rtn[key] += n
	}
	return rtn
}

func firstDifference(got string, want string) string {
	g, w := strings.Split(got, "\n"), strings.Split(want, "\n")
	for i := 0; i < len(g) && i < len(w); i++ {
		if g[i] != w[i] {
			return fmt.Sprintf("line %d: got %s, want %s", i+1, g[i], w[i])
		}
	}
	return fmt.Sprintf("%d lines, want %d", len(g), len(w))
}

// commitOn adds a commit to a branch without touching the checkout, and returns its id.
func commitOnRef(t *testing.T, dir string, ref string, subject string) string {
	t.Helper()
	tree := gitIn(t, dir, "rev-parse", ref+"^{tree}")
	sha := gitIn(t, dir, "commit-tree", tree, "-p", ref, "-m", subject)
	gitIn(t, dir, "update-ref", ref, sha)
	return sha
}

// The v1.0.0 code read this project's git and gave this snapshot (testdata/git_busy_snapshot.json, recorded before #2844).
func TestBusyProjectGitReadIsTheRecordedOne(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepo(t)
	snap, err := CollectGit(context.Background(), plainRunner, repo.dir, false)
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	data = append(data, '\n')
	if *updateBusySnapshot {
		if err := os.WriteFile(busySnapshotPath(), data, 0644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(busySnapshotPath())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, want) {
		t.Fatalf("the snapshot differs from the recorded one, %s", firstDifference(string(data), string(want)))
	}
}

func TestBusyProjectSecondReadAsksGitOnlyAboutTheRepository(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepo(t)
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	memo := makeGitMemo()
	_, first := readBusy(t, run, repo.dir, memo)
	t.Logf("first read, %s", calls.describe())
	cold := calls.total()
	calls.reset()
	_, second := readBusy(t, run, repo.dir, memo)
	t.Logf("second read, %s", calls.describe())
	expectCalls(t, calls, repositoryCalls)
	if second != first {
		t.Fatalf("a read after no change says something else: %s", firstDifference(second, first))
	}
	if cold < 100 {
		t.Fatalf("the first read made %d calls: the fixture no longer has the shape of the audit's project", cold)
	}
}

// The same count, by the program counter MoltenTerm's own spawns go through (spawns.Count, #2354).
func TestBusyProjectSpawnsAreCountedByTheSpawnCounter(t *testing.T) {
	serialTest(t)
	repo := makeBusyRepo(t)
	memo := makeGitMemo()
	spawned := func() int64 { return spawns.Snapshot().Counts["git"] }
	before := spawned()
	readBusy(t, ExecRunner, repo.dir, memo)
	cold := spawned() - before
	// The counter is the process's: the least of a few reads is the one no other test's git got into.
	warm := int64(-1)
	for range 3 {
		before = spawned()
		readBusy(t, ExecRunner, repo.dir, memo)
		if spawn := spawned() - before; warm < 0 || spawn < warm {
			warm = spawn
		}
	}
	t.Logf("git spawns: %d for the first read, %d for a read after no change", cold, warm)
	if warm != 3 || cold <= warm {
		t.Fatalf("git spawns: %d for the first read, %d for a read after no change, want 3", cold, warm)
	}
}

func TestBusyProjectOneCommitRunsOnlyThatBranchesCalls(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: busyFeatures})
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	memo := makeGitMemo()
	_, before := readBusy(t, run, repo.dir, memo)
	readBusy(t, run, repo.dir, memo)

	branch := "feature/30-work-30"
	sha := commitOnRef(t, repo.dir, "refs/heads/"+branch, "feat(#30): one more")
	calls.reset()
	snap, after := readBusy(t, run, repo.dir, memo)
	t.Logf("after one commit, %s", calls.describe())
	expectCalls(t, calls, withCalls(repositoryCalls, map[string]int{"git merge-base": 1, "git log": 1}))
	if got := calls.matching("merge-base", "refs/heads/"+branch); len(got) != 1 {
		t.Fatalf("the merge base of another branch was asked: %v", calls.runs)
	}
	if got := calls.matching("log", "refs/heads/"+branch); len(got) != 1 {
		t.Fatalf("the log of another branch was asked: %v", calls.runs)
	}
	var found *Branch
	for i := range snap.Branches {
		if snap.Branches[i].Name == branch {
			found = &snap.Branches[i]
		}
	}
	if found == nil || found.Sha != sha || len(found.Commits) == 0 || found.Commits[0].Subject != "feat(#30): one more" {
		t.Fatalf("the branch's new commit is not in the read: %+v", found)
	}
	if after == before {
		t.Fatal("the snapshot did not change with the commit")
	}
	_, fresh := readBusy(t, plainRunner, repo.dir, nil)
	if after != fresh {
		t.Fatalf("what is kept differs from a fresh read: %s", firstDifference(after, fresh))
	}
}

// An agent tool's branch without a worktree is kept for its own commits; that check looks at every ref, so it is the one
// call that a change of any other branch makes again.
func TestAgentBranchChecksRunAgainOnlyWhenARefMoves(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 12, agents: true})
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	memo := makeGitMemo()
	readBusy(t, run, repo.dir, memo)
	calls.reset()
	readBusy(t, run, repo.dir, memo)
	expectCalls(t, calls, repositoryCalls)

	commitOnRef(t, repo.dir, "refs/heads/feature/5-work-5", "feat(#5): more")
	calls.reset()
	_, after := readBusy(t, run, repo.dir, memo)
	expectCalls(t, calls, withCalls(repositoryCalls, map[string]int{"git merge-base": 1, "git log": 1, "git rev-list": 2}))
	_, fresh := readBusy(t, plainRunner, repo.dir, nil)
	if after != fresh {
		t.Fatalf("what is kept differs from a fresh read: %s", firstDifference(after, fresh))
	}
}

// Notes the checkout lacks are read from the tags' trees once, in one call, and a new tag costs one more.
func TestBusyProjectReadsTagNotesOncePerTag(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 6})
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	memo := makeGitMemo()
	snap, _ := readBusy(t, run, repo.dir, memo)
	if got := calls.kinds()["git cat-file"]; got != 1 || calls.kinds()["git show"] != 0 {
		t.Fatalf("the notes were not read in one batch: %s", calls.describe())
	}
	notes := map[string]string{}
	for _, tag := range snap.Tags {
		notes[tag.Name] = tag.Notes
	}
	// v1.4.0 and v1.3.0-1 are in the newest six, their files left the checkout and the tags hold them.
	if notes["v1.4.0"] != "Notes of v1.4.0\n" || notes["v1.3.0-1"] != "Notes of v1.3.0-1\n" || notes["v1.2.0"] != "" {
		t.Fatalf("notes: %v", notes)
	}

	gitIn(t, repo.dir, "tag", "v1.6.0", "develop")
	calls.reset()
	readBusy(t, run, repo.dir, memo)
	if calls.kinds()["git cat-file"] != 1 || calls.kinds()["git show"] != 0 {
		t.Fatalf("a new tag costs one batch: %s", calls.describe())
	}
	calls.reset()
	readBusy(t, run, repo.dir, memo)
	expectCalls(t, calls, repositoryCalls)
}

// A runner that does not take the questions on its input (or git failing the batch) still gets every note, one `git show`
// each.
func TestBusyProjectReadsTagNotesOneByOneWhenTheBatchGivesNothing(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 6})
	_, want := readBusy(t, plainRunner, repo.dir, nil)
	calls := &gitCalls{}
	deaf := func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if len(args) > 0 && args[0] == "cat-file" {
			return nil, nil
		}
		return plainRunner(ctx, dir, name, args...)
	}
	_, got := readBusy(t, calls.runner(deaf), repo.dir, nil)
	if got != want {
		t.Fatalf("the notes differ: %s", firstDifference(got, want))
	}
	if calls.kinds()["git show"] == 0 {
		t.Fatalf("no note was read one by one: %s", calls.describe())
	}
}

func TestParseCatFiles(t *testing.T) {
	t.Parallel()
	specs := []string{"refs/tags/a:n.md", "refs/tags/b:n.md", "refs/tags/c:n.md"}
	good := "1111 blob 5\nhello\n" + specs[1] + " missing\n2222 blob 0\n\n"
	texts, ok := parseCatFiles([]byte(good), specs)
	if !ok || !reflect.DeepEqual(texts, []string{"hello", "", ""}) {
		t.Fatalf("parsed %q, %v", texts, ok)
	}
	// A line feed inside the content is content.
	texts, ok = parseCatFiles([]byte("1111 blob 6\na\nb\r\nc\n"+specs[1]+" missing\n"+specs[2]+" missing\n"), specs)
	if !ok || texts[0] != "a\nb\r\nc" {
		t.Fatalf("parsed %q, %v", texts, ok)
	}
	for name, out := range map[string]string{
		"empty":         "",
		"short":         "1111 blob 5\nhel",
		"not a blob":    "1111 tree 5\nhello\n",
		"no size":       "1111 blob\n",
		"bad size":      "1111 blob x\nhello\n",
		"ambiguous":     specs[0] + " ambiguous\n",
		"extra content": good + "more\n",
		"missing end":   "1111 blob 5\nhelloX",
	} {
		if texts, ok := parseCatFiles([]byte(out), specs); ok {
			t.Errorf("%s was accepted: %q", name, texts)
		}
	}
}

// The ref listing sorts as `git for-each-ref --sort=` does, ties included (the fixture's tags and branches share dates).
func TestRefListingSortsAsGitDoes(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepo(t)
	g := &gitReader{ctx: context.Background(), run: plainRunner, dir: repo.dir}
	out, err := g.out("for-each-ref", refListingFormat, "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		t.Fatal(err)
	}
	listing := parseRefListing(out)
	names := func(refs []*listedRef) string {
		var rtn []string
		for _, ref := range refs {
			rtn = append(rtn, ref.name)
		}
		return strings.Join(rtn, "\n")
	}
	if want := gitIn(t, repo.dir, "for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads"); names(listing.heads) != want {
		t.Fatalf("branches:\n%s\nwant:\n%s", names(listing.heads), want)
	}
	if want := gitIn(t, repo.dir, "for-each-ref", "--sort=-creatordate", "--format=%(refname)", "refs/tags"); names(listing.tags) != want {
		t.Fatalf("tags:\n%s\nwant:\n%s", names(listing.tags), want)
	}
	if listing.current != "develop" {
		t.Fatalf("the checked-out branch: %q", listing.current)
	}
	if ref := listing.byName["refs/remotes/origin/HEAD"]; ref == nil || ref.symref != "refs/remotes/origin/develop" {
		t.Fatalf("origin/HEAD: %+v", ref)
	}
}

// Branch detection reads the listing: a project with an origin and a remote HEAD asks git nothing else, and one without
// them asks about origin/HEAD once, until a remote branch changes.
func TestBranchDetectionAsksTheListing(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepo(t)
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	snap, _ := readBusy(t, run, repo.dir, nil)
	if snap.Trunk != "develop" || snap.TrunkFrom != molten.BranchFromOriginHead || snap.Release != "main" || snap.Current != "develop" {
		t.Fatalf("branches: %+v", snap)
	}
	if kinds := calls.kinds(); kinds["git rev-parse"] != 0 || kinds["git symbolic-ref"] != 0 {
		t.Fatalf("the listing says what rev-parse and symbolic-ref were asked: %s", calls.describe())
	}

	flow := makeGitFlowRepo(t)
	memo := makeGitMemo()
	calls.reset()
	readBusy(t, run, flow, memo)
	if got := calls.kinds()["git symbolic-ref"]; got != 1 {
		t.Fatalf("a project without origin/HEAD asks for it once: %s", calls.describe())
	}
	calls.reset()
	readBusy(t, run, flow, memo)
	expectCalls(t, calls, repositoryCalls)
}

func TestCollectGitWithoutACheckedOutBranch(t *testing.T) {
	t.Parallel()
	dir := makeGitFlowRepo(t)
	gitRun(t, dir, "checkout", "-q", "--detach")
	snap, err := CollectGit(context.Background(), plainRunner, dir, false)
	if err != nil || snap.Current != "" || snap.Trunk != "develop" {
		t.Fatalf("a detached head has no current branch: %+v %v", snap, err)
	}
	empty := t.TempDir()
	gitRun(t, empty, "init", "-q", "-b", "main")
	snap, err = CollectGit(context.Background(), plainRunner, empty, false)
	if err != nil || snap.Current != "main" || snap.Trunk != "main" || len(snap.Branches) != 0 {
		t.Fatalf("a repository without a commit is on its unborn branch: %+v %v", snap, err)
	}
}

// What is kept never differs from a fresh read, whatever happened to the repository in between.
func TestKeptAnswersNeverDifferFromAFreshRead(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 8, agents: true})
	dir := repo.dir
	memo := makeGitMemo()
	_, last := readBusy(t, plainRunner, dir, memo)
	trunkTip := func() string { return gitIn(t, dir, "rev-parse", "refs/remotes/origin/develop") }
	steps := []struct {
		name   string
		change bool
		do     func()
	}{
		{"nothing", false, func() {}},
		{"a commit on a branch", true, func() { commitOnRef(t, dir, "refs/heads/feature/4-work-4", "feat(#4): more") }},
		{"a new branch", true, func() { gitIn(t, dir, "branch", "feature/99-new", "origin/develop") }},
		{"a deleted branch", true, func() { gitIn(t, dir, "branch", "-D", "feature/3-work-3") }},
		{"a renamed branch", true, func() { gitIn(t, dir, "branch", "-m", "feature/5-work-5", "feature/5-renamed") }},
		{"a new tag", true, func() { gitIn(t, dir, "tag", "v1.6.0-1", "feature/6-work-6") }},
		{"a deleted tag", true, func() { gitIn(t, dir, "tag", "-d", "v1.0.0") }},
		{"a moved tag", true, func() { gitIn(t, dir, "tag", "-f", "v1.3.0-1", "feature/7-work-7") }},
		{"a commit on the trunk", true, func() {
			sha := commitOnRef(t, dir, "refs/heads/develop", "feat(#41): trunk 41")
			gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", sha)
		}},
		{"a merge on the trunk", true, func() {
			tree := gitIn(t, dir, "rev-parse", "refs/heads/develop^{tree}")
			sha := gitIn(t, dir, "commit-tree", tree, "-p", trunkTip(), "-p", "refs/heads/feature/6-work-6", "-m", "Merge feature 6")
			gitIn(t, dir, "update-ref", "refs/heads/develop", sha)
			gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", sha)
		}},
		{"the release branch moves", true, func() {
			gitIn(t, dir, "update-ref", "refs/heads/main", "refs/heads/develop")
			gitIn(t, dir, "update-ref", "refs/remotes/origin/main", "refs/heads/develop")
		}},
		{"a tag whose notes the checkout holds", true, func() {
			gitIn(t, dir, "tag", "v1.7.0", "develop")
			if err := os.MkdirAll(filepath.Join(dir, "releases"), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "releases", "v1.7.0.md"), []byte("From the checkout\n"), 0644); err != nil {
				t.Fatal(err)
			}
		}},
		{"a note edited in the checkout", true, func() {
			if err := os.WriteFile(filepath.Join(dir, "releases", "v1.7.0.md"), []byte("Edited\n"), 0644); err != nil {
				t.Fatal(err)
			}
		}},
		{"another branch checked out", true, func() { gitIn(t, dir, "checkout", "-q", "feature/8-work-8") }},
		{"a head with no branch", true, func() { gitIn(t, dir, "checkout", "-q", "--detach") }},
		{"a worktree on a branch", true, func() {
			gitIn(t, dir, "checkout", "-q", "develop")
			gitIn(t, dir, "worktree", "add", "-q", filepath.Join(t.TempDir(), "tree"), "feature/2-work-2")
		}},
		{"another tag prefix", true, func() {
			if err := os.MkdirAll(filepath.Join(dir, ".molten"), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, ".molten", "project.json"), []byte(`{"versions":{"tagprefix":"v1.5"}}`), 0644); err != nil {
				t.Fatal(err)
			}
		}},
		{"the same again", false, func() {}},
	}
	for _, step := range steps {
		step.do()
		_, kept := readBusy(t, plainRunner, dir, memo)
		_, fresh := readBusy(t, plainRunner, dir, nil)
		if kept != fresh {
			t.Fatalf("after %s, what is kept differs from a fresh read: %s", step.name, firstDifference(kept, fresh))
		}
		if changed := kept != last; changed != step.change {
			t.Fatalf("after %s, the snapshot changed: %v, want %v", step.name, changed, step.change)
		}
		last = kept
	}
}

// The memo keeps what the last read used and nothing older: a branch that is gone or moved leaves no answer behind.
func TestKeptAnswersAreOnlyWhatTheLastReadUsed(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 12})
	memo := makeGitMemo()
	readBusy(t, plainRunner, repo.dir, memo)
	logs, forks := len(memo.branchLogs.entries), len(memo.forks.entries)
	if logs < 12 || forks < 12 {
		t.Fatalf("the read kept %d logs and %d merge bases for 12 branches", logs, forks)
	}
	commitOnRef(t, repo.dir, "refs/heads/feature/6-work-6", "feat(#6): more")
	readBusy(t, plainRunner, repo.dir, memo)
	if len(memo.branchLogs.entries) != logs || len(memo.forks.entries) != forks {
		t.Fatalf("a moved branch leaves its old answers: %d logs, %d merge bases", len(memo.branchLogs.entries), len(memo.forks.entries))
	}
	for _, n := range []string{"1", "2", "3", "4", "5"} {
		gitIn(t, repo.dir, "branch", "-D", "feature/"+n+"-work-"+n)
	}
	readBusy(t, plainRunner, repo.dir, memo)
	if len(memo.branchLogs.entries) != logs-5 || len(memo.forks.entries) != forks-5 {
		t.Fatalf("a deleted branch keeps its answers: %d logs, %d merge bases, want %d and %d", len(memo.branchLogs.entries), len(memo.forks.entries), logs-5, forks-5)
	}
}

// A branch with no history in common with the trunk has no merge base: that answer is kept as well.
func TestBusyProjectKeepsTheAbsenceOfAMergeBase(t *testing.T) {
	t.Parallel()
	repo := makeBusyRepoWith(t, busyOptions{features: 4})
	snap, _ := readBusy(t, plainRunner, repo.dir, makeGitMemo())
	for _, b := range snap.Branches {
		if b.Name == "gh-pages" && b.Fork != nil {
			t.Fatalf("an orphan branch has no fork point: %+v", b.Fork)
		}
	}
	calls := &gitCalls{}
	run := calls.runner(plainRunner)
	memo := makeGitMemo()
	readBusy(t, run, repo.dir, memo)
	calls.reset()
	readBusy(t, run, repo.dir, memo)
	if got := calls.matching("merge-base"); len(got) != 0 {
		t.Fatalf("merge-base was asked again: %v", got)
	}
}

func TestExecRunnerGivesTheContextsInputToTheProgram(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	gitRun(t, dir, "init", "-q")
	out, err := ExecRunner(WithRunInput(context.Background(), []byte("hello\n")), dir, "git", "hash-object", "--stdin")
	if err != nil || strings.TrimSpace(string(out)) != "ce013625030ba8dba906f756967f9e9ca394464a" {
		t.Fatalf("hash-object: %q %v", out, err)
	}
	_, err = ExecRunner(context.Background(), dir, "git", "rev-parse", "--verify", "--quiet", "refs/heads/nothing")
	if exitStatus(err) != 1 {
		t.Fatalf("exit status of a failed program: %d (%v)", exitStatus(err), err)
	}
	if exitStatus(fmt.Errorf("no program")) != -1 || exitStatus(nil) != -1 {
		t.Fatal("only a program that ran and failed has an exit status")
	}
}
