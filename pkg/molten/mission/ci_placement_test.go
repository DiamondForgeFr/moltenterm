// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// FR-MC-050 (#2981): where each job of the local CI runs. The fixtures are the overflow's: a project on GitHub (acme/app)
// with a fake gh, a broker with one place that the test holds to load the computer, and a pipeline of two jobs, gotest
// (run by ci.yml's Backend job) and lint (run by no remote job). The repository's visibility is what the fake gh answers.

const publicWhy = "remote: the repository is public"

// makePlacementFixture: gotest takes gotestExtra in its members (a leading comma: `,"placement":"remote"`), ciExtra goes
// after the jobs of ci, and visibility is what gh says of the repository (none: gh cannot answer).
func makePlacementFixture(t *testing.T, sf string, gotestExtra string, visibility string, ciExtra string) *overflowFixture {
	t.Helper()
	f := makeOverflowFixtureOf(t, sf, func(marks string) string {
		return `{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["` + remoteJobName("Backend") + `"]` + gotestExtra + `},` +
			`{"name":"lint","run":` + jsonString("touch '"+marks+"/lint'") + `}`
	}, ciExtra)
	f.gh.set(func(g *fakeRemoteGh) { g.visibility = visibility })
	return f
}

// decide places the jobs of the fixture's pipeline as a run of its commit would; ask adds what the run is.
func (f *overflowFixture) decide(t *testing.T, ask ciPlaceAsk) map[string]ciPlace {
	t.Helper()
	project := canonicalRunDir(f.dir)
	report := molten.ValidatePipeline(f.dir)
	if !report.Valid {
		t.Fatalf("pipeline: %v", report.Errors)
	}
	ask.project, ask.sha = project, f.sha
	ask.overflow = projectOverflow(project, report.Pipeline, f.c.gitQuery(project))
	return f.c.placeJobs(context.Background(), ask, report.Pipeline.Ci.Jobs)
}

func codeOf(place ciPlace) string {
	if place.text == nil {
		return ""
	}
	return place.text.Code
}

func uimsgCode(err error) string {
	if text := uimsg.TextOf(err); text != nil {
		return text.Code
	}
	return ""
}

const (
	slotOpenWhy   = "local: a heavy-work slot is open"
	loadedWhy     = "remote: computer loaded"
	loadedCode    = "mission.ci.overflow.loaded"
	slotOpenCode  = "mission.ci.overflow.slotOpen"
	publicCode    = "mission.ci.placement.public"
	placedWhy     = "remote: placed on the remote CI"
	placedCode    = "mission.ci.placement.remote"
	placedHereWhy = "local: this job is placed on this computer"
)

// AC-2: with no manifest, a job that remote jobs run takes the repository's visibility: public goes remote loaded or not,
// private only while this computer is loaded, and without gh this computer.
func TestWithoutAManifestTheDefaultFollowsTheRepositorysVisibility(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		visibility string
		load       bool
		place      string
		why        string
		code       string
	}{
		"public, a slot open":   {visibility: "public", place: CiPlaceRemote, why: publicWhy, code: publicCode},
		"public, loaded":        {visibility: "public", load: true, place: CiPlaceRemote, why: publicWhy, code: publicCode},
		"private, a slot open":  {visibility: "private", place: CiPlaceLocal, why: slotOpenWhy, code: slotOpenCode},
		"private, loaded":       {visibility: "private", load: true, place: CiPlaceRemote, why: loadedWhy, code: loadedCode},
		"internal, a slot open": {visibility: "internal", place: CiPlaceLocal, why: slotOpenWhy, code: slotOpenCode},
		"internal, loaded":      {visibility: "internal", load: true, place: CiPlaceRemote, why: loadedWhy, code: loadedCode},
		"gh cannot say, loaded": {load: true, place: CiPlaceLocal},
		"gh cannot say":         {place: CiPlaceLocal},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makePlacementFixture(t, "", "", tc.visibility, "")
			if tc.load {
				f.load(t)
				defer f.unload()
			}
			places := f.decide(t, ciPlaceAsk{})
			if got := places["gotest"]; got.place != tc.place || got.why != tc.why || codeOf(got) != tc.code {
				t.Errorf("gotest: %+v", got)
			}
			if got := places["lint"]; got.place != CiPlaceLocal || got.why != "" {
				t.Errorf("a job no remote job runs stays here, and says nothing: %+v", got)
			}
		})
	}
}

