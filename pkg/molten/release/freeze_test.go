// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// `molten release freeze` and `unfreeze` (FR-REL-006) run against a throwaway project whose origin is a bare repository
// in the test's temporary folder, with the same fake gh as the rest of the chain: no line, tag or milestone can reach a
// real remote. Nothing waits on a clock.

const oneOpenMilestone = `[{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":0}]`

// freezeShas are the commits of a freeze fixture: v1.0.0 is tagged on boot, and develop holds two tickets after it.
type freezeShas struct {
	boot, second, third string
}

// makeFreezeFixture is a project whose last public release is v1.0.0, whose develop has moved on with two tickets, and
// whose open milestone 1.1.0 holds both.
func makeFreezeFixture(t *testing.T) (*fixture, freezeShas) {
	t.Helper()
	f := makeFixture(t)
	var s freezeShas
	s.boot = pushTag(t, f, "v1.0.0", "HEAD")
	f.commitOnDevelop(t, "feat(#2): a second feature")
	s.second = f.originRef(t, "develop")
	f.commitOnDevelop(t, "fix(#3): a crash on start")
	s.third = f.originRef(t, "develop")
	f.gh.milestones = oneOpenMilestone
	f.gh.issuePages = map[int]string{1: `[{"number":2,"title":"A second feature"},{"number":3,"title":"A crash on start"}]`}
	return f, s
}

func pushTag(t *testing.T, f *fixture, tag string, ref string) string {
	t.Helper()
	sha := gitIn(t, f.checkout, "rev-parse", ref)
	gitIn(t, f.checkout, "tag", tag, sha)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "refs/tags/"+tag)
	return sha
}

// branchOnOrigin is where a branch points on origin, "" when origin has none.
func branchOnOrigin(t *testing.T, f *fixture, name string) string {
	t.Helper()
	return gitIn(t, f.origin, "for-each-ref", "--format=%(objectname)", "refs/heads/"+name)
}

func pushBranch(t *testing.T, f *fixture, sha string, name string) {
	t.Helper()
	gitIn(t, f.checkout, "push", "--quiet", "origin", sha+":refs/heads/"+name)
}

// checkoutState is everything a freeze must leave as it found it in the developer's checkout.
func checkoutState(t *testing.T, f *fixture) string {
	t.Helper()
	return strings.Join([]string{
		gitIn(t, f.checkout, "rev-parse", "HEAD"),
		gitIn(t, f.checkout, "symbolic-ref", "HEAD"),
		gitIn(t, f.checkout, "status", "--porcelain"),
		gitIn(t, f.checkout, "branch", "--list"),
	}, "\n")
}

// sideCommit is a commit origin holds on a branch of its own, which develop does not.
func sideCommit(t *testing.T, f *fixture) string {
	t.Helper()
	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "side", "origin/develop")
	writeFile(t, filepath.Join(f.checkout, "side.txt"), "side\n")
	gitIn(t, f.checkout, "add", "side.txt")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "feat(#8): work that is not on develop")
	sha := gitIn(t, f.checkout, "rev-parse", "HEAD")
	pushBranch(t, f, sha, "feature/8-side")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	gitIn(t, f.checkout, "branch", "--quiet", "-D", "side")
	return sha
}

type gitLog struct {
	lock  sync.Mutex
	lines []string
}

func (l *gitLog) add(line string) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.lines = append(l.lines, line)
}

func (l *gitLog) with(prefix string) []string {
	l.lock.Lock()
	defer l.lock.Unlock()
	var rtn []string
	for _, line := range l.lines {
		if strings.HasPrefix(line, prefix) {
			rtn = append(rtn, line)
		}
	}
	return rtn
}

// loggedEnv is the fixture's environment, noting every git command it runs, and answering what answer takes as its own.
func (f *fixture) loggedEnv(answer func(name string, args []string) ([]byte, error, bool)) (*Env, *gitLog) {
	e := f.env()
	log := &gitLog{}
	run := e.Run
	e.Run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "git" {
			log.add(strings.Join(args, " "))
		}
		if answer != nil {
			if out, err, ok := answer(name, args); ok {
				return out, err
			}
		}
		return run(ctx, dir, name, args...)
	}
	return e, log
}

