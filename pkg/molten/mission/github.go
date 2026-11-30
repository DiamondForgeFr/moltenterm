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
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The GitHub side of a project, read through the user's own gh (DS-MC-004): Moltenterm stores no token. The JSON
// fields are gh's, passed through untouched, so the panels read them as Notulia's Dev › CI does.

const prFields = "number,title,body,author,headRefName,baseRefName,headRefOid,baseRefOid,isDraft,isCrossRepository,createdAt,updatedAt,url,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,closingIssuesReferences"

// The pull requests closed in the window (plus a day for the time zones): the merged ones are the Reviews view's Recently
// merged (#843); with the closed ones, their heads tell Upcoming a branch whose PR is done (#1088).
const mergedPrFields = "number,title,url,author,state,headRefName,headRefOid,baseRefName,isCrossRepository,mergedAt,closedAt,mergedBy,mergeCommit,closingIssuesReferences,body"
const mergedPrsListLimit = "40"
const mergedPrsSearchDays = ReviewMergedDays + 1
const runFields = "databaseId,workflowName,event,status,conclusion,headBranch,headSha,displayTitle,createdAt,updatedAt,startedAt,url,attempt"
const releaseFields = "tagName,name,isDraft,isPrerelease,isLatest,publishedAt,createdAt"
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

// mergedPrsArgs lists the PRs closed (merged or not) since the window opened, into the declared PR target branch when
// there is one: gh's closed state holds the merged PRs too.
func mergedPrsArgs(dir string, now time.Time) []string {
	since := now.UTC().AddDate(0, 0, -mergedPrsSearchDays).Format("2006-01-02")
	args := []string{"pr", "list", "--state", "closed", "--limit", mergedPrsListLimit, "--search", "closed:>=" + since + " sort:updated-desc", "--json", mergedPrFields}
	if target := molten.PrTargetBranch(dir); target != "" {
		args = append(args, "--base", target)
	}
	return args
}

func isLoggedOutError(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "gh auth login") || strings.Contains(msg, "not logged") || strings.Contains(msg, "authentication")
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

// CollectGithub reads the open pull requests, recent runs, releases and open milestones of the folder's GitHub
// repository. The state says why nothing could be read (gh missing, logged out, not a GitHub repository).
func CollectGithub(ctx context.Context, run Runner, dir string) *GithubSnapshot {
	snap := &GithubSnapshot{State: GithubStateOk, Workflows: ReadWorkflowFiles(dir), Errors: map[string]string{}}
	repo, err := ghJson(ctx, run, dir, "repo", "view", "--json", "nameWithOwner,url")
	if err != nil {
		var missing *MissingProgramError
		switch {
		case errors.As(err, &missing):
			snap.State = GithubStateNoGh
		case isLoggedOutError(err):
			snap.State = GithubStateLoggedOut
		case strings.Contains(strings.ToLower(err.Error()), "no git remotes") || strings.Contains(strings.ToLower(err.Error()), "none of the git remotes"):
			snap.State = GithubStateNoRepo
		default:
			snap.State = GithubStateError
		}
		snap.Message = err.Error()
		return snap
	}
	var info struct {
		NameWithOwner string `json:"nameWithOwner"`
		Url           string `json:"url"`
	}
	json.Unmarshal(repo, &info)
	snap.Repo = info.NameWithOwner
	snap.Url = info.Url
	sections := []struct {
		name   string
		target *json.RawMessage
		args   []string
	}{
		{"prs", &snap.Prs, []string{"pr", "list", "--state", "open", "--limit", "50", "--json", prFields}},
		{"runs", &snap.Runs, []string{"run", "list", "--limit", "30", "--json", runFields}},
		{"releases", &snap.Releases, []string{"release", "list", "--limit", "30", "--json", releaseFields}},
		{"milestones", &snap.Milestones, []string{"api", "repos/{owner}/{repo}/milestones?state=open&per_page=20"}},
		{"merged", &snap.Merged, mergedPrsArgs(dir, time.Now())},
	}
	for _, section := range sections {
		out, err := ghJson(ctx, run, dir, ghRepoArgs(ghRepoRef(snap.Repo, snap.Url), section.args)...)
		if err != nil {
			snap.Errors[section.name] = err.Error()
			continue
		}
		*section.target = out
	}
	return snap
}
