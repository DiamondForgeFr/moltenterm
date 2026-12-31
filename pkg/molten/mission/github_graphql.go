// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The collector's GitHub read as one GraphQL query (#2850): the repository's name and address, the open pull requests,
// the releases and the pull requests closed in the window, which `gh repo view`, `gh pr list` (twice) and `gh release
// list` asked in four calls. The panels read the fields of `gh pr list --json` and `gh release list --json`, so the
// answer is turned back into their shape (the functions below), and testdata/github holds what the real gh printed for
// the same GraphQL answers, which github_graphql_test.go compares with.
//
// The selections are gh's own (the same fields, the same limits). Closed pull requests are read with `search`, as gh
// does for --search, but with the legacy ISSUE type and no parentheses around the qualifiers: gh asks the schema which
// types exist before a search (one more call each time) and takes ISSUE_ADVANCED when it can, whose query it wraps in
// parentheses, which the legacy search takes for a term and finds nothing. The same qualifiers find the same pull
// requests (checked against gh's own list of this repository).
//
// canBeRebased is not one of gh's fields (#3188): a GitHub that does not know it gets the query without it
// (collectWithoutRebase).
const githubCollectQuery = `query MoltenGithub($owner:String!,$repo:String!,$prs:Int!,$releases:Int!,$closedQuery:String!,$closed:Int!){
repository(owner:$owner,name:$repo){nameWithOwner,url,
prs:pullRequests(states:OPEN,first:$prs,orderBy:{field:CREATED_AT,direction:DESC}){nodes{...openPr}},
releases(first:$releases,orderBy:{field:CREATED_AT,direction:DESC}){nodes{name,tagName,isDraft,isLatest,isPrerelease,createdAt,publishedAt}}},
merged:search(query:$closedQuery,type:ISSUE,first:$closed){nodes{...on PullRequest{...closedPr}}}}
fragment openPr on PullRequest{number,title,body,author{login,...on User{id,name}},headRefName,baseRefName,headRefOid,baseRefOid,isDraft,isCrossRepository,createdAt,updatedAt,url,mergeable,mergeStateStatus,canBeRebased,reviewDecision,
statusCheckRollup:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename...on StatusContext{context,state,targetUrl,createdAt},...on CheckRun{name,checkSuite{workflowRun{workflow{name}}},status,conclusion,startedAt,completedAt,detailsUrl}}}}}}},
closingIssuesReferences(first:100){nodes{id,number,url,repository{id,name,owner{id,login}}}}}
fragment closedPr on PullRequest{number,title,url,author{login,...on User{id,name}},state,headRefName,headRefOid,baseRefName,isCrossRepository,mergedAt,closedAt,mergedBy{login,...on User{id,name}},mergeCommit{oid},
closingIssuesReferences(first:100){nodes{id,number,url,repository{id,name,owner{id,login}}}},body}`

const (
	githubCollectOpenLimit     = "50"
	githubCollectReleasesLimit = "30"
	// gh prints Go's zero time for a date GitHub left null.
	ghZeroTime = "0001-01-01T00:00:00Z"
)

// githubCollectArgs is the one call of the read: gh fills {owner} and {repo} from the folder's repository, as
// `gh repo view` did.
func githubCollectArgs(dir string, now time.Time) []string {
	since := now.UTC().AddDate(0, 0, -mergedPrsSearchDays).Format("2006-01-02")
	closed := "closed:>=" + since + " sort:updated-desc"
	if target := molten.PrTargetBranch(dir); target != "" {
		closed += " base:" + target
	}
	closed += " repo:{owner}/{repo} state:closed type:pr"
	return []string{"api", "graphql", "-F", "owner={owner}", "-F", "repo={repo}",
		"-F", "prs=" + githubCollectOpenLimit, "-F", "releases=" + githubCollectReleasesLimit, "-F", "closed=" + mergedPrsListLimit,
		"-F", "closedQuery=" + closed, "-f", "query=" + githubCollectQuery}
}

