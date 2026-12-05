// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The git side of a project, as Notulia's Dev › Timeline reads it (dev_git_timeline), with the branch names taken
// from the project instead of being fixed. The collector's read is in git_read.go.

const trunkLogLimit = 300
const branchLogLimit = 150
const maxBranches = 60

// The branches an agent tool names after its worktree (Claude Code's Agent tool: worktree-agent-<id>).
const agentTreePrefix = "worktree-agent-"
const maxAhead = 400
const maxSincePublic = 500
const defaultTagPrefix = "v"
const defaultNotesPath = "releases/{tag}.md"

// Only the newest tags have their notes looked up in git when the checkout lacks the file: the overview shows the last
// ones.
const notesFromTagLimit = 6

// The line map (FR-MC-022) reads the trunk's merges: at most this many, each walked back over at most this many of the
// merged branch's own commits, inside one read of the trunk's history this long.
const maxMerges = 60
const maxMergeCommits = 150
const mergeLogLimit = 4000

// The newest tags get their trunk source computed (#1727): one git call each, the older stations are listed, not drawn.
const maxTagSources = 30

type Commit struct {
	Sha     string `json:"sha"`
	Date    string `json:"date"`
	Subject string `json:"subject"`
	// Only on the long-lived branches' commits: the line map finds merges (several parents) and the copies a rebased
	// or cherry-picked release branch holds (same subject and author date) from them.
	Parents    []string `json:"parents,omitempty"`
	AuthorDate string   `json:"authordate,omitempty"`
}

type ForkPoint struct {
	Sha  string `json:"sha"`
	Date string `json:"date"`
}

type Branch struct {
	Name    string     `json:"name"`
	Sha     string     `json:"sha"`
	Date    string     `json:"date"`
	Commits []Commit   `json:"commits"`
	Fork    *ForkPoint `json:"fork"`
	// AgentTree: a branch an agent tool made for its worktree (worktree-agent-…), kept because it holds commits of its
	// own (#1123).
	AgentTree bool `json:"agenttree,omitempty"`
	// The linked worktree that has the branch checked out, the main checkout aside (#1133): shown on hover only, the
	// row names the branch.
	Worktree string `json:"worktree,omitempty"`
}

// Merge is a branch merged into the trunk by a merge commit, read back from the commit's second parent: where the
// branch left the trunk, how many commits of its own it brought and when the first of them was written. A project
// that rebases or squashes has none; the line map infers its branches from the trunk's commits instead.
type Merge struct {
	Sha     string     `json:"sha"`
	Date    string     `json:"date"`
	Subject string     `json:"subject"`
	Fork    *ForkPoint `json:"fork"`
	Commits int        `json:"commits"`
	// The earliest author date among the branch's own commits; empty when none could be read.
	FirstDate string `json:"firstdate,omitempty"`
}

type Tag struct {
	Name          string `json:"name"`
	Sha           string `json:"sha"`
	Date          string `json:"date"`
	Notes         string `json:"notes,omitempty"`
	NotesInternal string `json:"notesinternal,omitempty"`
	// Source is the newest commit of the trunk's first-parent history that the tag contains (#1727): what the line
	// map's station connects to. Empty when none of the trunk's commits read is in the tag, or the tag was not looked at.
	Source string `json:"source,omitempty"`
}

type GitSnapshot struct {
	Trunk   string `json:"trunk"`
	Release string `json:"release"`
	// Where each name was read (molten.BranchFrom…): the settings, SaaSFoundry, or git alone (#2556).
	TrunkFrom   string `json:"trunkfrom,omitempty"`
	ReleaseFrom string `json:"releasefrom,omitempty"`
	// The project settings declare its versions or its releases; a project without them and without a tag has no
	// version scheme, and the panels invent no next version (#2556).
	VersionsDeclared bool     `json:"versionsdeclared,omitempty"`
	Current          string   `json:"current,omitempty"`
	RemoteUrl        string   `json:"remoteurl,omitempty"`
	Branches         []Branch `json:"branches"`
	Tags             []Tag    `json:"tags"`
	Merges           []Merge  `json:"merges"`
	Ahead            []Commit `json:"ahead"`
	LastPublic       string   `json:"lastpublic,omitempty"`
	SincePublic      []Commit `json:"sincepublic"`
	FetchError       string   `json:"fetcherror,omitempty"`
	// The project's release tags start with it (versions.tagprefix).
	TagPrefix string `json:"tagprefix"`
	// versions.firstpublic: tags below its first candidate are not the project's releases.
	FirstPublic string `json:"firstpublic,omitempty"`
	// versions.rcformat: how the next release candidates are numbered (#1155).
	RcFormat string `json:"rcformat,omitempty"`
}

// ProjectBranches are the two long-lived branches (molten.ProjectBranches).
type ProjectBranches = molten.ProjectBranches

func readJson(path string, target any) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return json.Unmarshal(data, target) == nil
}

// ConfiguredBranches reads the branch names the project declares (molten.ConfiguredBranches).
func ConfiguredBranches(dir string) ProjectBranches {
	return molten.ConfiguredBranches(dir)
}

type gitReader struct {
	ctx context.Context
	run Runner
	dir string
	// versions.tagprefix and versions.notes, or their defaults.
	tagPrefix string
	notes     string
	rules     versions.Rules
}

