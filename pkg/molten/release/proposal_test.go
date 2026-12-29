// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The one set of vectors of the version rule (FR-REL-011, #2915): the Release menu, the next station and `molten release
// plan` read Propose, and the gold's freeze reads NextMilestone, so one table tells what each says. pkg/molten/mission
// reads the same file for the snapshot it hands the window.

type vectorWant struct {
	Tag            string `json:"tag"`
	How            string `json:"how"`
	Source         string `json:"source"`
	CommitsSuggest string `json:"commitssuggest"`
}

type vectorLine struct {
	Version string `json:"version"`
	Name    string `json:"name"`
	Trunk   string `json:"trunk"`
}

type proposalVector struct {
	Name       string          `json:"name"`
	Tags       []string        `json:"tags"`
	Commits    []string        `json:"commits"`
	Milestones []OpenMilestone `json:"milestones"`
	Line       *vectorLine     `json:"line"`
	Override   string          `json:"override"`
	Next       string          `json:"next"`
	// After is the milestone that follows the proposal; absent from a vector that does not say.
	After  *string    `json:"after"`
	Public vectorWant `json:"public"`
	Rc     vectorWant `json:"rc"`
}

type proposalVectors struct {
	Rules   versions.Rules   `json:"rules"`
	Vectors []proposalVector `json:"vectors"`
}