// collectWithoutRebase is the read's arguments without the field an older GitHub Enterprise does not know, which would
// refuse the whole query and leave the panel without its list.
func collectWithoutRebase(args []string) []string {
	rtn := append([]string{}, args...)
	for i, arg := range rtn {
		if strings.HasPrefix(arg, "query=") {
			rtn[i] = strings.Replace(arg, canBeRebasedField+",", "", 1)
		}
	}
	return rtn
}

type ghqNodes struct {
	Nodes []json.RawMessage `json:"nodes"`
}

// The answer of the collector's query. A section GitHub could not answer is null and has an entry in errors, which is
// kept as it came: GitHub's words are English, gh's to show as they are, and a field of ours named message would be one
// a window words.
type ghqCollected struct {
	Data struct {
		Repository *struct {
			NameWithOwner string    `json:"nameWithOwner"`
			Url           string    `json:"url"`
			Prs           *ghqNodes `json:"prs"`
			Releases      *ghqNodes `json:"releases"`
		} `json:"repository"`
		Merged *ghqNodes `json:"merged"`
	} `json:"data"`
	Errors []map[string]any `json:"errors"`
}

// sectionError is what GitHub said for a section of the query (the path of an error starts with the section's name, or
// with "repository" and then the name).
func (a ghqCollected) sectionError(name string) string {
	for _, e := range a.Errors {
		path, _ := e["path"].([]any)
		for i, part := range path {
			if i > 1 {
				break
			}
			if text, ok := part.(string); ok && text == name {
				words, _ := e["message"].(string)
				return words
			}
		}
	}
	return ""
}

func (a ghqCollected) firstError() string {
	if len(a.Errors) == 0 {
		return ""
	}
	words, _ := a.Errors[0]["message"].(string)
	return words
}

type ghqActor struct {
	Login string  `json:"login"`
	Id    string  `json:"id"`
	Name  *string `json:"name"`
}

// actorJson is gh's author: a user has an id; the other actors (a bot, a deleted account) are told apart by having none.
func actorJson(actor *ghqActor) map[string]any {
	if actor == nil {
		return map[string]any{"is_bot": true, "login": "app/"}
	}
	if actor.Id == "" {
		return map[string]any{"is_bot": true, "login": "app/" + actor.Login}
	}
	return map[string]any{"id": actor.Id, "is_bot": false, "login": actor.Login, "name": stringOr(actor.Name, "")}
}

func stringOr(text *string, fallback string) string {
	if text == nil {
		return fallback
	}
	return *text
}

type ghqClosingIssues struct {
	Nodes []struct {
		Id         string `json:"id"`
		Number     int    `json:"number"`
		Url        string `json:"url"`
		Repository struct {
			Id    string `json:"id"`
			Name  string `json:"name"`
			Owner struct {
				Id    string `json:"id"`
				Login string `json:"login"`
			} `json:"owner"`
		} `json:"repository"`
	} `json:"nodes"`
}

func (c ghqClosingIssues) json() []any {
	rtn := make([]any, 0, len(c.Nodes))
	for _, node := range c.Nodes {
		rtn = append(rtn, map[string]any{"id": node.Id, "number": node.Number, "url": node.Url,
			"repository": map[string]any{"id": node.Repository.Id, "name": node.Repository.Name,
				"owner": map[string]any{"id": node.Repository.Owner.Id, "login": node.Repository.Owner.Login}}})
	}
	return rtn
}

type ghqCheck struct {
	Typename    string  `json:"__typename"`
	Name        string  `json:"name"`
	Context     string  `json:"context"`
	State       string  `json:"state"`
	TargetUrl   *string `json:"targetUrl"`
	CreatedAt   *string `json:"createdAt"`
	Status      string  `json:"status"`
	Conclusion  *string `json:"conclusion"`
	StartedAt   *string `json:"startedAt"`
	CompletedAt *string `json:"completedAt"`
	DetailsUrl  *string `json:"detailsUrl"`
	CheckSuite  *struct {
		WorkflowRun *struct {
			Workflow struct {
				Name string `json:"name"`
			} `json:"workflow"`
		} `json:"workflowRun"`
	} `json:"checkSuite"`
}