func writeGoldManifest(t *testing.T, dir string, commit string) string {
	t.Helper()
	path := filepath.Join(dir, "gold", "manifest.json")
	writeFile(t, path, fmt.Sprintf(`{"productName":"Fixture","version":"1.1.0","buildId":1,"builtAt":"2026-12-01T10:00:00Z","commit":%q}`, commit))
	return path
}

// declareGold gives the fixture's pipeline a gold build whose manifest is at path.
func declareGold(t *testing.T, f *fixture, manifest string) {
	t.Helper()
	build := fmt.Sprintf(`"builds": [{"id": "gold", "kind": "gold", "run": "true", "manifest": %q}],
    "versions": {`, manifest)
	writeFile(t, filepath.Join(f.checkout, ".molten", "project.json"), strings.Replace(fixtureProject, `"versions": {`, build, 1))
}

func TestFreezeCutsTheLineAtTheTrunkHead(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	develop, main := f.originRef(t, "develop"), f.originRef(t, "main")
	before := checkoutState(t, f)
	e, git := f.loggedEnv(nil)

	mustRun(t, f, "freeze", e.Freeze(context.Background(), "1.1.0", FreezeOptions{}))

	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want origin's develop head %s", got, s.third)
	}
	if f.originRef(t, "develop") != develop || f.originRef(t, "main") != main {
		t.Fatalf("the freeze moved the trunk or the release branch")
	}
	if after := checkoutState(t, f); after != before {
		t.Fatalf("the checkout was touched:\n%s\n--- after ---\n%s", before, after)
	}
	pushes := git.with("push")
	// The freeze's record travels with the line in the same atomic push (the chain reads a line by it), and is forced
	// alone: a record left by a line that is gone must not stop a new freeze. The branch itself is never forced.
	if len(pushes) != 1 || pushes[0] != "push --quiet --atomic origin "+s.third+":refs/heads/rc-1.1.0 +"+s.third+":refs/molten/freeze/1.1.0" {
		t.Fatalf("the freeze pushed %v, want one atomic push of a new branch and the record of the freeze (no force on the branch, no deletion)", pushes)
	}
	if got := gitIn(t, f.origin, "rev-parse", "refs/molten/freeze/1.1.0"); got != s.third {
		t.Fatalf("the freeze's record is at %q, want the cut %s", got, s.third)
	}
	wantOutput(t, f,
		"Freezing 1.1.0 on its release line rc-1.1.0.",
		"Commit "+s.third[:7],
		"the head of origin's develop",
		"Holds 2 ticket(s) since v1.0.0:",
		"milestone 1.1.0: #3, #2",
		"Frozen: rc-1.1.0 is on origin at "+s.third[:7],
	)
	// Run again, the lock is free and the line is there.
	mustFail(t, f, "a second freeze", e.Freeze(context.Background(), "1.1.0", FreezeOptions{}), "already exists on origin")
}

func TestFreezeTakesTheGoldsCommit(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	declareGold(t, f, writeGoldManifest(t, f.base, s.second))
	e := f.env()

	mustRun(t, f, "freeze", e.Freeze(context.Background(), "1.1.0", FreezeOptions{}))

	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.second {
		t.Fatalf("rc-1.1.0 is at %q, want the gold's commit %s, not develop's head", got, s.second)
	}
	wantOutput(t, f, "the commit the installed gold was built from, read in its manifest", "Holds 1 ticket(s) since v1.0.0:", "milestone 1.1.0: #2")
}