// ConfiguredVersions reads versions.tagprefix and versions.notes from the pipeline, or their defaults.
func ConfiguredVersions(dir string) (string, string) {
	var pipeline struct {
		Versions struct {
			TagPrefix string `json:"tagprefix"`
			Notes     string `json:"notes"`
		} `json:"versions"`
	}
	readJson(filepath.Join(dir, ".molten", "project.json"), &pipeline)
	prefix, notes := pipeline.Versions.TagPrefix, pipeline.Versions.Notes
	if prefix == "" {
		prefix = defaultTagPrefix
	}
	if notes == "" || !strings.Contains(notes, "{tag}") {
		notes = defaultNotesPath
	}
	return prefix, notes
}

// ConfiguredRules reads the project's numbering rules (versions.tagprefix, versions.firstpublic, versions.rcformat).
func ConfiguredRules(dir string) versions.Rules {
	var pipeline struct {
		Versions versions.Rules `json:"versions"`
	}
	readJson(filepath.Join(dir, ".molten", "project.json"), &pipeline)
	rules := pipeline.Versions
	if rules.TagPrefix == "" {
		rules.TagPrefix = defaultTagPrefix
	}
	return rules
}

func (g *gitReader) out(args ...string) (string, error) {
	out, err := g.run(g.ctx, g.dir, "git", args...)
	return strings.TrimRight(string(out), "\n"), err
}

func (g *gitReader) lines(args ...string) []string {
	out, err := g.out(args...)
	if err != nil || out == "" {
		return nil
	}
	return strings.Split(out, "\n")
}

func (g *gitReader) refExists(ref string) bool {
	_, err := g.out("rev-parse", "--verify", "--quiet", ref+"^{commit}")
	return err == nil
}

// The remote branch when there is one: the panels show what is shared, local work shows as branches.
func (g *gitReader) refOf(name string) string {
	if name == "" {
		return ""
	}
	if g.refExists("origin/" + name) {
		return "origin/" + name
	}
	if g.refExists(name) {
		return name
	}
	return ""
}

func parseCommits(lines []string) []Commit {
	commits := []Commit{}
	for _, line := range lines {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		commits = append(commits, Commit{Sha: parts[0], Date: parts[1], Subject: parts[2]})
	}
	return commits
}

const commitFormat = "--format=%H%x09%cI%x09%s"

const historyFormat = "--format=%H%x09%cI%x09%aI%x09%P%x09%s"

// parseHistory reads commits logged with historyFormat: with their parents and author date.
func parseHistory(lines []string) []Commit {
	commits := []Commit{}
	for _, line := range lines {
		parts := strings.SplitN(line, "\t", 5)
		if len(parts) < 5 {
			continue
		}
		commits = append(commits, Commit{
			Sha:        parts[0],
			Date:       parts[1],
			AuthorDate: parts[2],
			Parents:    strings.Fields(parts[3]),
			Subject:    parts[4],
		})
	}
	return commits
}

// IsPrereleaseTag is Notulia's rule: a release candidate is a version with a suffix (v1.2.0-3), read after the
// project's tag prefix (which may itself hold a dash, as release-1.2.0).
func IsPrereleaseTag(name string, prefix string) bool {
	return strings.Contains(strings.TrimPrefix(name, prefix), "-")
}

// worktrees maps each branch checked out in a linked worktree to the worktree's folder; the main checkout, listed
// first, is the project itself.
func (g *gitReader) worktrees() map[string]string {
	rtn := map[string]string{}
	path := ""
	first := true
	for _, line := range g.lines("worktree", "list", "--porcelain") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			if path != "" {
				first = false
			}
			path = p
			continue
		}
		if ref, ok := strings.CutPrefix(line, "branch refs/heads/"); ok && !first && path != "" {
			rtn[ref] = path
		}
	}
	return rtn
}

// GitHubWebUrl turns an origin URL into the repository's web address, for links; empty when it is not GitHub.
func GitHubWebUrl(remote string) string {
	remote = strings.TrimSpace(remote)
	remote = strings.TrimSuffix(remote, ".git")
	switch {
	case strings.HasPrefix(remote, "git@github.com:"):
		return "https://github.com/" + strings.TrimPrefix(remote, "git@github.com:")
	case strings.HasPrefix(remote, "ssh://git@github.com/"):
		return "https://github.com/" + strings.TrimPrefix(remote, "ssh://git@github.com/")
	case strings.HasPrefix(remote, "https://github.com/"):
		return remote
	}
	return ""
}

func (g *gitReader) query() molten.GitQuery {
	return func(args ...string) (string, bool) {
		out, err := g.out(args...)
		return strings.TrimSpace(out), err == nil
	}
}

// versionsDeclared: the project settings say how its versions are numbered or released (versions, release in
// .molten/project.json); otherwise only its tags do, and a project that never tagged has no next version to show.
func versionsDeclared(dir string) bool {
	var pipeline struct {
		Versions json.RawMessage `json:"versions"`
		Release  json.RawMessage `json:"release"`
	}
	if !readJson(filepath.Join(dir, molten.ProjectPipelineFile), &pipeline) {
		return false
	}
	declared := func(raw json.RawMessage) bool {
		text := strings.TrimSpace(string(raw))
		return text != "" && text != "null" && text != "{}"
	}
	return declared(pipeline.Versions) || declared(pipeline.Release)
}
