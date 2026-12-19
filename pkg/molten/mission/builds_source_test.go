// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// What a build is made from (FR-REL-009): the open release line, or the trunk when the developer chose it or no line is
// open; a gold for a release freezes the milestone at the commit the developer confirmed, then builds it. The projects are
// synthetic: a bare origin and a checkout in the test's temporary folder, no GitHub.

// lineBuildScript is the gold build's command: it delivers the manifest the real gold script writes, with the commit and
// the branch the run names in its environment.
const lineBuildScript = `echo '▶ phase: build'; mkdir -p "@OUT@" && printf '{"commit":"%s","branch":"%s","version":"1.2.0","productName":"P","builtAt":"2026-12-01T00:00:00Z","buildId":7}' "$MOLTEN_BUILD_COMMIT" "$MOLTEN_BUILD_BRANCH" > "@OUT@/manifest.json"`

type lineBuild struct {
	r      *Runs
	dir    string
	origin string
	out    string
	data   string
}

func makeLineBuild(t *testing.T) *lineBuild {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("runs use /bin/sh")
	}
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	l := &lineBuild{
		dir:    filepath.Join(base, "app"),
		origin: filepath.Join(base, "origin.git"),
		out:    filepath.Join(base, "out"),
	}
	gitIn(t, base, "init", "-q", "--bare", "-b", "develop", l.origin)
	gitIn(t, base, "init", "-q", "-b", "develop", l.dir)
	gitIn(t, l.dir, "remote", "add", "origin", l.origin)
	script := strings.ReplaceAll(lineBuildScript, "@OUT@", l.out)
	pipeline := `{"schema":1,"name":"P","builds":[{"id":"gold","kind":"gold","artifact":` + jsonString(filepath.Join(l.out, "App.app")) + `,"run":` + jsonString(script) + `},
		{"id":"rc","kind":"rc","run":"true"}]}`
	if err := os.MkdirAll(filepath.Join(l.dir, ".molten"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(l.dir, ".molten", "project.json"), []byte(pipeline), 0644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, l.dir, "add", "-A")
	gitIn(t, l.dir, "commit", "-q", "-m", "chore(#1): bootstrap")
	gitIn(t, l.dir, "push", "-q", "-u", "origin", "develop")
	l.data = t.TempDir()
	trust := MakeTrustStore(filepath.Join(l.data, TrustFileName))
	l.r = makeTestRuns(filepath.Join(l.data, "runs"), trust, nil)
	l.r.git = withoutGh
	t.Cleanup(func() { waitRunsIdle(t, l.r) })
	return l
}