// The gold's commit is the default only when it is a commit of origin's develop that holds something the last public
// release does not: otherwise the line is cut at develop's head, and the log says why.
func TestFreezeFallsBackToTheHeadWhenTheGoldIsNotUsable(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		// The gold's manifest commit, from the fixture's commits; "" writes no manifest.
		commit func(t *testing.T, f *fixture, s freezeShas) string
		why    string
	}{
		{"no manifest delivered", func(t *testing.T, f *fixture, s freezeShas) string { return "" }, "no commit of an installed gold is known"},
		{"a commit of another branch", func(t *testing.T, f *fixture, s freezeShas) string { return sideCommit(t, f) }, "is not on origin's develop"},
		{"a commit before the last public release", func(t *testing.T, f *fixture, s freezeShas) string { return s.boot }, "is not after v1.0.0, the last public release"},
		{"a commit this repository does not hold", func(t *testing.T, f *fixture, s freezeShas) string { return strings.Repeat("ab", 20) }, "is not in this repository"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f, s := makeFreezeFixture(t)
			manifest := filepath.Join(f.base, "gold", "manifest.json")
			if commit := tc.commit(t, f, s); commit != "" {
				manifest = writeGoldManifest(t, f.base, commit)
			}
			declareGold(t, f, manifest)
			mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
			if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
				t.Fatalf("rc-1.1.0 is at %q, want develop's head %s", got, s.third)
			}
			wantOutput(t, f, "the head of origin's develop", tc.why)
		})
	}
}

func TestFreezeAtACommit(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	mustRun(t, f, "freeze --at", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{At: s.second[:12]}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.second {
		t.Fatalf("rc-1.1.0 is at %q, want %s", got, s.second)
	}
	wantOutput(t, f, "--at, a commit of origin's develop")
}

func TestFreezeRefusesACommitThatIsNotOnTheTrunk(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	side := sideCommit(t, f)
	e := f.env()
	ctx := context.Background()
	mustFail(t, f, "--at a commit of another branch", e.Freeze(ctx, "1.1.0", FreezeOptions{At: side}), "is not on origin's develop")
	mustFail(t, f, "--at a branch name", e.Freeze(ctx, "1.1.0", FreezeOptions{At: "develop"}), "--at takes a commit id")
	mustFail(t, f, "--at an option", e.Freeze(ctx, "1.1.0", FreezeOptions{At: "--force"}), "--at takes a commit id")
	mustFail(t, f, "--at an unknown commit", e.Freeze(ctx, "1.1.0", FreezeOptions{At: strings.Repeat("cd", 20)}), "is not a commit this repository holds")
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("a refused freeze pushed rc-1.1.0 at %s", got)
	}
}

func TestFreezeRefusesWhatIsNotARelease(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	pushTag(t, f, "v1.1.0", s.second)
	e := f.env()
	ctx := context.Background()
	for _, tc := range []struct{ version, want string }{
		{"banana", "is not a public version (X.Y.Z)"},
		{"1.2.0-1", "is not a public version (X.Y.Z)"},
		{"v1.2.0", "is not a public version (X.Y.Z)"},
		{"1.2", "is not a public version (X.Y.Z)"},
		{"1.1.0", "v1.1.0 is already tagged on origin"},
		{"1.0.5", "v1.0.5 is not above the last public release, v1.1.0"},
	} {
		mustFail(t, f, "freeze "+tc.version, e.Freeze(ctx, tc.version, FreezeOptions{}), tc.want)
	}
	if heads := gitIn(t, f.origin, "for-each-ref", "--format=%(refname)", "refs/heads/rc-*"); heads != "" {
		t.Fatalf("a refused freeze pushed %s", heads)
	}
}

func TestFreezeRefusesWhenOriginCannotBeReached(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	gitIn(t, f.checkout, "remote", "set-url", "origin", filepath.Join(f.base, "no-such-origin.git"))
	mustFail(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}), "origin cannot be reached")
}

func TestFreezeRefusesALineThatExists(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	pushBranch(t, f, s.second, "rc-1.1.0")
	err := f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{})
	mustFail(t, f, "freeze", err, "the release line rc-1.1.0 already exists on origin, at "+s.second[:7])
	if !strings.Contains(err.Error(), "a second feature") {
		t.Fatalf("the refusal says where the line points, by its subject too: %v", err)
	}
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.second {
		t.Fatalf("the existing line moved to %s", got)
	}
}

