// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// The GitHub side of a project, read through the user's own gh (DS-MC-004): Moltenterm stores no token. The JSON
// fields are gh's, passed through untouched, so the panels read them as Notulia's Dev › CI does.

const prFields = "number,title,body,author,headRefName,baseRefName,headRefOid,baseRefOid,isDraft,isCrossRepository,createdAt,updatedAt,url,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,closingIssuesReferences"

// The pull requests closed in the window (plus a day for the time zones): the merged ones are the Reviews view's Recently
// merged (#843); with the closed ones, their heads tell Upcoming a branch whose PR is done (#1088).
const mergedPrsListLimit = "40"
const mergedPrsSearchDays = ReviewMergedDays + 1
const runFields = "databaseId,workflowName,event,status,conclusion,headBranch,headSha,displayTitle,createdAt,updatedAt,startedAt,url,attempt"
const maxWorkflowFileBytes = 256 * 1024

const (
	GithubStateOk        = "ok"
	GithubStateNoGh      = "nogh"
	GithubStateLoggedOut = "loggedout"
	GithubStateNoRepo    = "norepo"
	GithubStateError     = "error"
)

type WorkflowFile struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

type GithubSnapshot struct {
	State      string          `json:"state"`
	Message    string          `json:"message,omitempty"`
	Repo       string          `json:"repo,omitempty"`
	Url        string          `json:"url,omitempty"`
	Prs        json.RawMessage `json:"prs,omitempty"`
	Runs       json.RawMessage `json:"runs,omitempty"`
	Releases   json.RawMessage `json:"releases,omitempty"`
	Milestones json.RawMessage `json:"milestones,omitempty"`
	// The PRs merged in the last days (#843).
	Merged    json.RawMessage `json:"merged,omitempty"`
	Workflows []WorkflowFile  `json:"workflows"`
	// Sections that failed while the others worked, by name.
	Errors map[string]string `json:"errors,omitempty"`
}

// ReadWorkflowFiles reads `.github/workflows/*.yml|yaml` from the project folder: the scheduled jobs and their crons
// come from there, not from GitHub.
func ReadWorkflowFiles(dir string) []WorkflowFile {
	files := []WorkflowFile{}
	entries, err := os.ReadDir(filepath.Join(dir, ".github", "workflows"))
	if err != nil {
		return files
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !(strings.HasSuffix(name, ".yml") || strings.HasSuffix(name, ".yaml")) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, ".github", "workflows", name))
		if err != nil || len(data) > maxWorkflowFileBytes {
			continue
		}
		files = append(files, WorkflowFile{Name: name, Text: string(data)})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name < files[j].Name })
	return files
}

func ghJson(ctx context.Context, run Runner, dir string, args ...string) (json.RawMessage, error) {
	out, err := run(ctx, dir, "gh", args...)
	if err != nil {
		return nil, err
	}
	if !json.Valid(out) {
		return nil, errors.New("gh " + strings.Join(args[:min(2, len(args))], " ") + ": unreadable answer")
	}
	return json.RawMessage(out), nil
}

// ghRepoRef is the repository as gh's --repo takes it: OWNER/REPO on github.com, HOST/OWNER/REPO elsewhere.
func ghRepoRef(nameWithOwner string, webUrl string) string {
	if nameWithOwner == "" {
		return ""
	}
	parsed, err := url.Parse(webUrl)
	if err != nil || parsed.Host == "" || strings.EqualFold(parsed.Host, "github.com") {
		return nameWithOwner
	}
	return parsed.Host + "/" + nameWithOwner
}

// ghRepoArgs names the repository gh reads (FR-REV-001-AC6), as pkg/molten/release's ghArgs does: once `gh repo view`
// resolved it, no later call lets gh pick a remote again (a fork's upstream remote is resolved before origin).
func ghRepoArgs(repoRef string, args []string) []string {
	if repoRef == "" || len(args) == 0 {
		return args
	}
	if args[0] != "api" {
		return append(append([]string{}, args...), "--repo", repoRef)
	}
	parts := strings.Split(repoRef, "/")
	ownerRepo := strings.Join(parts[max(0, len(parts)-2):], "/")
	rtn := make([]string, 0, len(args)+2)
	for _, arg := range args {
		rtn = append(rtn, strings.ReplaceAll(arg, "{owner}/{repo}", ownerRepo))
	}
	if len(parts) == 3 {
		rtn = append(rtn, "--hostname", parts[0])
	}
	return rtn
}

func isLoggedOutError(err error) bool {
	return isLoggedOutText(strings.ToLower(err.Error()))
}

func isLoggedOutText(lower string) bool {
	return strings.Contains(lower, "gh auth login") || strings.Contains(lower, "not logged") || strings.Contains(lower, "authentication")
}

// githubFailure is the state and the message of a collection that read nothing: gh missing, logged out, not a GitHub
// repository, or GitHub did not answer. The message is gh's own, without the long command line the runner puts first.
func githubFailure(err error, args []string) (string, string) {
	var missing *MissingProgramError
	text, trimmed := trimAsked(err, args)
	lower := strings.ToLower(text)
	state := GithubStateError
	switch {
	case errors.As(err, &missing):
		state = GithubStateNoGh
	case isLoggedOutText(lower):
		state = GithubStateLoggedOut
	case strings.Contains(lower, "no git remotes") || strings.Contains(lower, "none of the git remotes"):
		state = GithubStateNoRepo
	}
	if trimmed {
		return state, "gh api graphql: " + text
	}
	return state, text
}