// commitOn adds a commit to a branch of origin, as a merged pull request would, and leaves the checkout on develop.
func (l *lineBuild) commitOn(t *testing.T, branch string, file string, subject string) string {
	t.Helper()
	gitIn(t, l.dir, "fetch", "-q", "origin")
	gitIn(t, l.dir, "checkout", "-q", "-B", "work", "origin/"+branch)
	if err := os.WriteFile(filepath.Join(l.dir, file), []byte(subject+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, l.dir, "add", file)
	gitIn(t, l.dir, "commit", "-q", "-m", subject)
	gitIn(t, l.dir, "push", "-q", "origin", "work:"+branch)
	sha := gitIn(t, l.dir, "rev-parse", "HEAD")
	gitIn(t, l.dir, "checkout", "-q", "develop")
	gitIn(t, l.dir, "branch", "-q", "-D", "work")
	return sha
}

// openLine cuts rc-1.2.0 on origin at the trunk's head, as a freeze does, with the record of the freeze that makes the branch
// a release line (refs/molten/freeze/1.2.0, pushed with it), then adds one fix to it.
func (l *lineBuild) openLine(t *testing.T) (cut string, head string) {
	t.Helper()
	gitIn(t, l.dir, "fetch", "-q", "origin")
	cut = gitIn(t, l.dir, "rev-parse", "origin/develop")
	gitIn(t, l.dir, "push", "-q", "--atomic", "origin", cut+":refs/heads/rc-1.2.0", "+"+cut+":refs/molten/freeze/1.2.0")
	head = l.commitOn(t, "rc-1.2.0", "fix.txt", "fix(#31): a crash on the line")
	return cut, head
}

// originRef is where a branch points on origin, "" when origin has none.
func (l *lineBuild) originRef(t *testing.T, branch string) string {
	t.Helper()
	return gitIn(t, l.origin, "for-each-ref", "--format=%(objectname)", "refs/heads/"+branch)
}

func (l *lineBuild) start(t *testing.T, req RunRequest) RunRecord {
	t.Helper()
	req.Dir, req.Kind, req.Id = l.dir, RunKindBuild, "gold"
	res, err := l.r.Start(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.Untrusted != nil {
		if err := l.r.GrantTrust(l.dir, res.Untrusted.Hash); err != nil {
			t.Fatal(err)
		}
		if res, err = l.r.Start(req); err != nil {
			t.Fatal(err)
		}
	}
	if res.Run == nil {
		t.Fatalf("no run started: %+v", res)
	}
	return waitRun(t, l.r, l.dir, res.Run.Id)
}

func (l *lineBuild) log(t *testing.T, rec RunRecord) string {
	t.Helper()
	return buildLogText(t, l.data, rec.Id)
}

func (l *lineBuild) delivered(t *testing.T) *BuildManifest {
	t.Helper()
	facts, err := l.r.BuildsFacts(l.dir, false)
	if err != nil {
		t.Fatal(err)
	}
	return facts.Builds[0].Last
}

// checkoutState is what a build must leave as it found it in the developer's checkout.
func (l *lineBuild) checkoutState(t *testing.T) string {
	t.Helper()
	return strings.Join([]string{
		gitIn(t, l.dir, "rev-parse", "HEAD"),
		gitIn(t, l.dir, "symbolic-ref", "HEAD"),
		gitIn(t, l.dir, "status", "--porcelain"),
	}, "\n")
}

// FR-REL-009 AC-1 and AC-4: with a line open, a build starts from the line's head on origin, and the run and the manifest
// name the line and the commit.
func TestBuildStartsFromTheOpenReleaseLine(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	cut, head := l.openLine(t)
	l.commitOn(t, "develop", "later.txt", "feat(#32): work for the next version")
	before := l.checkoutState(t)

	built := l.start(t, RunRequest{})
	log := l.log(t, built)
	if built.State != RunStateSuccess || built.Branch != "rc-1.2.0" || built.Commit != head {
		t.Fatalf("a build made while rc-1.2.0 is open starts from its head %s, not from %s (the cut) or develop's head: %+v\n%s", head, cut, built, log)
	}
	if !strings.Contains(log, "building origin/rc-1.2.0 @ "+head[:7]) {
		t.Fatalf("the log names the line and the commit:\n%s", log)
	}
	last := l.delivered(t)
	if last == nil || last.Commit != head || last.Branch != "rc-1.2.0" {
		t.Fatalf("the manifest records the line the gold was built from: %+v", last)
	}
	if after := l.checkoutState(t); after != before {
		t.Fatalf("the developer's checkout was touched:\n%s\n--- after ---\n%s", before, after)
	}
}

func TestBuildStartsFromTheTrunkWithNoLineOpenAndNamesIt(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	head := l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")

	built := l.start(t, RunRequest{})
	if built.State != RunStateSuccess || built.Branch != "develop" || built.Commit != head {
		t.Fatalf("with no line open the build starts from develop's head %s: %+v\n%s", head, built, l.log(t, built))
	}
	if last := l.delivered(t); last == nil || last.Branch != "develop" || last.Commit != head {
		t.Fatalf("the manifest of a trunk gold names the trunk: %+v", last)
	}
}

func TestBuildStartsFromTheTrunkWhenTheDeveloperKeptIt(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	_, line := l.openLine(t)
	trunk := l.commitOn(t, "develop", "later.txt", "feat(#32): work for the next version")
	if got := l.r.KeptBuildSource(l.dir); got != BuildSourceLine {
		t.Fatalf("the line is the default source: %q", got)
	}
	if err := l.r.SetBuildSource(l.dir, BuildSourceTrunk); err != nil {
		t.Fatal(err)
	}
	if got := l.r.KeptBuildSource(l.dir); got != BuildSourceTrunk {
		t.Fatalf("the choice is kept: %q", got)
	}

	built := l.start(t, RunRequest{})
	if built.State != RunStateSuccess || built.Branch != "develop" || built.Commit != trunk {
		t.Fatalf("a developer who kept develop builds develop's head %s: %+v", trunk, built)
	}
	asked := l.start(t, RunRequest{Source: BuildSourceLine})
	if asked.State != RunStateSuccess || asked.Branch != "rc-1.2.0" || asked.Commit != line {
		t.Fatalf("a build asked for the line builds the line, whatever was kept: %+v", asked)
	}
}

func TestSetBuildSourceIsKeptPerProjectAndChecked(t *testing.T) {
	t.Parallel()
	a, b := makeLineBuild(t), makeLineBuild(t)
	if err := a.r.SetBuildSource(a.dir, BuildSourceTrunk); err != nil {
		t.Fatal(err)
	}
	if a.r.KeptBuildSource(a.dir) != BuildSourceTrunk {
		t.Fatalf("the project's choice is kept")
	}
	if a.r.KeptBuildSource(b.dir) != BuildSourceLine {
		t.Fatalf("the choice of one project is not another's")
	}
	if err := a.r.SetBuildSource(a.dir, "banana"); err == nil || !strings.Contains(err.Error(), "banana") {
		t.Fatalf("an unknown source is refused: %v", err)
	}
	if err := a.r.SetBuildSource("relative", BuildSourceLine); err == nil {
		t.Fatal("a relative folder must be refused")
	}
	if a.r.KeptBuildSource(a.dir) != BuildSourceTrunk {
		t.Fatalf("a refused choice changed the kept one")
	}
}

// A gold from a line refuses a line that is not on origin and says to freeze or pick the trunk (the ticket's validation
// rule), and nothing is built.
func TestBuildFromTheLineRefusesALineThatIsNotOnOrigin(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")

	failed := l.start(t, RunRequest{Source: BuildSourceLine})
	if failed.State != RunStateFailure || !strings.Contains(failed.Stopped, "no release line is on origin") || !strings.Contains(failed.Stopped, "Freeze the milestone first, or build develop") {
		t.Fatalf("a build asked for a line that does not exist says what to do: %+v", failed)
	}
	if failed.StoppedText == nil || failed.StoppedText.Code != "mission.build.noLine" {
		t.Fatalf("the refusal is a message of the interface: %+v", failed.StoppedText)
	}
	if last := l.delivered(t); last != nil {
		t.Fatalf("nothing was delivered: %+v", last)
	}
}

// A branch named like a line that no freeze recorded is the pull-request flow's own: the gold is never built from it, and
// with nothing else to build from it builds the trunk (FR-REL-007's record, #3008).
func TestBuildTakesABranchWithNoFreezeRecordForNoLine(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	trunk := l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")
	gitIn(t, l.dir, "push", "-q", "origin", trunk+":refs/heads/rc-1.2.0")

	failed := l.start(t, RunRequest{Source: BuildSourceLine})
	if failed.State != RunStateFailure || !strings.Contains(failed.Stopped, "no release line is on origin") {
		t.Fatalf("a branch no freeze recorded is no line to build from: %+v", failed)
	}
	built := l.start(t, RunRequest{})
	if built.State != RunStateSuccess || built.Branch != "develop" || built.Commit != trunk {
		t.Fatalf("with no recorded line the build starts from develop's head %s: %+v", trunk, built)
	}
}

func TestBuildOptionsAreChecked(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	head := gitIn(t, l.dir, "rev-parse", "HEAD")
	for _, tc := range []struct {
		name string
		req  RunRequest
		want string
	}{
		{"an unknown source", RunRequest{Source: "banana"}, `"banana"`},
		{"a commit with nothing to freeze", RunRequest{Commit: head}, "only for a build that freezes a milestone"},
		{"a freeze that is not a version", RunRequest{Freeze: "banana", Developer: true}, "not a public version"},
		{"a freeze from a terminal", RunRequest{Freeze: "1.2.0"}, "from a MoltenTerm window"},
		{"a commit that is not a full id", RunRequest{Freeze: "1.2.0", Commit: head[:7], Developer: true}, "not a full commit id"},
		{"a freeze on a build that is not a gold", RunRequest{Id: "rc", Freeze: "1.2.0", Developer: true}, "only a gold build freezes"},
	} {
		req := tc.req
		req.Dir, req.Kind = l.dir, RunKindBuild
		if req.Id == "" {
			req.Id = "gold"
		}
		res, err := l.r.Start(req)
		if res.Untrusted != nil {
			if err := l.r.GrantTrust(l.dir, res.Untrusted.Hash); err != nil {
				t.Fatal(err)
			}
			res, err = l.r.Start(req)
		}
		if err == nil || res.Run != nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: %+v %v, want a refusal containing %q", tc.name, res, err, tc.want)
		}
	}
	if got := l.originRef(t, "rc-1.2.0"); got != "" {
		t.Fatalf("a refused request froze rc-1.2.0 at %s", got)
	}
}

// FR-REL-009 AC-3: a gold for a release freezes the milestone at the commit the developer confirmed, then builds that
// commit from the line it created.
func TestGoldForReleaseFreezesAtTheConfirmedCommitThenBuildsIt(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	confirmed := l.commitOn(t, "develop", "a.txt", "feat(#2): the commit the developer confirmed")
	l.commitOn(t, "develop", "b.txt", "feat(#3): a commit that landed after the confirmation")
	before := l.checkoutState(t)

	built := l.start(t, RunRequest{Freeze: "1.2.0", Commit: confirmed, Developer: true})
	log := l.log(t, built)
	if built.State != RunStateSuccess || built.Branch != "rc-1.2.0" || built.Commit != confirmed {
		t.Fatalf("the gold is built from the line the freeze cut, at the confirmed commit %s: %+v\n%s", confirmed, built, log)
	}
	if got := l.originRef(t, "rc-1.2.0"); got != confirmed {
		t.Fatalf("rc-1.2.0 is at %q on origin, want the confirmed commit %s", got, confirmed)
	}
	if got := gitIn(t, l.origin, "for-each-ref", "--format=%(objectname)", "refs/molten/freeze/1.2.0"); got != confirmed {
		t.Fatalf("the freeze's record is at %q on origin, want the confirmed commit %s: it is what makes rc-1.2.0 a release line", got, confirmed)
	}
	if !strings.Contains(log, "freezing 1.2.0 at "+confirmed[:7]) || !strings.Contains(log, "building rc-1.2.0 @ "+confirmed[:7]) {
		t.Fatalf("the log says what was frozen and what is built:\n%s", log)
	}
	if last := l.delivered(t); last == nil || last.Branch != "rc-1.2.0" || last.Commit != confirmed {
		t.Fatalf("the manifest names the line the gold was cut for: %+v", last)
	}
	if after := l.checkoutState(t); after != before {
		t.Fatalf("the developer's checkout was touched:\n%s\n--- after ---\n%s", before, after)
	}
}

func TestGoldForReleaseTakesTheTrunksHeadWhenNoCommitWasNamed(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	head := l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")

	built := l.start(t, RunRequest{Freeze: "1.2.0", Developer: true})
	if built.State != RunStateSuccess || built.Branch != "rc-1.2.0" || built.Commit != head || l.originRef(t, "rc-1.2.0") != head {
		t.Fatalf("a gold for a release with no commit named freezes develop's head %s: %+v", head, built)
	}
}

// The freeze is refused, so nothing is built: a line that exists already is not moved.
func TestGoldForReleaseBuildsNothingWhenTheFreezeIsRefused(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	_, head := l.openLine(t)
	l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")

	failed := l.start(t, RunRequest{Freeze: "1.2.0", Developer: true})
	if failed.State != RunStateFailure || !strings.Contains(failed.Stopped, "1.2.0 could not be frozen") {
		t.Fatalf("a refused freeze stops the build and says so: %+v\n%s", failed, l.log(t, failed))
	}
	if failed.StoppedText == nil || failed.StoppedText.Code != "mission.build.freezeFailed" {
		t.Fatalf("the refusal is a message of the interface: %+v", failed.StoppedText)
	}
	if last := l.delivered(t); last != nil {
		t.Fatalf("a refused freeze built a gold: %+v", last)
	}
	if got := l.originRef(t, "rc-1.2.0"); got != head {
		t.Fatalf("the line that exists is at %q, want it left at %s", got, head)
	}
}

func TestGoldForReleaseRefusesACommitThatIsNotOnTheTrunk(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.commitOn(t, "develop", "a.txt", "feat(#2): a feature")
	gitIn(t, l.dir, "checkout", "-q", "-b", "side", "origin/develop")
	if err := os.WriteFile(filepath.Join(l.dir, "side.txt"), []byte("side\n"), 0644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, l.dir, "add", "side.txt")
	gitIn(t, l.dir, "commit", "-q", "-m", "feat(#8): work that is not on develop")
	side := gitIn(t, l.dir, "rev-parse", "HEAD")
	gitIn(t, l.dir, "checkout", "-q", "develop")
	gitIn(t, l.dir, "branch", "-q", "-D", "side")

	failed := l.start(t, RunRequest{Freeze: "1.2.0", Commit: side, Developer: true})
	if failed.State != RunStateFailure || !strings.Contains(l.log(t, failed), "you confirmed is not on") {
		t.Fatalf("a commit that is not on the trunk is refused: %+v\n%s", failed, l.log(t, failed))
	}
	if got := l.originRef(t, "rc-1.2.0"); got != "" {
		t.Fatalf("a refused commit froze rc-1.2.0 at %s", got)
	}
}

// FR-REL-009 AC-5: the facts say the line, the source kept, and how far the installed gold stands behind the line.
func TestBuildsFactsSayWhatAGoldIsBuiltFromAndHowFarItIsBehindTheLine(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	_, head := l.openLine(t)
	l.commitOn(t, "develop", "later.txt", "feat(#32): work for the next version")

	facts, err := l.r.BuildsFacts(l.dir, true)
	if err != nil {
		t.Fatal(err)
	}
	if facts.Line == nil || facts.Line.Name != "rc-1.2.0" || facts.Line.Version != "1.2.0" || facts.Line.Commit != head {
		t.Fatalf("the open line: %+v", facts.Line)
	}
	if facts.Source != BuildSourceLine || facts.TrunkChanges != 1 || facts.Gold != nil || facts.LineError != "" {
		t.Fatalf("source %q, trunk changes %d, gold %+v, error %q: no gold was delivered yet", facts.Source, facts.TrunkChanges, facts.Gold, facts.LineError)
	}

	l.start(t, RunRequest{})
	facts, err = l.r.BuildsFacts(l.dir, true)
	if err != nil {
		t.Fatal(err)
	}
	if facts.Gold == nil || !facts.Gold.Current || facts.Gold.Commit != head || facts.Gold.Branch != "rc-1.2.0" {
		t.Fatalf("a gold built from the line's head is current: %+v", facts.Gold)
	}

	l.commitOn(t, "rc-1.2.0", "fix2.txt", "fix(#33): another crash on the line")
	l.commitOn(t, "rc-1.2.0", "fix3.txt", "fix(#34): a third one")
	facts, err = l.r.BuildsFacts(l.dir, true)
	if err != nil {
		t.Fatal(err)
	}
	gold := facts.Gold
	if gold == nil || gold.Current || !gold.Known || !gold.OnLine || gold.Count != 2 || !slices.Equal(gold.Tickets, []int{34, 33}) {
		t.Fatalf("two fixes came since the gold: %+v", gold)
	}
}

func TestBuildsFactsHaveNoMarkerWithNoLineAndSayWhenTheLineCannotBeRead(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.start(t, RunRequest{})
	facts, err := l.r.BuildsFacts(l.dir, true)
	if err != nil || facts.Line != nil || facts.Gold != nil || facts.LineError != "" {
		t.Fatalf("with no line open there is no marker: %+v %v", facts, err)
	}
	if facts.Builds[0].Last == nil || facts.Builds[0].Last.Branch != "develop" {
		t.Fatalf("the gold of the trunk names its branch: %+v", facts.Builds[0].Last)
	}

	gitIn(t, l.dir, "remote", "set-url", "origin", filepath.Join(filepath.Dir(l.origin), "no-such-origin.git"))
	facts, err = l.r.BuildsFacts(l.dir, true)
	if err != nil || facts.Line != nil || facts.LineError == "" || facts.Source != BuildSourceLine {
		t.Fatalf("an origin that cannot be read is said, and the builds are still listed: %+v %v", facts, err)
	}
	if len(facts.Builds) != 2 {
		t.Fatalf("the builds are listed whatever origin says: %+v", facts.Builds)
	}
}

func TestGoldFreezePreviewNeedsAProject(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	if _, err := l.r.GoldFreezePreview("relative"); err == nil {
		t.Fatal("a relative folder must be refused")
	}
	if got, err := l.r.GoldFreezePreview(l.dir); err != nil || got != nil {
		t.Fatalf("off GitHub there is no milestone to freeze: %+v %v", got, err)
	}
}