// One open release line per project: a second freeze names the line that is open, and two lines found open at once
// are an error of their own.
func TestFreezeRefusesASecondOpenLine(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":0},{"number":13,"title":"1.2.0","html_url":"https://m/13","open_issues":0},{"number":14,"title":"1.3.0","html_url":"https://m/14","open_issues":0}]`
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "the first freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))

	err := e.Freeze(ctx, "1.2.0", FreezeOptions{})
	mustFail(t, f, "the second freeze", err, "the release line rc-1.1.0 (version 1.1.0) is open, at "+s.third[:7])
	mustFail(t, f, "the second freeze", err, "unfreeze 1.1.0")
	if got := branchOnOrigin(t, f, "rc-1.2.0"); got != "" {
		t.Fatalf("the refused freeze pushed rc-1.2.0 at %s", got)
	}

	pushBranch(t, f, s.second, "rc-1.2.0")
	mustFail(t, f, "a third freeze with two lines open", e.Freeze(ctx, "1.3.0", FreezeOptions{}), "2 release lines are open at once (rc-1.1.0, rc-1.2.0)")
}

func TestFreezeNeedsTheVersionsOpenMilestone(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	// A milestone of the line (v1) or of another version never stands in for the version's own.
	f.gh.milestones = `[{"number":3,"title":"v1","html_url":"https://m/3","open_issues":0},{"number":7,"title":"Later","html_url":"https://m/7","open_issues":0}]`
	e := f.env()
	ctx := context.Background()
	mustFail(t, f, "freeze without a milestone", e.Freeze(ctx, "1.1.0", FreezeOptions{}), "no open milestone is titled 1.1.0")
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("a refused freeze pushed rc-1.1.0 at %s", got)
	}

	f.out.Reset()
	mustRun(t, f, "freeze --no-milestone", e.Freeze(ctx, "1.1.0", FreezeOptions{NoMilestone: true}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want %s", got, s.third)
	}
	wantOutput(t, f, "--no-milestone: no milestone is read for 1.1.0")
}

// The open issues of the milestone block the freeze (the developer's decision of #2963, which the milestone rule
// writes in one place): the refusal names them and what to do with them, and --allow-open says in the log that it
// went on regardless.
func TestFreezeIsBlockedByTheMilestonesOpenIssues(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	f.gh.milestones = `[{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":2}]`
	e := f.env()
	ctx := context.Background()

	err := e.Freeze(ctx, "1.1.0", FreezeOptions{})
	mustFail(t, f, "freeze with open issues", err, "move, cancel or finish them before freezing it")
	mustFail(t, f, "freeze with open issues", err, "#41 An open bug")
	mustFail(t, f, "freeze with open issues", err, "--allow-open")
	if strings.Contains(err.Error(), "A pull request") {
		t.Fatalf("a pull request is not an open issue: %v", err)
	}
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("a blocked freeze pushed rc-1.1.0 at %s", got)
	}

	f.out.Reset()
	mustRun(t, f, "freeze --allow-open", e.Freeze(ctx, "1.1.0", FreezeOptions{AllowOpen: true}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want %s", got, s.third)
	}
	wantOutput(t, f, "Warning: --allow-open, so 1.1.0 is frozen with 1 open issue(s)", "#41 An open bug")
}

func TestOpenIssuesRefusalIsOneRule(t *testing.T) {
	t.Parallel()
	if err := (&Milestone{Title: "1.1.0"}).OpenIssuesRefusal("freezing it"); err != nil {
		t.Fatalf("a milestone without open issues refuses nothing: %v", err)
	}
	m := &Milestone{Title: "1.2.0", Issues: []MilestoneIssue{{Number: 41, Title: "An open bug"}, {Number: 43, Title: "Another"}}}
	err := m.OpenIssuesRefusal("releasing it")
	if err == nil {
		t.Fatal("open issues refuse")
	}
	for _, want := range []string{"milestone 1.2.0 still holds 2 open issue(s)", "move, cancel or finish them before releasing it", "#41 An open bug", "#43 Another"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal lacks %q: %v", want, err)
		}
	}
}

func TestFreezeRefusesWhenGithubDoesNotAnswer(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.gh.milestonesFail = errors.New("gh: bad credentials")
	mustFail(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}), "bad credentials")
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("a refused freeze pushed rc-1.1.0 at %s", got)
	}
}