// ghqRollup is the checks of the pull request's last commit.
type ghqRollup struct {
	Nodes []struct {
		Commit struct {
			StatusCheckRollup *struct {
				Contexts struct {
					Nodes []ghqCheck `json:"nodes"`
				} `json:"contexts"`
			} `json:"statusCheckRollup"`
		} `json:"commit"`
	} `json:"nodes"`
}

// rollupJson is gh's statusCheckRollup: the checks of the head commit, flat. No commit is null, a commit without a
// rollup is an empty list.
func rollupJson(commits *ghqRollup) any {
	if commits == nil || len(commits.Nodes) == 0 {
		return nil
	}
	rtn := []any{}
	rollup := commits.Nodes[0].Commit.StatusCheckRollup
	if rollup == nil {
		return rtn
	}
	for _, check := range rollup.Contexts.Nodes {
		switch check.Typename {
		case "CheckRun":
			workflow := ""
			if check.CheckSuite != nil && check.CheckSuite.WorkflowRun != nil {
				workflow = check.CheckSuite.WorkflowRun.Workflow.Name
			}
			rtn = append(rtn, map[string]any{"__typename": check.Typename, "name": check.Name, "status": check.Status,
				"conclusion": stringOr(check.Conclusion, ""), "workflowName": workflow, "detailsUrl": stringOr(check.DetailsUrl, ""),
				"startedAt": stringOr(check.StartedAt, ghZeroTime), "completedAt": stringOr(check.CompletedAt, ghZeroTime)})
		case "StatusContext":
			rtn = append(rtn, map[string]any{"__typename": check.Typename, "context": check.Context, "state": check.State,
				"targetUrl": stringOr(check.TargetUrl, ""), "startedAt": stringOr(check.CreatedAt, ghZeroTime)})
		}
	}
	return rtn
}

type ghqOpenPr struct {
	Number                  int              `json:"number"`
	Title                   string           `json:"title"`
	Body                    *string          `json:"body"`
	Author                  *ghqActor        `json:"author"`
	HeadRefName             string           `json:"headRefName"`
	BaseRefName             string           `json:"baseRefName"`
	HeadRefOid              string           `json:"headRefOid"`
	BaseRefOid              string           `json:"baseRefOid"`
	IsDraft                 bool             `json:"isDraft"`
	IsCrossRepository       bool             `json:"isCrossRepository"`
	CreatedAt               string           `json:"createdAt"`
	UpdatedAt               string           `json:"updatedAt"`
	Url                     string           `json:"url"`
	Mergeable               string           `json:"mergeable"`
	MergeStateStatus        string           `json:"mergeStateStatus"`
	CanBeRebased            *bool            `json:"canBeRebased"`
	ReviewDecision          *string          `json:"reviewDecision"`
	StatusCheckRollup       *ghqRollup       `json:"statusCheckRollup"`
	ClosingIssuesReferences ghqClosingIssues `json:"closingIssuesReferences"`
}

// openPrsJson is `gh pr list --state open --json prFields`, and rebaseable when GitHub answered it, under REST's name.
func openPrsJson(nodes []json.RawMessage) (json.RawMessage, error) {
	rtn := make([]any, 0, len(nodes))
	for _, raw := range nodes {
		var pr ghqOpenPr
		if err := json.Unmarshal(raw, &pr); err != nil {
			return nil, fmt.Errorf("unreadable pull request: %w", err)
		}
		row := map[string]any{"number": pr.Number, "title": pr.Title, "body": stringOr(pr.Body, ""),
			"author": actorJson(pr.Author), "headRefName": pr.HeadRefName, "baseRefName": pr.BaseRefName,
			"headRefOid": pr.HeadRefOid, "baseRefOid": pr.BaseRefOid, "isDraft": pr.IsDraft,
			"isCrossRepository": pr.IsCrossRepository, "createdAt": pr.CreatedAt, "updatedAt": pr.UpdatedAt, "url": pr.Url,
			"mergeable": pr.Mergeable, "mergeStateStatus": pr.MergeStateStatus, "reviewDecision": stringOr(pr.ReviewDecision, ""),
			"statusCheckRollup": rollupJson(pr.StatusCheckRollup), "closingIssuesReferences": pr.ClosingIssuesReferences.json()}
		if pr.CanBeRebased != nil {
			row["rebaseable"] = *pr.CanBeRebased
		}
		rtn = append(rtn, row)
	}
	out, err := json.Marshal(rtn)
	return out, err
}