// AC-2: the default asks gh once, and a read that failed is asked again by the next run.
func TestTheVisibilityIsReadOnceAndAFailureIsNotKept(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "", "")
	now := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	var lock sync.Mutex
	f.c.now = func() time.Time {
		lock.Lock()
		defer lock.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		lock.Lock()
		defer lock.Unlock()
		now = now.Add(d)
	}
	f.decide(t, ciPlaceAsk{})
	f.decide(t, ciPlaceAsk{})
	if got := f.gh.visibilityReadCount(); got != 2 {
		t.Fatalf("a read that failed is not kept: %d reads", got)
	}
	f.gh.set(func(g *fakeRemoteGh) { g.visibility = "public" })
	if place := f.decide(t, ciPlaceAsk{})["gotest"]; place.place != CiPlaceRemote {
		t.Fatalf("gh answers now: %+v", place)
	}
	f.decide(t, ciPlaceAsk{})
	f.decide(t, ciPlaceAsk{})
	if got := f.gh.visibilityReadCount(); got != 3 {
		t.Fatalf("one read serves the next runs: %d reads", got)
	}
	f.gh.set(func(g *fakeRemoteGh) { g.visibility = "private" })
	advance(ciVisibilityTTL - time.Second)
	if place := f.decide(t, ciPlaceAsk{})["gotest"]; place.why != publicWhy {
		t.Fatalf("still the read that was kept: %+v", place)
	}
	advance(2 * time.Second)
	if place := f.decide(t, ciPlaceAsk{})["gotest"]; place.why != slotOpenWhy {
		t.Fatalf("a repository made private is seen after the time: %+v", place)
	}
	if got := f.gh.visibilityReadCount(); got != 4 {
		t.Fatalf("%d reads", got)
	}
}

// AC-3: with a manifest, ci.overflow decides and the repository's visibility is never applied, nor read.
func TestWithAManifestCiOverflowDecidesAndVisibilityIsNeverRead(t *testing.T) {
	t.Parallel()
	const noOverflow = `{"workflow":{"workingBranch":"develop"}}`
	cases := map[string]struct {
		manifest string
		load     bool
		place    string
		why      string
		code     string
	}{
		"declared, a slot open":    {manifest: overflowSf, place: CiPlaceLocal, why: slotOpenWhy, code: slotOpenCode},
		"declared, loaded":         {manifest: overflowSf, load: true, place: CiPlaceRemote, why: loadedWhy, code: loadedCode},
		"absent, loaded":           {manifest: noOverflow, load: true, place: CiPlaceLocal},
		"absent, a slot open":      {manifest: noOverflow, place: CiPlaceLocal},
		"another target, loaded":   {manifest: `{"workflow":{"workingBranch":"develop"},"ci":{"overflow":{"to":"vps-1","when":"loaded"}}}`, load: true, place: CiPlaceLocal},
		"origin names another one": {manifest: `{"workflow":{"workingBranch":"main"},"ci":{"overflow":{"to":"github","when":"loaded"}}}`, load: true, place: CiPlaceLocal},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makePlacementFixture(t, tc.manifest, "", "public", "")
			if tc.load {
				f.load(t)
				defer f.unload()
			}
			got := f.decide(t, ciPlaceAsk{})["gotest"]
			if got.place != tc.place || got.why != tc.why || codeOf(got) != tc.code {
				t.Errorf("gotest: %+v", got)
			}
			if reads := f.gh.visibilityReadCount(); reads != 0 {
				t.Errorf("the repository's visibility was read %d times in a SaaSFoundryAI project", reads)
			}
		})
	}
	f := makePlacementFixture(t, "", "", "public", "")
	completionWrite(t, filepath.Join(f.dir, molten.ProjectSaaSFoundryFile), noOverflow)
	if got := f.decide(t, ciPlaceAsk{})["gotest"]; got.place != CiPlaceLocal || f.gh.visibilityReadCount() != 0 {
		t.Errorf("a manifest only in the checkout is a SaaSFoundryAI project, and keeps its jobs here: %+v", got)
	}
}

// AC-1, AC-3: a job's own placement is before any default: here, remote loaded or not, remote while this computer is
// loaded. A project that lets no job go keeps its jobs here whatever they say, and says so.
func TestAJobsOwnPlacementIsBeforeTheDefault(t *testing.T) {
	t.Parallel()
	const noOverflow = `{"workflow":{"workingBranch":"develop"}}`
	cases := map[string]struct {
		sf         string
		placement  string
		visibility string
		load       bool
		place      string
		why        string
		code       string
	}{
		"local over a public repository": {placement: "local", visibility: "public", place: CiPlaceLocal, why: placedHereWhy, code: "mission.ci.placement.local"},
		"local, loaded, SaaSFoundryAI":   {sf: overflowSf, placement: "local", load: true, place: CiPlaceLocal, why: placedHereWhy, code: "mission.ci.placement.local"},
		"remote over a private one":      {placement: "remote", visibility: "private", place: CiPlaceRemote, why: placedWhy, code: placedCode},
		"remote, SaaSFoundryAI":          {sf: overflowSf, placement: "remote", place: CiPlaceRemote, why: placedWhy, code: placedCode},
		"loaded, a slot open":            {placement: "loaded", visibility: "public", place: CiPlaceLocal, why: slotOpenWhy, code: slotOpenCode},
		"loaded, loaded":                 {placement: "loaded", visibility: "public", load: true, place: CiPlaceRemote, why: loadedWhy, code: loadedCode},
		"remote, no ci.overflow":         {sf: noOverflow, placement: "remote", visibility: "public", place: CiPlaceLocal, why: "local: origin/develop declares no ci.overflow, so no job goes to the remote CI", code: "mission.ci.placement.noOverflow"},
		"loaded, no ci.overflow, loaded": {sf: noOverflow, placement: "loaded", load: true, place: CiPlaceLocal, why: "local: origin/develop declares no ci.overflow, so no job goes to the remote CI", code: "mission.ci.placement.noOverflow"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makePlacementFixture(t, tc.sf, `,"placement":"`+tc.placement+`"`, tc.visibility, "")
			if tc.load {
				f.load(t)
				defer f.unload()
			}
			got := f.decide(t, ciPlaceAsk{})["gotest"]
			if got.place != tc.place || got.why != tc.why || codeOf(got) != tc.code {
				t.Errorf("gotest: %+v", got)
			}
			if reads := f.gh.visibilityReadCount(); reads != 0 {
				t.Errorf("a placement of its own needs no visibility: %d reads", reads)
			}
		})
	}
}

