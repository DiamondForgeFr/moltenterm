// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The milestone a release ships: reported when the release starts, closed once a public release is published. Its
// open issues are a warning for a release without a line (FR-REL-002), but they block freezing the milestone on its release
// line (FR-REL-006, developer decision of #2963) and, once the line is frozen, the public release of that line
// (FR-REL-011, developer decision of 2026-12-15): OpenIssuesRefusal is that one rule, so that freezing and releasing
// apply it the same way. A release candidate leaves with them listed as a warning.

const maxMilestoneIssues = 100

var milestonePrefixRegex = regexp.MustCompile(`^milestone\s+`)
var milestoneVersionPrefixRegex = regexp.MustCompile(`^v(\d)`)
var milestoneLineRegex = regexp.MustCompile(`^\d+(\.\d+)?$`)

type MilestoneIssue struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Url    string `json:"url"`
	// When it was opened (RFC 3339) and who is on it: what tells an old ticket from one opened while testing.
	CreatedAt string   `json:"createdat,omitempty"`
	Assignees []string `json:"assignees,omitempty"`
}

type Milestone struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Url    string `json:"url"`
	// GitHub's count of open issues and pull requests in it.
	OpenCount int              `json:"opencount"`
	Issues    []MilestoneIssue `json:"issues"`
}

// OpenMilestone is an open milestone of the repository as GitHub lists it.
type OpenMilestone struct {
	Number     int    `json:"number"`
	Title      string `json:"title"`
	HtmlUrl    string `json:"html_url"`
	OpenIssues int    `json:"open_issues"`
	// ISO 8601, "" when the milestone has no due date.
	DueOn string `json:"due_on"`
}

type githubMilestone = OpenMilestone

// MilestoneKey is the version a milestone's title names ("Milestone v1.2.0" → "1.2.0"), or its title lower-cased when
// it names none (frontend/moltenterm-shell/mission/github.ts milestoneKey).
func MilestoneKey(title string) string {
	key := strings.ToLower(strings.TrimSpace(title))
	key = milestonePrefixRegex.ReplaceAllString(key, "")
	return milestoneVersionPrefixRegex.ReplaceAllString(key, "$1")
}

// pickMilestone finds the milestone of a public version: the one its title names ("1.2.0", "v1.2.0"), else the one of
// its line ("v1" for 1.x.y). Unlike the overview's card, no other milestone stands in for it.
func pickMilestone(list []githubMilestone, version string) *githubMilestone {
	for i := range list {
		if MilestoneKey(list[i].Title) == version {
			return &list[i]
		}
	}
	for i := range list {
		key := MilestoneKey(list[i].Title)
		if milestoneLineRegex.MatchString(key) && strings.HasPrefix(version, key+".") {
			return &list[i]
		}
	}
	return nil
}

// MilestoneOf reads the open milestone of a public version (X.Y.Z) and its open issues; nil when there is none.
func (e *Env) MilestoneOf(ctx context.Context, dir string, version string) (*Milestone, error) {
	return e.milestoneOf(ctx, dir, version, false)
}

func (e *Env) milestoneOf(ctx context.Context, dir string, version string, exact bool) (*Milestone, error) {
	if _, err := versions.ParseBase(version); err != nil {
		return nil, fmt.Errorf("%q is not a public version (X.Y.Z)", version)
	}
	list, err := e.openMilestones(ctx, dir)
	if err != nil {
		return nil, err
	}
	found := pickMilestone(list, version)
	if found != nil && exact && MilestoneKey(found.Title) != version {
		found = nil
	}
	if found == nil {
		return nil, nil
	}
	return e.readMilestone(ctx, dir, found)
}