// A patch version is cut from the last public release of its X.Y, for a release with fixes only.
func TestFreezeAPatchVersion(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	pushTag(t, f, "v1.1.0", s.second)
	f.gh.milestones = `[{"number":12,"title":"1.1.1","html_url":"https://m/12","open_issues":0}]`
	f.gh.issuePages = map[int]string{1: `[]`}
	e := f.env()
	ctx := context.Background()

	mustFail(t, f, "--at a commit before the release", e.Freeze(ctx, "1.1.1", FreezeOptions{At: s.boot}), "is not after v1.1.0, the last public release of 1.1")
	mustFail(t, f, "--at the release itself", e.Freeze(ctx, "1.1.1", FreezeOptions{At: s.second}), "is not after v1.1.0")

	f.out.Reset()
	mustRun(t, f, "freeze 1.1.1", e.Freeze(ctx, "1.1.1", FreezeOptions{}))
	if got := branchOnOrigin(t, f, "rc-1.1.1"); got != s.second {
		t.Fatalf("rc-1.1.1 is at %q, want v1.1.0's commit %s, not develop's head %s", got, s.second, s.third)
	}
	wantOutput(t, f, "v1.1.0, the last public release of 1.1: a patch version holds fixes only", "Holds no ticket since v1.1.0.")
}

func TestFreezeAPatchVersionAtADevelopCommit(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	pushTag(t, f, "v1.1.0", s.second)
	f.gh.milestones = `[{"number":12,"title":"1.1.1","html_url":"https://m/12","open_issues":0}]`
	f.gh.issuePages = map[int]string{1: `[{"number":3,"title":"A crash on start"}]`}
	mustRun(t, f, "freeze 1.1.1 --at", f.env().Freeze(context.Background(), "1.1.1", FreezeOptions{At: s.third}))
	if got := branchOnOrigin(t, f, "rc-1.1.1"); got != s.third {
		t.Fatalf("rc-1.1.1 is at %q, want %s", got, s.third)
	}
	wantOutput(t, f, "--at, a commit of origin's develop", "Holds 1 ticket(s) since v1.1.0:", "milestone 1.1.1: #3")
}

func TestFreezeAPatchVersionWithNothingToPatch(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.github = false
	mustFail(t, f, "freeze 1.5.1", f.env().Freeze(context.Background(), "1.5.1", FreezeOptions{}), "no public release of 1.5 exists to patch: name a commit of origin's develop with --at")
	if got := branchOnOrigin(t, f, "rc-1.5.1"); got != "" {
		t.Fatalf("a refused freeze pushed rc-1.5.1 at %s", got)
	}
}

// Off GitHub the line is cut the same way, the milestone and the release ticket are skipped, and the log says so.
func TestFreezeOffGithub(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	f.github = false
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want %s", got, s.third)
	}
	wantOutput(t, f, "origin is not on GitHub: the milestone and the release ticket are skipped.", "Holds 2 ticket(s) since v1.0.0: #3, #2 (their milestones are not read")
	if calls := f.gh.called(); len(calls) != 0 {
		t.Fatalf("gh was called off GitHub: %v", calls)
	}
}

// Without milestones to tell which line is open, a line is open while its version is above the last public release.
func TestOpenReleaseLineOffGithub(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	f.github = false
	e := f.env()
	ctx := context.Background()
	p, err := e.LoadProject(ctx)
	if err != nil {
		t.Fatal(err)
	}
	pushBranch(t, f, s.boot, "rc-1.0.0")
	pushBranch(t, f, s.second, "feature/7-not-a-line")
	pushBranch(t, f, s.second, "rc-banana")
	if line, err := e.OpenReleaseLine(ctx, p); err != nil || line != nil {
		t.Fatalf("a line of a released version is not open, and other branches are not lines: %+v, %v", line, err)
	}
	pushBranch(t, f, s.third, "rc-1.1.0")
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil || line == nil || *line != (ReleaseLine{Name: "rc-1.1.0", Version: "1.1.0", Commit: s.third}) {
		t.Fatalf("the open line: %+v, %v", line, err)
	}
}