// AC-4: a job that needs this computer stays here whatever its placement or the default says, and says so when it could
// have gone.
func TestAJobThatNeedsThisComputerStaysHere(t *testing.T) {
	t.Parallel()
	const pinnedWhy = "local: this job needs this computer"
	for name, extra := range map[string]string{
		"by the default":     `,"needscomputer":true`,
		"placed remote":      `,"needscomputer":true,"placement":"remote"`,
		"placed loaded":      `,"needscomputer":true,"placement":"loaded"`,
		"placed local":       `,"needscomputer":true,"placement":"local"`,
		"placement last":     `,"placement":"remote","needscomputer":true`,
		"an empty placement": `,"needscomputer":true,"placement":""`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makePlacementFixture(t, "", extra, "public", "")
			f.load(t)
			defer f.unload()
			got := f.decide(t, ciPlaceAsk{})["gotest"]
			if got.place != CiPlaceLocal || got.why != pinnedWhy || codeOf(got) != "mission.ci.placement.needsComputer" {
				t.Errorf("gotest: %+v", got)
			}
			if reads := f.gh.visibilityReadCount(); reads != 0 {
				t.Errorf("a pinned job needs no visibility: %d reads", reads)
			}
		})
	}
	f := makePlacementFixture(t, overflowSf, `,"needscomputer":true`, "public", "")
	f.load(t)
	defer f.unload()
	if got := f.decide(t, ciPlaceAsk{})["gotest"]; got.place != CiPlaceLocal || got.why != pinnedWhy {
		t.Errorf("in a SaaSFoundryAI project too: %+v", got)
	}
}

// A job placed remote whether or not this computer is loaded needs no place and is asked no question about one, but a
// build's verification and a run the developer sent here keep it on this computer, and so does a commit whose GitHub
// files were changed.
func TestAJobPlacedRemoteWaitsForNoPlaceButKeepsTheSafeguards(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", `,"placement":"remote"`, "", "")
	cases := map[string]struct {
		ask   ciPlaceAsk
		place string
		code  string
	}{
		"plain":           {ask: ciPlaceAsk{}, place: CiPlaceRemote, code: placedCode},
		"holding a place": {ask: ciPlaceAsk{ask: slotAsk{nested: "s7"}}, place: CiPlaceRemote, code: placedCode},
		"waiting first":   {ask: ciPlaceAsk{ask: slotAsk{developer: true, answer: SlotFirst}}, place: CiPlaceRemote, code: placedCode},
		"anyway":          {ask: ciPlaceAsk{ask: slotAsk{developer: true, answer: SlotAnyway}}, place: CiPlaceRemote, code: placedCode},
		"a build":         {ask: ciPlaceAsk{build: true}, place: CiPlaceLocal, code: "mission.ci.overflow.build"},
		"here":            {ask: ciPlaceAsk{here: true}, place: CiPlaceLocal, code: "mission.ci.overflow.chosenHere"},
	}
	for name, tc := range cases {
		if got := f.decide(t, tc.ask)["gotest"]; got.place != tc.place || codeOf(got) != tc.code {
			t.Errorf("%s: %+v", name, got)
		}
	}
	f.commitOnTop(t, map[string]string{ciWorkflow: "name: CI changed\n"})
	if got := f.decide(t, ciPlaceAsk{})["gotest"]; got.place != CiPlaceLocal || codeOf(got) != "mission.ci.overflow.workflowsChanged" {
		t.Errorf("a changed GitHub file: %+v", got)
	}
}

// AC-2, end to end: a public repository sends the job that remote jobs run to the remote CI at once, with no slot taken,
// and the status says why.
func TestAPublicRepositorysJobRunsRemoteWithoutWaitingForTheComputerToLoad(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "public", `,"statuses":"github"`)
	f.greenRun(42, "success")
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceRemote || job.Why != publicWhy || job.WhyText == nil || job.WhyText.Code != publicCode {
		t.Fatalf("the job is marked remote, and why: %+v", job)
	}
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess || f.ranHere("gotest") || !f.ranHere("lint") {
		t.Fatalf("gotest ran nothing here, lint ran here: %+v", rec)
	}
	if job := jobOf(rec, "gotest"); job.Status != CiStateSuccess || job.Where != "github-actions run 42" {
		t.Fatalf("the remote verdict is the job's: %+v", job)
	}
	if chunk, err := f.c.ReadLog(f.dir, rec.Id, "gotest", 0); err != nil || !strings.Contains(chunk.Text, "remote: the repository is public: .github/workflows/ci.yml / Backend on ") {
		t.Fatalf("the job's log says why it went remote: %+v %v", chunk, err)
	}
	f.waitStatus(t, "local-gotest success ran on github-actions run 42")
	if posted := f.gh.posted(); !slices.Contains(posted, "local-gotest pending the repository is public: waiting for the remote CI (github-actions)") {
		t.Fatalf("the pending status says why: %v", posted)
	}
}

