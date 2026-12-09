// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// `gh run list` as a conditional request (#2850). The collector, the CI/CD panel and the branch CI read the runs of a
// project every 20 s to a minute, and each read was two calls counted against the REST quota (the runs, then the workflow
// names). The client asks for the same page of runs through `gh api`, which keeps the ETag, so an unchanged page is a 304
// that costs no quota, and turns the answer into what `gh run list --json` prints. The workflow names are read once and
// kept for a while. A command line the client does not know how to turn (another flag, another field, more than a page)
// runs as gh.
//
// testdata/github/actions_runs.gh.json is what gh 2.106.0 printed for the answers in actions_runs.response.json and
// actions_workflows.response.json; github_runs_test.go compares with it.
const (
	githubWorkflowNamesTtl = 10 * time.Minute
	githubRunsPageMax      = 100
)

// The fields of `gh run list --json` the client knows how to fill.
var ghRunFields = map[string]bool{"databaseId": true, "workflowName": true, "event": true, "status": true, "conclusion": true,
	"headBranch": true, "headSha": true, "displayTitle": true, "createdAt": true, "updatedAt": true, "startedAt": true, "url": true, "attempt": true}

type ghRunList struct {
	repo   string
	branch string
	limit  int
	fields []string
}

// parseGhRunList reads `gh run list --limit N --json A,B [--branch X] [--repo R]`; any other command line is not one the
// client can turn into a REST read.
func parseGhRunList(args []string) (ghRunList, bool) {
	var list ghRunList
	if len(args) < 2 || args[0] != "run" || args[1] != "list" {
		return list, false
	}
	for i := 2; i < len(args); i++ {
		if i+1 >= len(args) {
			return list, false
		}
		value := args[i+1]
		switch args[i] {
		case "--limit", "-L":
			limit, err := strconv.Atoi(value)
			if err != nil || limit < 1 || limit > githubRunsPageMax {
				return list, false
			}
			list.limit = limit
		case "--json":
			list.fields = strings.Split(value, ",")
			for _, field := range list.fields {
				if !ghRunFields[field] {
					return list, false
				}
			}
		case "--branch", "-b":
			list.branch = value
		case "--repo", "-R":
			list.repo = value
		default:
			return list, false
		}
		i++
	}
	return list, list.limit > 0 && len(list.fields) > 0
}

func (l ghRunList) api(endpoint string) []string {
	args := []string{"api", "repos/{owner}/{repo}/actions/" + endpoint}
	if l.repo != "" {
		return ghRepoArgs(l.repo, args)
	}
	return args
}

func (l ghRunList) runsArgs() []string {
	query := url.Values{"exclude_pull_requests": {"true"}, "per_page": {strconv.Itoa(l.limit)}}
	if l.branch != "" {
		query.Set("branch", l.branch)
	}
	return l.api("runs?" + query.Encode())
}

type ghWorkflowNames struct {
	at    time.Time
	names map[int64]string
}

func (g *GithubClient) runList(ctx context.Context, dir string, list ghRunList, asked []string) ([]byte, error) {
	call := classifyGhCall(list.runsArgs())
	out, err := g.readWithHeaders(ctx, dir, call)
	if err != nil {
		return out, namedAsAsked(err, call.args, asked)
	}
	var page struct {
		WorkflowRuns []struct {
			Id           int64   `json:"id"`
			Event        string  `json:"event"`
			Status       string  `json:"status"`
			Conclusion   *string `json:"conclusion"`
			HeadBranch   string  `json:"head_branch"`
			HeadSha      string  `json:"head_sha"`
			DisplayTitle string  `json:"display_title"`
			CreatedAt    string  `json:"created_at"`
			UpdatedAt    string  `json:"updated_at"`
			StartedAt    *string `json:"run_started_at"`
			HtmlUrl      string  `json:"html_url"`
			Attempt      int     `json:"run_attempt"`
			WorkflowId   int64   `json:"workflow_id"`
		} `json:"workflow_runs"`
	}
	if err := json.Unmarshal(out, &page); err != nil {
		return nil, err
	}
	rtn := make([]map[string]any, 0, len(page.WorkflowRuns))
	for _, run := range page.WorkflowRuns {
		row := map[string]any{}
		for _, field := range list.fields {
			switch field {
			case "databaseId":
				row[field] = run.Id
			case "workflowName":
				name, err := g.workflowName(ctx, dir, list, asked, run.WorkflowId)
				if err != nil {
					return nil, err
				}
				row[field] = name
			case "event":
				row[field] = run.Event
			case "status":
				row[field] = run.Status
			case "conclusion":
				row[field] = stringOr(run.Conclusion, "")
			case "headBranch":
				row[field] = run.HeadBranch
			case "headSha":
				row[field] = run.HeadSha
			case "displayTitle":
				row[field] = run.DisplayTitle
			case "createdAt":
				row[field] = run.CreatedAt
			case "updatedAt":
				row[field] = run.UpdatedAt
			case "startedAt":
				row[field] = stringOr(run.StartedAt, ghZeroTime)
			case "url":
				row[field] = run.HtmlUrl
			case "attempt":
				row[field] = run.Attempt
			}
		}
		rtn = append(rtn, row)
	}
	return json.Marshal(rtn)
}