type ghqClosedPr struct {
	Number            int       `json:"number"`
	Title             string    `json:"title"`
	Url               string    `json:"url"`
	Author            *ghqActor `json:"author"`
	State             string    `json:"state"`
	HeadRefName       string    `json:"headRefName"`
	HeadRefOid        string    `json:"headRefOid"`
	BaseRefName       string    `json:"baseRefName"`
	IsCrossRepository bool      `json:"isCrossRepository"`
	MergedAt          *string   `json:"mergedAt"`
	ClosedAt          *string   `json:"closedAt"`
	MergedBy          *ghqActor `json:"mergedBy"`
	MergeCommit       *struct {
		Oid string `json:"oid"`
	} `json:"mergeCommit"`
	ClosingIssuesReferences ghqClosingIssues `json:"closingIssuesReferences"`
	Body                    *string          `json:"body"`
}

// closedPrsJson is `gh pr list --state closed --json mergedPrFields`. A search answers with {} for what is not a pull
// request: they are left out.
func closedPrsJson(nodes []json.RawMessage) (json.RawMessage, error) {
	rtn := make([]any, 0, len(nodes))
	for _, raw := range nodes {
		var pr ghqClosedPr
		if err := json.Unmarshal(raw, &pr); err != nil {
			return nil, fmt.Errorf("unreadable pull request: %w", err)
		}
		if pr.Number == 0 {
			continue
		}
		row := map[string]any{"number": pr.Number, "title": pr.Title, "url": pr.Url, "author": actorJson(pr.Author),
			"state": pr.State, "headRefName": pr.HeadRefName, "headRefOid": pr.HeadRefOid, "baseRefName": pr.BaseRefName,
			"isCrossRepository": pr.IsCrossRepository, "mergedAt": nil, "closedAt": stringOr(pr.ClosedAt, ghZeroTime),
			"mergedBy": nil, "mergeCommit": nil, "closingIssuesReferences": pr.ClosingIssuesReferences.json(), "body": stringOr(pr.Body, "")}
		if pr.MergedAt != nil {
			row["mergedAt"] = *pr.MergedAt
		}
		if pr.MergedBy != nil {
			row["mergedBy"] = actorJson(pr.MergedBy)
		}
		if pr.MergeCommit != nil {
			row["mergeCommit"] = map[string]any{"oid": pr.MergeCommit.Oid}
		}
		rtn = append(rtn, row)
	}
	return json.Marshal(rtn)
}

type ghqRelease struct {
	Name         *string `json:"name"`
	TagName      string  `json:"tagName"`
	IsDraft      bool    `json:"isDraft"`
	IsLatest     bool    `json:"isLatest"`
	IsPrerelease bool    `json:"isPrerelease"`
	CreatedAt    string  `json:"createdAt"`
	PublishedAt  *string `json:"publishedAt"`
}

// releasesJson is `gh release list --json releaseFields`.
func releasesJson(nodes []json.RawMessage) (json.RawMessage, error) {
	rtn := make([]any, 0, len(nodes))
	for _, raw := range nodes {
		var release ghqRelease
		if err := json.Unmarshal(raw, &release); err != nil {
			return nil, fmt.Errorf("unreadable release: %w", err)
		}
		rtn = append(rtn, map[string]any{"tagName": release.TagName, "name": stringOr(release.Name, ""), "isDraft": release.IsDraft,
			"isPrerelease": release.IsPrerelease, "isLatest": release.IsLatest, "publishedAt": stringOr(release.PublishedAt, ghZeroTime),
			"createdAt": release.CreatedAt})
	}
	return json.Marshal(rtn)
}

// trimAsked drops the command line from the front of a runner's error ("gh api graphql -F …: HTTP 503"): the query is
// long and the panels show the message.
func trimAsked(err error, args []string) (string, bool) {
	return strings.CutPrefix(err.Error(), "gh "+strings.Join(args, " ")+": ")
}