// AC-1: a job placed here stays here in a public repository, and the run asks GitHub nothing.
func TestAJobPlacedLocalRunsHereInAPublicRepository(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", `,"placement":"local"`, "public", "")
	f.greenRun(42, "success")
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceLocal || job.Why != placedHereWhy {
		t.Fatalf("the job stays here, and says so: %+v", job)
	}
	if rec := waitCi(t, f.c, f.dir, started.Id); rec.Status != CiStateSuccess || !f.ranHere("gotest") || f.gh.readCount() != 0 || f.gh.visibilityReadCount() != 0 {
		t.Fatalf("it ran here: %+v", rec)
	}
}

// DS-MC-005: the default by visibility changes what counts as a run of a job, so it is trusted with the commands, once;
// a project whose jobs all stay here is not asked for it.
func TestTheDefaultByVisibilityIsTrustedWithTheCommands(t *testing.T) {
	t.Parallel()
	const run = "github-actions, workflows of origin/develop, by repository visibility"
	overflowOf := func(f *overflowFixture) bool {
		report := molten.ValidatePipeline(f.dir)
		return slices.ContainsFunc(ProjectCommands(canonicalRunDir(f.dir), report.Pipeline), func(c TrustedCommand) bool { return c.Kind == "cioverflow" && c.Run == run })
	}
	if f := makePlacementFixture(t, "", "", "public", ""); !overflowOf(f) {
		t.Error("a job that may go remote by visibility is one of the commands")
	}
	if f := makePlacementFixture(t, "", `,"placement":"remote"`, "public", ""); !overflowOf(f) {
		t.Error("so is one placed remote")
	}
	if f := makePlacementFixture(t, "", `,"placement":"local"`, "public", ""); overflowOf(f) {
		t.Error("a job placed here keeps no job from staying here")
	}
	if f := makePlacementFixture(t, "", `,"needscomputer":true`, "public", ""); overflowOf(f) {
		t.Error("a job that needs this computer neither")
	}
	if f := makePlacementFixture(t, overflowSf, "", "public", ""); overflowOf(f) {
		t.Error("in a SaaSFoundryAI project the switch is the command, not the visibility")
	}
}

// AC-5, DS-MC-005: a placement and a pinned job are trusted with the command that declares them, and a job that says
// neither keeps the hash it was trusted under. The verdict of a job is not its placement's.
func TestAPlacementAndAPinnedJobAreTrustedWithTheCommand(t *testing.T) {
	t.Parallel()
	plain := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./..."}}
	placed := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Placement: "remote"}}
	here := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Placement: "local"}}
	pinned := []TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Pinned: true}}
	hashes := map[string]string{"plain": CommandsHash(plain), "placed": CommandsHash(placed), "here": CommandsHash(here), "pinned": CommandsHash(pinned)}
	for a, ha := range hashes {
		for b, hb := range hashes {
			if a != b && ha == hb {
				t.Errorf("%s and %s are trusted as one", a, b)
			}
		}
	}
	if CommandsHash(plain) != CommandsHash([]TrustedCommand{{Kind: "ci", Id: "gotest", Run: "go test ./...", Placement: "", Pinned: false}}) {
		t.Error("a job with neither keeps its hash")
	}
	pipeline := molten.ValidatePipeline(makePlacementFixture(t, "", `,"placement":"loaded","needscomputer":true`, "", "").dir).Pipeline
	if commands := PipelineCommands(pipeline); commands[0].Placement != "loaded" || !commands[0].Pinned {
		t.Errorf("the pipeline's commands carry them: %+v", commands[0])
	}
	job := molten.PipelineJob{Name: "gotest", PipelineCommand: molten.PipelineCommand{Run: "go test ./..."}}
	moved := job
	moved.Placement, moved.NeedsComputer = molten.PipelinePlacementRemote, true
	if jobHash(job, nil, "") != jobHash(moved, nil, "") {
		t.Error("where a job runs does not change the code its verdict is for")
	}
}

// AC-5: `molten ci placement <job> <placement>` writes that member of the pipeline file and nothing else, and the commands
// are trusted again before the next run.
func TestSettingAPlacementWritesOneMemberAndAsksForTrustAgain(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "", "")
	file := filepath.Join(f.dir, molten.ProjectPipelineFile)
	original := readFile(t, file)
	backend := `"remotejobs":["` + remoteJobName("Backend") + `"]`
	res, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: "remote"})
	if err != nil || !res.Changed || res.Placement != "remote" || res.Untrusted == nil || !res.InProject || res.Folder != canonicalRunDir(f.dir) {
		t.Fatalf("%+v %v", res, err)
	}
	if want := strings.Replace(original, backend, backend+`,"placement":"remote"`, 1); readFile(t, file) != want {
		t.Fatalf("one member added:\n%s", readFile(t, file))
	}
	if !slices.ContainsFunc(res.Untrusted.Commands, func(c TrustedCommand) bool { return c.Id == "gotest" && c.Placement == "remote" }) {
		t.Fatalf("the sheet shows the placement: %+v", res.Untrusted.Commands)
	}
	if start, err := f.c.Start(CiRunRequest{Dir: f.dir}); err != nil || start.Untrusted == nil || start.Run != nil {
		t.Fatalf("nothing runs until the developer trusts it: %+v %v", start, err)
	}
	again, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: "remote"})
	if err != nil || again.Changed || again.Untrusted == nil {
		t.Fatalf("it said so already, and is still not trusted: %+v %v", again, err)
	}
	if err := f.c.trust.Trust(f.dir, res.Untrusted.Hash); err != nil {
		t.Fatal(err)
	}
	if trusted, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: "remote"}); err != nil || trusted.Untrusted != nil {
		t.Fatalf("trusted: %+v %v", trusted, err)
	}
	back, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest"})
	if err != nil || !back.Changed || back.Placement != "" || readFile(t, file) != original {
		t.Fatalf("the default again gives the file back as it was: %+v %v\n%s", back, err, readFile(t, file))
	}
}