// On GitHub a line is open while the milestone titled with its version is.
func TestOpenReleaseLineOnGithub(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	p, err := e.LoadProject(ctx)
	if err != nil {
		t.Fatal(err)
	}
	pushBranch(t, f, s.second, "rc-1.0.0")
	if line, err := e.OpenReleaseLine(ctx, p); err != nil || line != nil {
		t.Fatalf("the milestone of rc-1.0.0 is not open: %+v, %v", line, err)
	}
	pushBranch(t, f, s.third, "rc-1.1.0")
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil || line == nil || line.Name != "rc-1.1.0" || line.Version != "1.1.0" || line.Commit != s.third {
		t.Fatalf("the open line: %+v, %v", line, err)
	}
	f.gh.milestonesFail = errors.New("gh: bad credentials")
	if _, err := e.OpenReleaseLine(ctx, p); err == nil || !strings.Contains(err.Error(), "bad credentials") {
		t.Fatalf("a line is never guessed open when the milestones cannot be read: %v", err)
	}
}

// The line's name comes from the project's release branch naming (.saasfoundry.json), whatever it is.
func TestFreezeNamesTheLineByTheReleaseBranchNaming(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	writeFile(t, filepath.Join(f.checkout, ".saasfoundry.json"), `{"workflow":{"branchNaming":{"release":"release/{version}"}}}`)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	if got := branchOnOrigin(t, f, "release/1.1.0"); got != s.third {
		t.Fatalf("release/1.1.0 is at %q, want %s", got, s.third)
	}
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("the default name was used besides the project's: %s", got)
	}
	p, err := e.LoadProject(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if line, err := e.OpenReleaseLine(ctx, p); err != nil || line == nil || line.Name != "release/1.1.0" {
		t.Fatalf("the open line under the project's naming: %+v, %v", line, err)
	}
	mustRun(t, f, "unfreeze", e.Unfreeze(ctx, "1.1.0"))
	if got := branchOnOrigin(t, f, "release/1.1.0"); got != "" {
		t.Fatalf("unfreeze left release/1.1.0 at %s", got)
	}
}

func TestFreezeGroupsTheTicketsByTheirMilestone(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	f.commitOnDevelop(t, "feat(#7): a ticket of the next milestone")
	f.commitOnDevelop(t, "fix(#8): a ticket without a milestone")
	f.commitOnDevelop(t, "fix(#9): a ticket gh cannot read")
	e, _ := f.loggedEnv(func(name string, args []string) ([]byte, error, bool) {
		if name != "gh" || len(args) != 2 || args[0] != "api" {
			return nil, nil, false
		}
		switch args[1] {
		case "repos/{owner}/{repo}/issues/7":
			return []byte(`{"number":7,"title":"x","milestone":{"title":"1.2.0"}}`), nil, true
		case "repos/{owner}/{repo}/issues/8":
			return []byte(`{"number":8,"title":"x","milestone":null}`), nil, true
		case "repos/{owner}/{repo}/issues/9":
			return nil, errors.New("gh: HTTP 502"), true
		}
		return nil, nil, false
	})
	mustRun(t, f, "freeze", e.Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	wantOutput(t, f,
		"Holds 5 ticket(s) since v1.0.0:",
		"  milestone 1.1.0: #3, #2\n",
		"  milestone 1.2.0: #7\n",
		"  no milestone: #8\n",
		"  milestone not read: #9\n",
	)
	out := f.out.String()
	if strings.Index(out, "milestone 1.1.0: #3, #2") > strings.Index(out, "milestone 1.2.0: #7") || strings.Index(out, "no milestone: #8") > strings.Index(out, "milestone not read: #9") {
		t.Fatalf("the version's own milestone comes first, the unread tickets last:\n%s", out)
	}
}

// The release ticket (FR-REL-002) is found or created in a project that SaaSFoundry manages, moved to In progress
// through the workflow's CLI before anything is pushed, and a refusal of its guards stops the freeze with their words.
func TestFreezeMovesTheReleaseTicket(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	w := installWorkflow(t, f, soloManifest(""))
	e := f.env()
	e.Ticket = releaseTicketNumber
	ctx := context.Background()

	w.refuse("In Progress", "Complexity guard: the ticket has no complexity label.")
	err := e.Freeze(ctx, "1.1.0", FreezeOptions{})
	mustFail(t, f, "freeze refused by the workflow", err, "cannot move to In Progress")
	mustFail(t, f, "freeze refused by the workflow", err, "nothing was pushed")
	wantOutput(t, f, "Complexity guard: the ticket has no complexity label.")
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("a freeze the workflow refused pushed rc-1.1.0 at %s", got)
	}
	if got := w.at(releaseTicketNumber); got != "Backlog" {
		t.Fatalf("the ticket is in %q", got)
	}

	w.lift("In Progress")
	f.out.Reset()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	if got := w.at(releaseTicketNumber); got != "In Progress" {
		t.Fatalf("the release ticket is in %q, want In Progress", got)
	}
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != s.third {
		t.Fatalf("rc-1.1.0 is at %q, want %s", got, s.third)
	}
	if hatches := w.hatches(); len(hatches) != 0 {
		t.Fatalf("the freeze set an escape hatch of the workflow: %v", hatches)
	}
	wantOutput(t, f, fmt.Sprintf("Release ticket #%d moved from Backlog to In Progress", releaseTicketNumber))
}