func readProposalVectors(t *testing.T) proposalVectors {
	t.Helper()
	data, err := os.ReadFile("testdata/proposal-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var rtn proposalVectors
	if err := json.Unmarshal(data, &rtn); err != nil {
		t.Fatalf("testdata/proposal-vectors.json: %v", err)
	}
	if len(rtn.Vectors) == 0 {
		t.Fatal("testdata/proposal-vectors.json holds no vector")
	}
	return rtn
}

func (v proposalVector) input(rules versions.Rules) ProposalInput {
	commits := make([]versions.CommitInput, 0, len(v.Commits))
	for _, subject := range v.Commits {
		commits = append(commits, versions.CommitInput{Subject: subject})
	}
	in := ProposalInput{Rules: rules, Tags: v.Tags, Commits: commits, Milestones: v.Milestones, Override: v.Override}
	if v.Line != nil {
		in.Line = &ProposalLine{Version: v.Line.Version, Name: v.Line.Name, Trunk: v.Line.Trunk}
	}
	return in
}

func TestProposeFollowsTheVectors(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	for _, v := range table.Vectors {
		for _, channel := range []string{"public", "rc"} {
			want := v.Public
			if channel == "rc" {
				want = v.Rc
			}
			got := Propose(v.input(table.Rules), channel)
			if got.Tag != want.Tag || got.How != want.How || got.Source != want.Source || got.CommitsSuggest != want.CommitsSuggest {
				t.Errorf("%s (%s): got tag %q how %q source %q commitssuggest %q (%s), want %+v", v.Name, channel, got.Tag, got.How, got.Source, got.CommitsSuggest, got.Reason, want)
			}
			if (want.CommitsSuggest != "") != (got.Mismatch != "") {
				t.Errorf("%s (%s): the note is said exactly when the commits suggest another version: %q", v.Name, channel, got.Mismatch)
			}
		}
	}
}

func TestNextMilestoneFollowsTheVectors(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	for _, v := range table.Vectors {
		got, _ := NextMilestone(v.Milestones, table.Rules, v.Tags)
		title := ""
		if got != nil {
			title = got.Title
		}
		if title != v.Next {
			t.Errorf("%s: the next milestone is %q, want %q", v.Name, title, v.Next)
		}
	}
}

func TestProposeBothNamesTheMilestoneThatFollows(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	checked := 0
	for _, v := range table.Vectors {
		if v.After == nil {
			continue
		}
		checked++
		got := ProposeBoth(v.input(table.Rules))
		title := ""
		if len(got.Following) > 0 {
			title = got.Following[0].Title
		}
		if title != *v.After {
			t.Errorf("%s: the milestone after the proposal is %q, want %q", v.Name, title, *v.After)
		}
	}
	if checked == 0 {
		t.Fatal("no vector says what follows")
	}
}

func TestProposeBothNamesTheTwoMilestonesAfterTheProposalInTheOrderOfTheRule(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	checked := false
	for _, v := range table.Vectors {
		if v.Name != "under a line, the milestone that follows is the one the rule would propose once the line is released" {
			continue
		}
		checked = true
		got := ProposeBoth(v.input(table.Rules))
		var titles []string
		for _, m := range got.Following {
			titles = append(titles, m.Title)
		}
		if strings.Join(titles, " ") != "v1.4.0 v1.5.0" {
			t.Errorf("the milestones after the line: %v, want v1.4.0 then v1.5.0 (v1.3.0 gives way to the finished v1.4.0)", titles)
		}
	}
	if !checked {
		t.Fatal("the vector of the milestones after a line is gone")
	}
}

func TestProposeSaysHowBigTheStepIsFromTheLastRelease(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	for _, v := range table.Vectors {
		switch v.Name {
		case "a finished milestone is the proposal, the commits are a note":
			if got := Propose(v.input(table.Rules), "public"); got.Level != "patch" {
				t.Errorf("v1.0.0 to v1.0.1 is a patch: %q", got.Level)
			}
		case "an open release line carries its version, whatever the milestones and the commits":
			if got := Propose(v.input(table.Rules), "public"); got.Level != "minor" {
				t.Errorf("v1.0.0 to v1.1.0 is a minor version: %q", got.Level)
			}
		case "before the first public release a milestone below the first public number is not the next":
			if got := Propose(v.input(table.Rules), "public"); got.Level != "" {
				t.Errorf("there is no step before the first release: %q", got.Level)
			}
		}
	}
}

func TestProposeSaysBothNumbersWhenTheCommitsNeedMoreThanTheMilestone(t *testing.T) {
	t.Parallel()
	table := readProposalVectors(t)
	for _, v := range table.Vectors {
		switch v.Name {
		case "breaking commits under a patch milestone are said, never dropped":
			got := Propose(v.input(table.Rules), "public")
			want := "the commits since v1.5.0 suggest 2.0.0 (a major version); milestone v1.5.1 declares 1.5.1, which understates the changes: release with --version 2.0.0 to follow the commits"
			if got.Mismatch != want {
				t.Fatalf("mismatch:\n got %q\nwant %q", got.Mismatch, want)
			}
		case "a dated lowest version wins, even over a finished milestone above it (the case of #2971)":
			got := Propose(v.input(table.Rules), "public")
			if got.Reason != "Milestone v1.6.0 is open and due 2026-12-31 (35 open issue(s))." {
				t.Fatalf("reason: %q", got.Reason)
			}
			if got.Mismatch != "the commits since v1.5.0 suggest 1.5.1 (a patch version); milestone v1.6.0 declares 1.6.0" {
				t.Fatalf("both numbers must be said: %q", got.Mismatch)
			}
		case "a milestone is proposed when the commits justify no release":
			got := Propose(v.input(table.Rules), "public")
			if !strings.HasSuffix(got.Reason, "(the commits alone justify no release).") || got.Mismatch != "" {
				t.Fatalf("reason %q, mismatch %q", got.Reason, got.Mismatch)
			}
		case "an open release line carries its version, whatever the milestones and the commits":
			got := Propose(v.input(table.Rules), "public")
			if got.Mismatch != "the commits since v1.0.0 suggest 2.0.0 (a major version); the release line rc-1.1.0 carries 1.1.0" {
				t.Fatalf("mismatch: %q", got.Mismatch)
			}
		}
	}
}

func TestParseMilestonesReadsWhatGithubListsAndNothingElse(t *testing.T) {
	t.Parallel()
	list := ParseMilestones(json.RawMessage(`[{"number":7,"title":"v1.0.1","html_url":"https://m/7","open_issues":2,"due_on":null}]`))
	if len(list) != 1 || list[0].Title != "v1.0.1" || list[0].OpenIssues != 2 || list[0].DueOn != "" {
		t.Fatalf("milestones: %+v", list)
	}
	for _, raw := range []string{``, `null`, `{"message":"Not Found"}`, `nope`} {
		if got := ParseMilestones(json.RawMessage(raw)); len(got) != 0 {
			t.Fatalf("%q reads as %+v", raw, got)
		}
	}
}