func readFile(t *testing.T, file string) string {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// A placement the file contradicts is refused and written nowhere; so is a job the pipeline does not declare.
func TestAPlacementThePipelineContradictsIsRefused(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "", "")
	file := filepath.Join(f.dir, molten.ProjectPipelineFile)
	original := readFile(t, file)
	cases := map[string]struct {
		req  CiPlacementRequest
		code string
	}{
		"remote with no remote job": {CiPlacementRequest{Dir: f.dir, Job: "lint", Placement: "remote"}, "mission.ci.placement.refused"},
		"loaded with no remote job": {CiPlacementRequest{Dir: f.dir, Job: "lint", Placement: "loaded"}, "mission.ci.placement.refused"},
		"an unknown job":            {CiPlacementRequest{Dir: f.dir, Job: "nothing", Placement: "local"}, "mission.ci.placement.noJob"},
		"an unknown placement":      {CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: "sometimes"}, "mission.ci.placement.unknown"},
		"a folder not absolute":     {CiPlacementRequest{Dir: "app", Job: "gotest", Placement: "local"}, ""},
	}
	for name, tc := range cases {
		_, err := f.c.SetPlacement(tc.req)
		if err == nil {
			t.Errorf("%s: accepted", name)
			continue
		}
		if tc.code != "" && !strings.Contains(uimsgCode(err), tc.code) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if readFile(t, file) != original {
		t.Fatalf("nothing was written:\n%s", readFile(t, file))
	}
	if res, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "lint", Placement: "local"}); err != nil || !res.Changed {
		t.Fatalf("a job with no remote job may be placed here: %+v %v", res, err)
	}
}

// The change goes where the caller works: a worktree of the project has its own pipeline file, which travels with its
// branch and is never the project folder's behind the developer's back; a folder of another repository is no checkout of
// the project. The result says that runs apply the change once it is in the project folder.
func TestAPlacementIsWrittenInTheCallersCheckout(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "", "")
	file := filepath.Join(f.dir, molten.ProjectPipelineFile)
	original := readFile(t, file)
	tree := filepath.Join(t.TempDir(), "wt")
	gitIn(t, f.dir, "worktree", "add", "-q", "--detach", tree)
	res, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, From: tree, Job: "gotest", Placement: "local"})
	if err != nil || !res.Changed || res.File != filepath.Join(canonicalRunDir(tree), molten.ProjectPipelineFile) {
		t.Fatalf("%+v %v", res, err)
	}
	if res.InProject || res.Folder != canonicalRunDir(f.dir) {
		t.Fatalf("it says the change applies to runs once it is in the project folder: %+v", res)
	}
	if readFile(t, file) != original || !strings.Contains(readFile(t, filepath.Join(tree, molten.ProjectPipelineFile)), `"placement":"local"`) {
		t.Fatal("the worktree's file changed, the project's did not")
	}
	own, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "lint", Placement: "local"})
	if err != nil || !own.InProject || own.Folder != canonicalRunDir(f.dir) {
		t.Fatalf("written in the project folder itself, it applies to runs at once: %+v %v", own, err)
	}
	foreign := t.TempDir()
	gitIn(t, foreign, "init", "-q", "-b", "develop")
	if _, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, From: foreign, Job: "gotest", Placement: "local"}); err == nil || !strings.Contains(uimsgCode(err), "mission.ci.foreignCheckout") {
		t.Fatalf("another repository's folder: %v", err)
	}
}