// The freeze is where the release begins: the ticket is found or created even when the project's commits name none.
func TestFreezeFindsOrCreatesTheReleaseTicket(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	w := installWorkflow(t, f, strings.Replace(soloManifest(""), `"requireTicket":true`, `"requireTicket":false`, 1))
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	if created := f.gh.called("issue", "create"); len(created) != 1 || !strings.Contains(strings.Join(created[0], " "), "--title Release v1.1.0") {
		t.Fatalf("the release ticket was not created in the milestone: %v", created)
	}
	if got := w.at(1801); got != "In Progress" {
		t.Fatalf("the release ticket it created, #1801, is in %q, want In Progress", got)
	}
	wantOutput(t, f, "Created #1801, the release ticket of milestone 1.1.0")
}

func TestFreezeWithoutAWorkflowSaysItSkipsTheTicket(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	mustRun(t, f, "freeze", f.env().Freeze(context.Background(), "1.1.0", FreezeOptions{}))
	wantOutput(t, f, "No SaaSFoundry workflow in this project: the release ticket is skipped.")
	if created := f.gh.called("issue", "create"); len(created) != 0 {
		t.Fatalf("a ticket was created in a project without a workflow: %v", created)
	}
}

func TestUnfreezeDeletesTheLine(t *testing.T) {
	t.Parallel()
	f, s := makeFreezeFixture(t)
	e, git := f.loggedEnv(nil)
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))
	pushTag(t, f, "v1.1.0-1", s.third)
	develop := f.originRef(t, "develop")

	f.out.Reset()
	mustRun(t, f, "unfreeze", e.Unfreeze(ctx, "1.1.0"))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("the line is still on origin at %s", got)
	}
	if f.originRef(t, "develop") != develop || f.originRef(t, "main") == "" {
		t.Fatalf("unfreeze touched the trunk or the release branch")
	}
	if !f.tagOnOrigin(t, "v1.1.0-1") {
		t.Fatalf("a tag cut on the line did not stay")
	}
	// The line goes with the record of its freeze, in one atomic push; no force, nothing else deleted.
	if deletes := git.with("push --quiet --atomic origin --delete"); len(deletes) != 1 || deletes[0] != "push --quiet --atomic origin --delete refs/heads/rc-1.1.0 refs/molten/freeze/1.1.0" {
		t.Fatalf("the deletion: %v", deletes)
	}
	if got := gitIn(t, f.origin, "for-each-ref", "refs/molten/freeze"); got != "" {
		t.Fatalf("the unfreeze left the record of the freeze: %q", got)
	}
	wantOutput(t, f, "Abandoned: rc-1.1.0", "The tags cut on it stay.")
	mustFail(t, f, "unfreeze again", e.Unfreeze(ctx, "1.1.0"), "origin has no release line rc-1.1.0 for 1.1.0")
	mustFail(t, f, "unfreeze a version that is no version", e.Unfreeze(ctx, "rc-1.1.0"), "is not a public version")
}

