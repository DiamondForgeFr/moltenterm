// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The version the next release carries, in the snapshot (FR-REL-011): the one rule of `molten release plan` (release.Propose),
// read from what the snapshot already holds, so that the Release menu and the next station of the window word it and decide
// nothing. It makes no call of its own: the tags, the commits since the last public release and the open milestones are
// the snapshot's, and so is the line. The milestones are the first page the collector reads (github.go): a project with more
// open milestones than that finds its next one in the plan, which pages through them all.

// proposalsOf reads the proposal of both channels from a snapshot; nil while the snapshot holds no git part.
func proposalsOf(snap Snapshot) *release.Proposals {
	g := snap.Git
	if g == nil {
		return nil
	}
	tags := make([]string, 0, len(g.Tags))
	for _, tag := range g.Tags {
		tags = append(tags, tag.Name)
	}
	commits := make([]versions.CommitInput, 0, len(g.SincePublic))
	for _, c := range g.SincePublic {
		commits = append(commits, versions.CommitInput{Subject: c.Subject})
	}
	in := release.ProposalInput{
		Rules:   versions.Rules{TagPrefix: g.TagPrefix, FirstPublic: g.FirstPublic, RcFormat: g.RcFormat},
		Tags:    tags,
		Commits: commits,
	}
	if snap.Github != nil {
		in.Milestones = release.ParseMilestones(snap.Github.Milestones)
	}
	if snap.Line != nil {
		in.Line = &release.ProposalLine{Version: snap.Line.Version, Name: snap.Line.Name, Trunk: snap.Line.Trunk}
	}
	return release.ProposeBoth(in)
}

// keepProposals stores the proposal with the project, as keepLine does the line, so that a window that asks gets it
// without waiting for the next refresh.
func (c *Collector) keepProposals(dir string, proposals *release.Proposals) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if state := c.projects[dir]; state != nil {
		state.snap.NextRelease = proposals
	}
}