// Review of #3014: a run reads the project folder's pipeline file, so the listing describes that file whoever asks, and
// tells apart what a worktree's file says differently instead of presenting it as the next run's placement.
func TestTheListingDescribesTheFileRunsReadAndTellsTheWorktreesApart(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", `,"placement":"remote"`, "", "")
	f.greenRun(42, "success")
	tree := filepath.Join(t.TempDir(), "wt")
	gitIn(t, f.dir, "worktree", "add", "-q", "--detach", tree)
	if _, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, From: tree, Job: "gotest", Placement: "local"}); err != nil {
		t.Fatal(err)
	}
	project, err := f.c.Placements(CiPlacementsRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	from, err := f.c.Placements(CiPlacementsRequest{Dir: f.dir, From: tree})
	if err != nil {
		t.Fatal(err)
	}
	if project.Checkout != "" || project.Jobs[0].InCheckout != nil || project.Jobs[0].Effective != molten.PipelinePlacementRemote {
		t.Fatalf("from the project folder: %+v", project.Jobs[0])
	}
	got := from.Jobs[0]
	if from.Checkout != canonicalRunDir(tree) || got.Placement != "remote" || got.Effective != molten.PipelinePlacementRemote || got.Source != CiSourcePlacement {
		t.Fatalf("from the worktree, the job still goes where the project folder's file says: %+v", from)
	}
	says := got.InCheckout
	if says == nil || says.Placement != "local" || says.NeedsComputer || says.NoteText == nil || says.NoteText.Code != "mission.ci.placement.inCheckout" ||
		says.NoteText.Vars["folder"] != canonicalRunDir(f.dir) || says.NoteText.Parts["what"].Code != "mission.ci.placement.inCheckoutPlaced" ||
		!strings.Contains(says.Note, "in this checkout the job is placed local: runs apply it once it is in "+canonicalRunDir(f.dir)) {
		t.Fatalf("the worktree's own say: %+v", says)
	}
	if from.Jobs[1].InCheckout != nil {
		t.Fatalf("a job the worktree says the same of is not told apart: %+v", from.Jobs[1])
	}
	started := f.start(t)
	if job := jobOf(started, "gotest"); job.Place != CiPlaceRemote || job.Why != placedWhy {
		t.Fatalf("and the next run does what the listing says, not what the worktree says: %+v", job)
	}
	if rec := waitCi(t, f.c, f.dir, started.Id); rec.Status != CiStateSuccess || f.ranHere("gotest") {
		t.Fatalf("gotest ran on the remote CI: %+v", rec)
	}
}

// Review of #3014: the commands a worktree's change asks for trust of are the ones runs will hash once the file is in the
// project folder, and until then the project's runs are not asked anything.
func TestAWorktreesChangeAsksForTrustOnceItIsInTheProjectFolder(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", "", "", "")
	projectFile := filepath.Join(f.dir, molten.ProjectPipelineFile)
	tree := filepath.Join(t.TempDir(), "wt")
	gitIn(t, f.dir, "worktree", "add", "-q", "--detach", tree)
	res, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, From: tree, Job: "gotest", Placement: "local"})
	if err != nil || res.Untrusted == nil || res.InProject {
		t.Fatalf("%+v %v", res, err)
	}
	now, err := f.c.Start(CiRunRequest{Dir: f.dir})
	if err != nil || now.Untrusted != nil || now.Run == nil {
		t.Fatalf("the project folder's file is what it was: a run asks nothing and starts: %+v %v", now, err)
	}
	waitCi(t, f.c, f.dir, now.Run.Id)
	completionWrite(t, projectFile, readFile(t, filepath.Join(tree, molten.ProjectPipelineFile)))
	reached, err := f.c.Start(CiRunRequest{Dir: f.dir})
	if err != nil || reached.Untrusted == nil || reached.Untrusted.Hash != res.Untrusted.Hash {
		t.Fatalf("once the file is there, the run asks for the commands the result named: %+v %v", reached, err)
	}
	if err := f.c.trust.Trust(f.dir, res.Untrusted.Hash); err != nil {
		t.Fatal(err)
	}
	trusted, err := f.c.Start(CiRunRequest{Dir: f.dir, Force: true})
	if err != nil || trusted.Untrusted != nil || trusted.Run == nil {
		t.Fatalf("trusted ahead of the change, the run starts: %+v %v", trusted, err)
	}
	waitCi(t, f.c, f.dir, trusted.Run.Id)
}

// Review of #3014: the decoder keeps a key whatever its case, so a placement written as `Placement` is the one runs read.
// The edit finds it, and a file is written only when it says what was asked.
func TestAPlacementWrittenInAnotherCaseIsTheOneThatChanges(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", `,"Placement":"remote"`, "", "")
	file := filepath.Join(f.dir, molten.ProjectPipelineFile)
	listed := func() CiPlacementJob {
		placements, err := f.c.Placements(CiPlacementsRequest{Dir: f.dir})
		if err != nil {
			t.Fatal(err)
		}
		return placements.Jobs[0]
	}
	if got := listed(); got.Placement != "remote" || got.Effective != molten.PipelinePlacementRemote {
		t.Fatalf("runs read it: %+v", got)
	}
	res, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: "local"})
	if err != nil || !res.Changed || res.Placement != "local" {
		t.Fatalf("%+v %v", res, err)
	}
	if strings.Count(strings.ToLower(readFile(t, file)), `"placement"`) != 1 || listed().Placement != "local" || listed().Effective != molten.PipelinePlacementLocal {
		t.Fatalf("one member, and the job is placed local, as the result says:\n%s", readFile(t, file))
	}
	back, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest"})
	if err != nil || !back.Changed || strings.Contains(strings.ToLower(readFile(t, file)), `"placement"`) || listed().Placement != "" {
		t.Fatalf("the default takes the member away, whatever its case: %+v %v\n%s", back, err, readFile(t, file))
	}
}