// A fix made on the line and not carried to develop yet would be lost with the line: unfreeze refuses and lists it,
// until develop holds its equivalent (a cherry-pick has another hash).
func TestUnfreezeRefusesAFixThatIsNotCarried(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustRun(t, f, "freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}))

	gitIn(t, f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "fix", "origin/rc-1.1.0")
	writeFile(t, filepath.Join(f.checkout, "app.txt"), readFile(t, filepath.Join(f.checkout, "app.txt"))+"a fix on the line\n")
	gitIn(t, f.checkout, "commit", "--quiet", "-am", "fix(#9): a fix on the line")
	fix := gitIn(t, f.checkout, "rev-parse", "HEAD")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "fix:refs/heads/rc-1.1.0")
	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")

	err := e.Unfreeze(ctx, "1.1.0")
	mustFail(t, f, "unfreeze with a fix not carried", err, "nothing was deleted")
	mustFail(t, f, "unfreeze with a fix not carried", err, "holds 1 commit(s) develop has no equivalent of")
	mustFail(t, f, "unfreeze with a fix not carried", err, "fix(#9): a fix on the line")
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != fix {
		t.Fatalf("the line is at %q, want it kept at %s", got, fix)
	}

	gitIn(t, f.checkout, "cherry-pick", fix)
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	mustRun(t, f, "unfreeze once the fix is on develop", e.Unfreeze(ctx, "1.1.0"))
	if got := branchOnOrigin(t, f, "rc-1.1.0"); got != "" {
		t.Fatalf("the line is still on origin at %s", got)
	}
}

func TestUnfreezeRefusesWhenOriginCannotBeReached(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	gitIn(t, f.checkout, "remote", "set-url", "origin", filepath.Join(f.base, "no-such-origin.git"))
	mustFail(t, f, "unfreeze", f.env().Unfreeze(context.Background(), "1.1.0"), "origin cannot be reached")
}

// The release line's name is checked as a branch name before any git command, and never names the trunk.
func TestTheLineIsCheckedAsABranchName(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	writeFile(t, filepath.Join(f.checkout, ".saasfoundry.json"), `{"workflow":{"branchNaming":{"release":"rc-{version} x"}}}`)
	e, git := f.loggedEnv(nil)
	mustFail(t, f, "freeze under a naming that is no branch name", e.Freeze(context.Background(), "1.1.0", FreezeOptions{}), "not a branch name")
	for _, line := range git.with("") {
		if strings.HasPrefix(line, "fetch") || strings.HasPrefix(line, "push") || strings.HasPrefix(line, "ls-remote") {
			t.Fatalf("a git command ran before the name was checked: %s", line)
		}
	}
}

// MoltenTerm's own pipeline declares the freeze as a step, so that the Project panel can start it (FR-REL-006).
func TestMoltentermDeclaresTheFreezeStep(t *testing.T) {
	t.Parallel()
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..", "..")
	report := molten.ValidatePipeline(root)
	if !report.Valid || len(report.Warnings) > 0 {
		t.Fatalf("pipeline: errors %v, warnings %v", report.Errors, report.Warnings)
	}
	for _, step := range report.Pipeline.Steps {
		if step.Id == "freeze" {
			if step.Title != "Freeze the release line" || step.Section != "cd" || step.Run != "molten release freeze {version}" {
				t.Fatalf("the freeze step: %+v", step)
			}
			return
		}
	}
	t.Fatalf("no freeze step in the pipeline's steps")
}

func TestFreezeLeavesNoLockBehind(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	e := f.env()
	ctx := context.Background()
	mustFail(t, f, "a refused freeze", e.Freeze(ctx, "banana", FreezeOptions{}), "is not a public version")
	f.gh.milestones = `[{"number":7,"title":"Later","html_url":"https://m/7","open_issues":0}]`
	mustFail(t, f, "a refused freeze", e.Freeze(ctx, "1.1.0", FreezeOptions{}), "no open milestone")
	common := gitIn(t, f.checkout, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if _, err := os.Stat(filepath.Join(common, lockDirName, "release.lock")); !os.IsNotExist(err) {
		t.Fatalf("a refused freeze left the release lock: %v", err)
	}
}
