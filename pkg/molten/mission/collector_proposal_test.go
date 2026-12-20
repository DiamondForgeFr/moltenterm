// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The snapshot's proposal (FR-REL-011, #2915) is the rule of `molten release plan`: it reads the table of vectors that
// pkg/molten/release tests Propose with, and the window gets what that table says.

type snapshotVectorWant struct {
	Tag            string `json:"tag"`
	How            string `json:"how"`
	Source         string `json:"source"`
	CommitsSuggest string `json:"commitssuggest"`
}

type snapshotVector struct {
	Name       string                  `json:"name"`
	Tags       []string                `json:"tags"`
	Commits    []string                `json:"commits"`
	Milestones []release.OpenMilestone `json:"milestones"`
	Line       *struct {
		Version string `json:"version"`
		Name    string `json:"name"`
		Trunk   string `json:"trunk"`
	} `json:"line"`
	Override string             `json:"override"`
	Public   snapshotVectorWant `json:"public"`
	Rc       snapshotVectorWant `json:"rc"`
}

func TestSnapshotProposalFollowsTheSharedVectors(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile(filepath.Join("..", "release", "testdata", "proposal-vectors.json"))
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Rules   versions.Rules   `json:"rules"`
		Vectors []snapshotVector `json:"vectors"`
	}
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, v := range table.Vectors {
		// The window never asks for a version of its own: `--version` is the command line's.
		if v.Override != "" {
			continue
		}
		checked++
		git := &GitSnapshot{TagPrefix: table.Rules.TagPrefix, FirstPublic: table.Rules.FirstPublic}
		for _, tag := range v.Tags {
			git.Tags = append(git.Tags, Tag{Name: tag})
		}
		for _, subject := range v.Commits {
			git.SincePublic = append(git.SincePublic, Commit{Subject: subject})
		}
		milestones, err := json.Marshal(v.Milestones)
		if err != nil {
			t.Fatal(err)
		}
		snap := Snapshot{Git: git, Github: &GithubSnapshot{Milestones: milestones}}
		if v.Line != nil {
			snap.Line = &release.LineFacts{Version: v.Line.Version, Name: v.Line.Name, Trunk: v.Line.Trunk}
		}
		got := proposalsOf(snap)
		if got == nil {
			t.Errorf("%s: no proposal", v.Name)
			continue
		}
		for channel, pair := range map[string]struct {
			got  release.Proposal
			want snapshotVectorWant
		}{"public": {got.Public, v.Public}, "rc": {got.Rc, v.Rc}} {
			if pair.got.Tag != pair.want.Tag || pair.got.How != pair.want.How || pair.got.Source != pair.want.Source || pair.got.CommitsSuggest != pair.want.CommitsSuggest {
				t.Errorf("%s (%s): got tag %q how %q source %q commitssuggest %q, want %+v", v.Name, channel, pair.got.Tag, pair.got.How, pair.got.Source, pair.got.CommitsSuggest, pair.want)
			}
		}
		if (got.Public.How == release.HowMilestone) != (got.Milestone != nil) {
			t.Errorf("%s: the milestone is handed over exactly when the number comes from it: %+v", v.Name, got.Milestone)
		}
	}
	if checked == 0 {
		t.Fatal("no vector was checked")
	}
}

func TestSnapshotHoldsNoProposalWithoutGit(t *testing.T) {
	t.Parallel()
	if got := proposalsOf(Snapshot{}); got != nil {
		t.Fatalf("a snapshot with no git part proposes nothing: %+v", got)
	}
}

func TestCollectorHandsTheLinesVersionToTheSnapshotAsTheNextRelease(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.openLine(t)
	lc := makeLineCollector(t)

	snap := lc.read(t, l.dir)
	next := snap.NextRelease
	if next == nil || next.Public.How != release.HowLine || next.Public.Base != "1.2.0" || next.Public.Source != "rc-1.2.0" {
		t.Fatalf("the open line is the next release: %+v", next)
	}
	if next.Rc.How != release.HowLine || next.Rc.Base != "1.2.0" {
		t.Fatalf("both channels carry the line's version: %+v", next.Rc)
	}
}