func TestAPlacementThatIsThereTwiceIsRefusedAndNothingIsWritten(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, "", `,"placement":"remote","placement":"local"`, "", "")
	file := filepath.Join(f.dir, molten.ProjectPipelineFile)
	original := readFile(t, file)
	for _, placement := range []string{"loaded", ""} {
		if _, err := f.c.SetPlacement(CiPlacementRequest{Dir: f.dir, Job: "gotest", Placement: placement}); err == nil || !strings.Contains(err.Error(), "more than once") {
			t.Errorf("placement %q: %v", placement, err)
		}
	}
	if readFile(t, file) != original {
		t.Fatalf("nothing was written:\n%s", readFile(t, file))
	}
}

// The file is written only when, read as the decoder reads it, it says of the job what was asked.
func TestAPlacementIsWrittenOnlyWhenTheFileSaysIt(t *testing.T) {
	t.Parallel()
	read := func(file string) molten.PipelineReport {
		return molten.ValidatePipelineBytes(t.TempDir(), []byte(file))
	}
	const job = `{"name":"gotest","run":"true","remotejobs":["` + ciWorkflow + ` / Backend"],"placement":"remote"}`
	report := read(`{"schema":1,"name":"P","ci":{"jobs":[` + job + `]}}`)
	if report.Pipeline == nil || !placementApplied(report, "gotest", "remote") {
		t.Fatalf("it says remote: %+v", report)
	}
	if placementApplied(report, "gotest", "local") || placementApplied(report, "gotest", "") || placementApplied(report, "other", "remote") {
		t.Error("another placement, none, or another job is not what the file says")
	}
	if placementApplied(molten.PipelineReport{}, "gotest", "") {
		t.Error("a file that does not read says nothing")
	}
	if placementApplied(read(`{"schema":1,"name":"P","ci":{"jobs":[{"name":"gotest","run":"true"}]}}`), "gotest", "remote") {
		t.Error("no placement is not remote")
	}
}

// Review of #3014: the sheet the developer reviews says where each job goes, from the placement its file gives it and the
// project's switch, and why: never "when this computer is loaded" for a job that goes remote on every run, nor for one that
// always runs here.
func TestTheSheetSaysWhereEachJobGoesAndWhy(t *testing.T) {
	t.Parallel()
	const remote = ciWorkflow + " / Backend"
	loadedHere := ciOverflow{to: molten.SfCiOverflowGithub, trunk: "develop", sf: true}
	cases := map[string]struct {
		cmd      TrustedCommand
		overflow ciOverflow
		code     string
		vars     map[string]string
	}{
		"no remote job, nothing to say": {cmd: TrustedCommand{Kind: "ci", Id: "lint"}, overflow: loadedHere},
		"another kind, nothing to say":  {cmd: TrustedCommand{Kind: "build", Id: "app", Remote: []string{remote}}, overflow: loadedHere},
		"pinned, whatever it says":      {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Pinned: true, Placement: "remote", Remote: []string{remote}}, overflow: loadedHere, code: "pinned"},
		"placed here":                   {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Placement: "local", Remote: []string{remote}}, overflow: loadedHere, code: "local"},
		"the switch could not be read": {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Remote: []string{remote}}, overflow: ciOverflow{err: errors.New("no git"), trunk: "develop", sf: true},
			code: "switchUnknown", vars: map[string]string{"trunk": "develop", "jobs": remote}},
		"SaaSFoundryAI, no ci.overflow": {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Placement: "loaded", Remote: []string{remote}}, overflow: ciOverflow{trunk: "develop", sf: true},
			code: "noOverflow", vars: map[string]string{"trunk": "develop", "jobs": remote}},
		"no working branch known": {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Remote: []string{remote}}, overflow: ciOverflow{},
			code: "noTrunk", vars: map[string]string{"jobs": remote}},
		"placed loaded":  {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Placement: "loaded", Remote: []string{remote}}, overflow: ciOverflow{to: "github", trunk: "develop"}, code: "loadedPlaced", vars: map[string]string{"jobs": remote}},
		"placed remote":  {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Placement: "remote", Remote: []string{remote}}, overflow: ciOverflow{to: "github", trunk: "develop"}, code: "remotePlaced", vars: map[string]string{"jobs": remote}},
		"by ci.overflow": {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Remote: []string{remote}}, overflow: loadedHere, code: "loadedByOverflow", vars: map[string]string{"trunk": "develop", "jobs": remote}},
		"by visibility":  {cmd: TrustedCommand{Kind: "ci", Id: "gotest", Remote: []string{remote}}, overflow: ciOverflow{to: "github", trunk: "develop"}, code: "byVisibility", vars: map[string]string{"jobs": remote}},
	}
	for name, tc := range cases {
		english, text := sheetWhere(tc.cmd, tc.overflow)
		if tc.code == "" {
			if english != "" || text != nil {
				t.Errorf("%s: %q %+v", name, english, text)
			}
			continue
		}
		if text == nil || text.Code != "mission.ci.placement.sheet."+tc.code || english == "" || (len(tc.vars) > 0 && !maps.Equal(text.Vars, tc.vars)) {
			t.Errorf("%s: %q %+v", name, english, text)
		}
	}
}