// KeepLastGithub carries the last good read of a repository over a failed one (#1808): a GitHub outage (HTTP 503 on
// `gh repo view`) or one failed section must not empty the panels that read the snapshot, such as the next station's
// milestones. The new read's state, message and errors stay, so the panels can still say GitHub did not answer. A
// definite answer (gh missing, signed out, no GitHub repository) keeps nothing.
func KeepLastGithub(prev *GithubSnapshot, next *GithubSnapshot) *GithubSnapshot {
	if next == nil || prev == nil || prev.Repo == "" {
		return next
	}
	if next.State != GithubStateOk && next.State != GithubStateError {
		return next
	}
	if next.State == GithubStateOk && next.Repo != prev.Repo {
		return next
	}
	rtn := *next
	if rtn.State == GithubStateError {
		rtn.Repo, rtn.Url = prev.Repo, prev.Url
	}
	keep := func(cur json.RawMessage, last json.RawMessage) json.RawMessage {
		if cur == nil {
			return last
		}
		return cur
	}
	rtn.Prs = keep(rtn.Prs, prev.Prs)
	rtn.Runs = keep(rtn.Runs, prev.Runs)
	rtn.Releases = keep(rtn.Releases, prev.Releases)
	rtn.Milestones = keep(rtn.Milestones, prev.Milestones)
	rtn.Merged = keep(rtn.Merged, prev.Merged)
	return &rtn
}

// CollectGithub reads the open pull requests, recent runs, releases, open milestones and recently closed pull requests of
// the folder's GitHub repository. The state says why nothing could be read (gh missing, logged out, not a GitHub
// repository).
//
// One GraphQL query reads the repository, the open and closed pull requests and the releases (#2850). The runs and the
// milestones stay REST reads: GraphQL cannot give a run's title, attempt and start, nor a milestone's counts the way the
// panels read them, and the REST reads are conditional (GithubClient), so an unchanged answer costs no quota.
func CollectGithub(ctx context.Context, run Runner, dir string) *GithubSnapshot {
	return collectGithubAt(ctx, run, dir, time.Now())
}

// noRebaseField: the projects whose GitHub does not know canBeRebased, for the session.
var noRebaseField sync.Map

// refusesRebaseField: GitHub refused the query for that field alone. gh's error starts with the command line, which
// holds the field's name whatever went wrong, so what names it is read in GitHub's own answer first.
func refusesRebaseField(out []byte, err error) bool {
	var answer ghqCollected
	if json.Unmarshal(out, &answer) == nil {
		if answer.Data.Repository != nil {
			return false
		}
		for _, e := range answer.Errors {
			words, _ := e["message"].(string)
			if unknownField(words, canBeRebasedField) {
				return true
			}
		}
	}
	if err == nil {
		return false
	}
	return unknownField(err.Error(), "'"+canBeRebasedField+"'")
}

func collectGithubAt(ctx context.Context, run Runner, dir string, now time.Time) *GithubSnapshot {
	snap := &GithubSnapshot{State: GithubStateOk, Workflows: ReadWorkflowFiles(dir), Errors: map[string]string{}}
	args := githubCollectArgs(dir, now)
	if _, refused := noRebaseField.Load(dir); refused {
		args = collectWithoutRebase(args)
	}
	out, err := run(ctx, dir, "gh", args...)
	if refusesRebaseField(out, err) {
		noRebaseField.Store(dir, true)
		args = collectWithoutRebase(args)
		out, err = run(ctx, dir, "gh", args...)
	}
	// GraphQL reports a section it could not read in errors, next to the others' data, and gh then exits with a failure:
	// what it printed is still read.
	var answer ghqCollected
	if json.Unmarshal(out, &answer) != nil || answer.Data.Repository == nil {
		if err == nil {
			message := answer.firstError()
			if message == "" {
				message = "unreadable answer"
			}
			err = errors.New("gh api graphql: " + message)
		}
		snap.State, snap.Message = githubFailure(err, args)
		return snap
	}
	repo := answer.Data.Repository
	snap.Repo = repo.NameWithOwner
	snap.Url = repo.Url
	sections := []struct {
		name    string
		target  *json.RawMessage
		nodes   *ghqNodes
		convert func([]json.RawMessage) (json.RawMessage, error)
	}{
		{"prs", &snap.Prs, repo.Prs, openPrsJson},
		{"releases", &snap.Releases, repo.Releases, releasesJson},
		{"merged", &snap.Merged, answer.Data.Merged, closedPrsJson},
	}
	for _, section := range sections {
		if section.nodes == nil {
			snap.Errors[section.name] = githubSectionError(answer.sectionError(section.name), err, args)
			continue
		}
		converted, convertErr := section.convert(section.nodes.Nodes)
		if convertErr != nil {
			snap.Errors[section.name] = convertErr.Error()
			continue
		}
		*section.target = converted
	}
	restSections := []struct {
		name   string
		target *json.RawMessage
		args   []string
	}{
		{"runs", &snap.Runs, []string{"run", "list", "--limit", "30", "--json", runFields}},
		{"milestones", &snap.Milestones, []string{"api", "repos/{owner}/{repo}/milestones?state=open&per_page=20"}},
	}
	for _, section := range restSections {
		out, err := ghJson(ctx, run, dir, ghRepoArgs(ghRepoRef(snap.Repo, snap.Url), section.args)...)
		if err != nil {
			snap.Errors[section.name] = err.Error()
			continue
		}
		*section.target = out
	}
	return snap
}

// githubSectionError says why a section of the query is missing: GitHub's message for it, else the call's own failure.
func githubSectionError(message string, err error, args []string) string {
	if message != "" {
		return message
	}
	if err != nil {
		text, _ := trimAsked(err, args)
		return text
	}
	return "GitHub gave no answer for it"
}