func (g *GithubClient) workflowNamesKey(dir string, list ghRunList) string {
	return dir + "\x00" + list.repo
}

// workflowName is the name gh prints for a run's workflow: the workflow's own, read from the listing of the repository's
// workflows (and, for one the listing lacks, from the workflow itself), "" when GitHub says it does not know it. Both
// reads are kept for githubWorkflowNamesTtl. A read that fails is no answer: it fails the run list, as it fails gh's, and
// nothing is kept, so a blank name never outlives the failure (the branch CI groups runs by their workflow's name).
func (g *GithubClient) workflowName(ctx context.Context, dir string, list ghRunList, asked []string, id int64) (string, error) {
	key := g.workflowNamesKey(dir, list)
	for attempt := 0; attempt < 2; attempt++ {
		if name, found := g.knownWorkflowName(key, id); found {
			return name, nil
		}
		// A read of the names that another reader leads answers its own run, which may not be this one's.
		if _, err := g.single(ctx, "workflows\x00"+key, func() ([]byte, error) {
			return nil, g.readWorkflowNames(ctx, dir, list, asked, key, id)
		}); err != nil {
			return "", err
		}
	}
	name, _ := g.knownWorkflowName(key, id)
	return name, nil
}

func (g *GithubClient) knownWorkflowName(key string, id int64) (string, bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	entry := g.workflows[key]
	if entry == nil || g.now().Sub(entry.at) > githubWorkflowNamesTtl {
		return "", false
	}
	name, found := entry.names[id]
	return name, found
}

func (g *GithubClient) storeWorkflowNames(key string, fresh bool, names map[int64]string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	entry := g.workflows[key]
	if entry == nil || fresh {
		entry = &ghWorkflowNames{at: g.now(), names: map[int64]string{}}
		g.workflows[key] = entry
	}
	for id, name := range names {
		entry.names[id] = name
	}
}

// readWorkflowNames reads the listing of the repository's workflows when the kept one is old, then, for a workflow it
// lacks (removed, or past the first page), the workflow itself, as gh does. GitHub's 404 for a workflow is an answer
// (no name); any other failure is not, and keeps nothing.
func (g *GithubClient) readWorkflowNames(ctx context.Context, dir string, list ghRunList, asked []string, key string, id int64) error {
	g.lock.Lock()
	entry := g.workflows[key]
	listed := entry != nil && g.now().Sub(entry.at) <= githubWorkflowNamesTtl
	g.lock.Unlock()
	if !listed {
		call := classifyGhCall(list.api("workflows?page=1&per_page=100"))
		out, err := g.readWithHeaders(ctx, dir, call)
		if err != nil {
			return namedAsAsked(err, call.args, asked)
		}
		var page struct {
			Workflows []struct {
				Id   int64  `json:"id"`
				Name string `json:"name"`
			} `json:"workflows"`
		}
		if err := json.Unmarshal(out, &page); err != nil {
			return err
		}
		names := map[int64]string{}
		for _, workflow := range page.Workflows {
			names[workflow.Id] = workflow.Name
		}
		g.storeWorkflowNames(key, true, names)
		if _, found := names[id]; found {
			return nil
		}
	}
	var workflow struct {
		Name string `json:"name"`
	}
	call := classifyGhCall(list.api("workflows/" + strconv.FormatInt(id, 10)))
	out, err := g.readWithHeaders(ctx, dir, call)
	switch {
	case err == nil:
		if err := json.Unmarshal(out, &workflow); err != nil {
			return err
		}
	case strings.Contains(err.Error(), "HTTP 404"):
	default:
		return namedAsAsked(err, call.args, asked)
	}
	g.storeWorkflowNames(key, false, map[int64]string{id: workflow.Name})
	return nil
}