// readMilestone is an open milestone with its open issues, pull requests left out.
func (e *Env) readMilestone(ctx context.Context, dir string, found *githubMilestone) (*Milestone, error) {
	rtn := &Milestone{Number: found.Number, Title: found.Title, Url: found.HtmlUrl, OpenCount: found.OpenIssues, Issues: []MilestoneIssue{}}
	if found.OpenIssues == 0 {
		return rtn, nil
	}
	out, err := e.gh(ctx, dir, "api", fmt.Sprintf("repos/{owner}/{repo}/issues?milestone=%d&state=open&per_page=%d", found.Number, maxMilestoneIssues))
	if err != nil {
		return nil, err
	}
	var issues []struct {
		Number      int             `json:"number"`
		Title       string          `json:"title"`
		HtmlUrl     string          `json:"html_url"`
		CreatedAt   string          `json:"created_at"`
		PullRequest json.RawMessage `json:"pull_request"`
		Assignees   []struct {
			Login string `json:"login"`
		} `json:"assignees"`
	}
	if err := json.Unmarshal(out, &issues); err != nil {
		return nil, fmt.Errorf("gh api issues: unreadable answer")
	}
	for _, issue := range issues {
		if len(issue.PullRequest) > 0 && string(issue.PullRequest) != "null" {
			continue
		}
		listed := MilestoneIssue{Number: issue.Number, Title: issue.Title, Url: issue.HtmlUrl, CreatedAt: issue.CreatedAt}
		for _, a := range issue.Assignees {
			listed.Assignees = append(listed.Assignees, a.Login)
		}
		rtn.Issues = append(rtn.Issues, listed)
	}
	return rtn, nil
}

// BlockingIssues are the open issues of a milestone that keep its line's public release from leaving: every open one but
// the release ticket, which the release itself closes (it is made when the first candidate is cut, and stays open until
// the public release). base is the milestone's public version.
func (m *Milestone) BlockingIssues(p *Project, base string) []MilestoneIssue {
	rtn := []MilestoneIssue{}
	for _, issue := range m.Issues {
		if !p.titlesRelease(issue.Title, base) {
			rtn = append(rtn, issue)
		}
	}
	return rtn
}

// ReleaseRefusal is why a public release of a version with an open line waits (FR-REL-011): its milestone still holds
// open tickets. nil when none is open, or when the release is a candidate, which leaves with them as a warning.
func (m *Milestone) ReleaseRefusal(p *Project, base string) error {
	blocking := m.BlockingIssues(p, base)
	if len(blocking) == 0 {
		return nil
	}
	return (&Milestone{Title: m.Title, Issues: blocking}).OpenIssuesRefusal("releasing it")
}

// OpenIssuesRefusal is the refusal a milestone that still holds open issues gives to what must not start with them
// ("freezing it", "releasing it"): it names them and what to do with them. nil when there is none. Pull requests are
// not issues, and the list stops at the first maxMilestoneIssues.
func (m *Milestone) OpenIssuesRefusal(before string) error {
	if len(m.Issues) == 0 {
		return nil
	}
	names := make([]string, 0, len(m.Issues))
	for _, issue := range m.Issues {
		names = append(names, fmt.Sprintf("#%d %s", issue.Number, issue.Title))
	}
	return fmt.Errorf("milestone %s still holds %d open issue(s): move, cancel or finish them before %s: %s", m.Title, len(m.Issues), before, strings.Join(names, "; "))
}

func (e *Env) warnOpenIssues(m *Milestone) {
	if len(m.Issues) == 0 {
		return
	}
	e.printf("Warning: %d open issue(s) in %s (reported, not blocking):\n", len(m.Issues), m.Title)
	for _, issue := range m.Issues {
		e.printf("  #%d %s\n", issue.Number, issue.Title)
	}
}

// CloseMilestone closes the milestone of a public release once its GitHub release is published (not a draft); a
// release candidate leaves it open, as the public release it leads to ships it.
type tagRun struct {
	HeadBranch   string `json:"headBranch"`
	Status       string `json:"status"`
	Conclusion   string `json:"conclusion"`
	Url          string `json:"url"`
	WorkflowName string `json:"workflowName"`
}