// The sheet as the pipeline and the project give it, and the hash that the sheet's lines do not enter.
func TestTheSheetOfAProjectsCommandsCarriesEachJobsPlacement(t *testing.T) {
	t.Parallel()
	whereOf := func(f *overflowFixture, job string) (string, *uimsg.Text) {
		report := molten.ValidatePipeline(f.dir)
		for _, command := range ProjectCommands(canonicalRunDir(f.dir), report.Pipeline) {
			if command.Kind == "ci" && command.Id == job {
				return command.Where, command.WhereText
			}
		}
		t.Fatalf("no command for %s", job)
		return "", nil
	}
	public := makePlacementFixture(t, "", "", "public", "")
	if _, text := whereOf(public, "gotest"); text == nil || text.Code != "mission.ci.placement.sheet.byVisibility" {
		t.Errorf("a job with no placement in a project that is no SaaSFoundryAI's: by the visibility rule, loaded or not: %+v", text)
	}
	if where, text := whereOf(public, "lint"); where != "" || text != nil {
		t.Errorf("a job no remote job runs says nothing: %q %+v", where, text)
	}
	noSwitch := makePlacementFixture(t, `{"workflow":{"workingBranch":"develop"}}`, `,"placement":"loaded"`, "public", "")
	if _, text := whereOf(noSwitch, "gotest"); text == nil || text.Code != "mission.ci.placement.sheet.noOverflow" || text.Vars["trunk"] != "develop" {
		t.Errorf("a loaded job in a SaaSFoundryAI project with no ci.overflow always runs here: %+v", text)
	}
	declared := makePlacementFixture(t, overflowSf, "", "public", "")
	if _, text := whereOf(declared, "gotest"); text == nil || text.Code != "mission.ci.placement.sheet.loadedByOverflow" {
		t.Errorf("with ci.overflow, the jobs go remote while the computer is loaded: %+v", text)
	}
	report := molten.ValidatePipeline(public.dir)
	commands := ProjectCommands(canonicalRunDir(public.dir), report.Pipeline)
	bare := slices.Clone(commands)
	for i := range bare {
		bare[i].Where, bare[i].WhereText = "", nil
	}
	if CommandsHash(commands) != CommandsHash(bare) {
		t.Error("the sheet's lines are not trusted: they stay out of the hash")
	}
}

// AC-5: the listing says where each job goes, from where, and why.
func TestThePlacementsListWhereEachJobGoes(t *testing.T) {
	t.Parallel()
	read := func(f *overflowFixture) CiPlacements {
		placements, err := f.c.Placements(CiPlacementsRequest{Dir: f.dir})
		if err != nil {
			t.Fatal(err)
		}
		return placements
	}
	public := read(makePlacementFixture(t, "", "", "public", ""))
	if public.Default != CiDefaultByVisibility || public.Visibility != "public" || public.Overflow {
		t.Errorf("by visibility: %+v", public)
	}
	if got := public.Jobs[0]; got.Name != "gotest" || got.Effective != molten.PipelinePlacementRemote || got.Source != CiSourceVisibility || got.Placement != "" || got.NoteText == nil || got.NoteText.Code != "mission.ci.placement.byPublic" {
		t.Errorf("gotest: %+v", got)
	}
	if got := public.Jobs[1]; got.Effective != molten.PipelinePlacementLocal || got.Source != CiSourceNoRemoteJobs {
		t.Errorf("lint: %+v", got)
	}
	private := read(makePlacementFixture(t, "", "", "private", ""))
	if got := private.Jobs[0]; got.Effective != molten.PipelinePlacementLoaded || got.Source != CiSourceVisibility || private.Visibility != "private" {
		t.Errorf("private: %+v", private)
	}
	unknown := read(makePlacementFixture(t, "", "", "", ""))
	if got := unknown.Jobs[0]; got.Effective != molten.PipelinePlacementLocal || got.Source != CiSourceUnavailable || !strings.Contains(got.Note, "visibility could not be read") || unknown.Visibility != "" {
		t.Errorf("gh cannot say: %+v", unknown)
	}
	sf := read(makePlacementFixture(t, overflowSf, "", "public", ""))
	if sf.Default != CiDefaultBySaaSFoundry || !sf.Overflow || sf.Jobs[0].Effective != molten.PipelinePlacementLoaded || sf.Jobs[0].Source != CiSourceOverflow {
		t.Errorf("SaaSFoundryAI: %+v", sf)
	}
	absent := read(makePlacementFixture(t, `{"workflow":{"workingBranch":"develop"}}`, "", "public", ""))
	if absent.Default != CiDefaultBySaaSFoundry || absent.Overflow || absent.Jobs[0].Effective != molten.PipelinePlacementLocal || absent.Jobs[0].Source != CiSourceOverflow {
		t.Errorf("no ci.overflow: %+v", absent)
	}
	own := read(makePlacementFixture(t, "", `,"placement":"loaded"`, "public", ""))
	if got := own.Jobs[0]; got.Placement != "loaded" || got.Effective != molten.PipelinePlacementLoaded || got.Source != CiSourcePlacement {
		t.Errorf("its own: %+v", got)
	}
	pinned := read(makePlacementFixture(t, "", `,"needscomputer":true,"placement":"remote"`, "public", ""))
	if got := pinned.Jobs[0]; !got.NeedsComputer || got.Effective != molten.PipelinePlacementLocal || got.Source != CiSourceNeedsComputer {
		t.Errorf("pinned: %+v", got)
	}
	if public := read(makePlacementFixture(t, "", `,"placement":"local"`, "public", "")); public.Visibility != "" {
		t.Errorf("a default nobody needed is not read: %+v", public)
	}
}