// waitPublished waits until the tag's release is out (#1046): every workflow run the tag started has ended green (an
// environment approval, such as an npm publication's, keeps its run waiting), and the GitHub release, when the project
// makes one, is no longer a draft. A run that fails, or a draft once the runs are done, stops it.
func (e *Env) waitPublished(ctx context.Context, p *Project, tag string) error {
	poll, limit := e.CiPoll, e.CiLimit
	if poll <= 0 {
		poll = ciPollInterval
	}
	if limit <= 0 {
		limit = ciWaitLimit
	}
	begin := e.now()
	said := ""
	for {
		out, err := e.gh(ctx, p.Root, "run", "list", "--limit", "50", "--json", "headBranch,status,conclusion,url,workflowName")
		if err != nil {
			return fmt.Errorf("could not read the runs of %s: %w", tag, err)
		}
		var all []tagRun
		if err := json.Unmarshal(out, &all); err != nil {
			return fmt.Errorf("gh run list: unreadable answer")
		}
		var runs, pending []tagRun
		for _, r := range all {
			if r.HeadBranch == tag {
				runs = append(runs, r)
			}
		}
		for _, r := range runs {
			if r.Status != "completed" {
				pending = append(pending, r)
			} else if redConclusions[r.Conclusion] {
				return fmt.Errorf("%s ended in %s on %s (%s): the release is not published, the milestone stays open", r.WorkflowName, r.Conclusion, tag, r.Url)
			}
		}
		var rel struct {
			IsDraft bool   `json:"isDraft"`
			Url     string `json:"url"`
		}
		relOut, relErr := e.gh(ctx, p.Root, "release", "view", tag, "--json", "isDraft,url")
		hasRelease := relErr == nil && json.Unmarshal(relOut, &rel) == nil
		if len(pending) == 0 && hasRelease && rel.IsDraft {
			return fmt.Errorf("the GitHub release of %s is still a draft: publish it first (%s)", tag, rel.Url)
		}
		if len(pending) == 0 && (len(runs) > 0 || hasRelease) {
			return nil
		}
		now := "no run of " + tag + " yet"
		if len(pending) > 0 {
			names := []string{}
			for _, r := range pending {
				names = append(names, fmt.Sprintf("%s (%s)", r.WorkflowName, r.Status))
			}
			now = strings.Join(names, ", ")
		}
		if now != said {
			e.printf("Waiting for the publication of %s: %s.\n", tag, now)
			said = now
		}
		if e.now().Sub(begin) > limit {
			return fmt.Errorf("%s is still not published after %s (%s): the milestone stays open, run it again later", tag, limit, now)
		}
		e.sleep(poll)
	}
}

func (e *Env) CloseMilestone(ctx context.Context, tag string) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, channel, err := p.releaseOf(tag)
	if err != nil {
		return err
	}
	if channel == versions.ChannelRc {
		e.printf("%s is a release candidate: the milestone stays open until %s is published.\n", tag, p.Rules.Tag(v.Base()))
		return nil
	}
	if !e.OnGithub(ctx, p.Root) {
		e.printf("origin is not on GitHub: no milestone to close.\n")
		return nil
	}
	if err := e.waitPublished(ctx, p, tag); err != nil {
		return err
	}
	// A milestone of the whole line ("v1") stays open for the next versions of the line.
	m, err := e.milestoneOf(ctx, p.Root, v.String(), true)
	if err != nil {
		return err
	}
	if m == nil {
		e.printf("No open milestone named %s: nothing to close.\n", v)
		return nil
	}
	e.warnOpenIssues(m)
	if _, err := e.gh(ctx, p.Root, "api", "--method", "PATCH", fmt.Sprintf("repos/{owner}/{repo}/milestones/%d", m.Number), "-f", "state=closed"); err != nil {
		return fmt.Errorf("could not close %s: %w", m.Title, err)
	}
	e.printf("Milestone %s closed (%s).\n", m.Title, m.Url)
	return nil
}
