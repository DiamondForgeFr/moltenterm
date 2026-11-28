// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"
)

// The links a resource branch's files have in the project's own GitHub repository (#2606). An agent puts an image in a
// pull request's body or a ticket's comment as a raw.githubusercontent.com or github.com/<repo>/blob URL on its branch;
// deleting the branch breaks every one of them. Before it goes, the links that can be mapped to the file's new place in
// pr-assets are rewritten, and any that cannot be keeps the branch.
//
// The places read are the repository's issues and pull requests (their bodies), the comments of both and the review
// comments on code, and the files of the trunk. Not read: the summaries of reviews, releases, discussions and the wiki.

// linkHit is a body of the repository that mentions a branch: an issue or a pull request (kind "issue"), one of their
// comments ("comment") or a review comment on code ("review").
type linkHit struct {
	Kind   string `json:"kind"`
	Id     int64  `json:"id"`
	Number int    `json:"number"`
	Url    string `json:"url"`
	Body   string `json:"body"`
}

const (
	linkKindIssue   = "issue"
	linkKindComment = "comment"
	linkKindReview  = "review"
)

// linkEndpoints are the listings a branch's links hide in, with the jq projection that keeps only what a hit needs.
var linkEndpoints = []struct{ path, project string }{
	{"issues?state=all&per_page=100", `{kind:"issue", id:.number, number:.number, url:.html_url, body:.body}`},
	{"issues/comments?per_page=100", `{kind:"comment", id:.id, number:(.issue_url | split("/") | last | tonumber), url:.html_url, body:.body}`},
	{"pulls/comments?per_page=100", `{kind:"review", id:.id, number:(.pull_request_url | split("/") | last | tonumber), url:.html_url, body:.body}`},
}

// linkFilter keeps the items whose body mentions one of the branches, whatever the case. A branch name holds only
// letters, digits and . _ / -, so it needs no escaping in a jq string. It is a pre-filter, the bodies are read again.
func linkFilter(names []string) string {
	quoted := make([]string, 0, len(names))
	for _, name := range names {
		quoted = append(quoted, strconv.Quote(strings.ToLower(name)))
	}
	return `.[] | select((.body // "" | ascii_downcase) as $b | [` + strings.Join(quoted, ",") +
		`] | any(. as $n | $b | contains($n)))`
}

// scanLinks reads every body of the repository that mentions one of the branches; the three listings run together.
func scanLinks(ctx context.Context, run Runner, dir string, repo string, names []string) ([]linkHit, error) {
	filter := linkFilter(names)
	results := make([][]linkHit, len(linkEndpoints))
	errs := make([]error, len(linkEndpoints))
	read := make([]bool, len(linkEndpoints))
	var wg sync.WaitGroup
	for i, endpoint := range linkEndpoints {
		wg.Add(1)
		goRecovered("molten:mission:branches:scanlinks", func() {
			defer wg.Done()
			out, err := run(ctx, dir, "gh", "api", "--paginate", "repos/"+repo+"/"+endpoint.path, "--jq", filter+" | "+endpoint.project)
			if err != nil {
				errs[i] = err
				return
			}
			results[i], errs[i] = parseLinkHits(out)
			read[i] = errs[i] == nil
		})
	}
	wg.Wait()
	var hits []linkHit
	for i := range linkEndpoints {
		if errs[i] != nil {
			return nil, errs[i]
		}
		// A listing that stopped on a panic read nothing: it never counts as a listing with no link in it.
		if !read[i] {
			return nil, fmt.Errorf("gh api: the listing of %s was not read", linkEndpoints[i].path)
		}
		hits = append(hits, results[i]...)
	}
	return hits, nil
}

// parseLinkHits reads the stream of JSON objects `gh api --paginate --jq` prints, one per hit.
func parseLinkHits(out []byte) ([]linkHit, error) {
	var hits []linkHit
	dec := json.NewDecoder(bytes.NewReader(out))
	for {
		var hit linkHit
		err := dec.Decode(&hit)
		if err == io.EOF {
			return hits, nil
		}
		if err != nil {
			return nil, fmt.Errorf("gh api: unreadable answer: %w", err)
		}
		hits = append(hits, hit)
	}
}

func editEndpoint(repo string, hit linkHit) string {
	switch hit.Kind {
	case linkKindComment:
		return fmt.Sprintf("repos/%s/issues/comments/%d", repo, hit.Id)
	case linkKindReview:
		return fmt.Sprintf("repos/%s/pulls/comments/%d", repo, hit.Id)
	}
	return fmt.Sprintf("repos/%s/issues/%d", repo, hit.Number)
}

// editBody writes a new body and returns the body GitHub holds after it, which is what the links are verified on.
func editBody(ctx context.Context, run Runner, dir string, repo string, hit linkHit, body string) (string, error) {
	out, err := run(ctx, dir, "gh", "api", "-X", "PATCH", editEndpoint(repo, hit), "-f", "body="+body)
	if err != nil {
		return "", err
	}
	var answer struct {
		Body *string `json:"body"`
	}
	if json.Unmarshal(out, &answer) != nil || answer.Body == nil {
		return "", fmt.Errorf("gh api: unreadable answer editing %s", hit.Url)
	}
	return *answer.Body, nil
}

// linkPrefixes are the addresses, from the host on, at which a file of a branch of the repository can be linked.
func linkPrefixes(repo string) []string {
	lower := strings.ToLower(repo)
	return []string{
		"raw.githubusercontent.com/" + lower + "/",
		"github.com/" + lower + "/blob/",
		"github.com/" + lower + "/raw/",
		"github.com/" + lower + "/tree/",
		"media.githubusercontent.com/media/" + lower + "/",
		"raw.github.com/" + lower + "/",
	}
}

var refHeads = []string{"", "refs/heads/"}

// rewriteRule: text that reads lead then from (compared without case) becomes the lead as it was written, then to.
type rewriteRule struct {
	match string
	lead  int
	to    string
}

// rewriteRules maps each file of a branch to its new place in pr-assets, for every address it can be linked at, written
// as is or with its path escaped.
func rewriteRules(repo string, branch string, moves []resourceMove) []rewriteRule {
	var rules []rewriteRule
	seen := map[string]bool{}
	add := func(lead string, from string, to string) {
		match := strings.ToLower(lead + from)
		if seen[match] {
			return
		}
		seen[match] = true
		rules = append(rules, rewriteRule{match: match, lead: len(lead), to: to})
	}
	for _, prefix := range linkPrefixes(repo) {
		for _, refs := range refHeads {
			lead := prefix + refs
			for _, move := range moves {
				add(lead, branch+"/"+move.from, prAssetsBranch+"/"+move.to)
				add(lead, escapePath(branch)+"/"+escapePath(move.from), prAssetsBranch+"/"+escapePath(move.to))
			}
		}
	}
	return rules
}

func asciiLower(text string) string {
	b := []byte(text)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 'a' - 'A'
		}
	}
	return string(b)
}

func isLinkByte(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '%' || c == '~' || c >= 0x80
}

// linkEnds tells whether a link's address stops at end of the lowercased text: at its end, or before a character an
// address does not hold (a sentence's full stop ends it, the dot of an extension does not).
func linkEnds(lower string, end int) bool {
	if end >= len(lower) {
		return true
	}
	c := lower[end]
	if isLinkByte(c) {
		return false
	}
	if c == '.' {
		return end+1 >= len(lower) || !isLinkByte(lower[end+1])
	}
	return true
}

// rewriteLinks puts the new place of each file in the links to it, keeping the rest of the text, and counts them.
func rewriteLinks(text string, rules []rewriteRule) (string, int) {
	lower := asciiLower(text)
	var out strings.Builder
	count, done := 0, 0
	for i := 0; i < len(lower); {
		matched := -1
		if c := lower[i]; c == 'r' || c == 'g' || c == 'm' {
			for j, rule := range rules {
				if strings.HasPrefix(lower[i:], rule.match) && linkEnds(lower, i+len(rule.match)) {
					matched = j
					break
				}
			}
		}
		if matched < 0 {
			i++
			continue
		}
		rule := rules[matched]
		out.WriteString(text[done : i+rule.lead])
		out.WriteString(rule.to)
		count++
		i += len(rule.match)
		done = i
	}
	if count == 0 {
		return text, 0
	}
	out.WriteString(text[done:])
	return out.String(), count
}

// linksToBranch tells whether the text still links to a file of the branch, or to the branch itself (its tree, its
// raw address): whatever a rewrite could not map is found here, and keeps the branch.
func linksToBranch(text string, repo string, branch string) bool {
	lower := asciiLower(text)
	name := strings.ToLower(branch)
	for _, prefix := range linkPrefixes(repo) {
		for _, refs := range refHeads {
			needle := prefix + refs + name
			for from := 0; from < len(lower); {
				i := strings.Index(lower[from:], needle)
				if i < 0 {
					break
				}
				if linkEnds(lower, from+i+len(needle)) {
					return true
				}
				from += i + 1
			}
		}
	}
	return false
}

// rewriteHits rewrites the links of every hit and checks the body GitHub holds afterwards. It returns how many bodies it
// edited and the addresses of those that still link to the branch; the first edit GitHub refuses stops it, and what it
// edited already points at pr-assets, where the files are.
func rewriteHits(ctx context.Context, run Runner, dir string, repo string, branch string, rules []rewriteRule, hits []linkHit) (int, []string, error) {
	rewritten := 0
	var linked []string
	for _, hit := range hits {
		body := hit.Body
		if !linksToBranch(body, repo, branch) {
			continue
		}
		if next, n := rewriteLinks(body, rules); n > 0 {
			answer, err := editBody(ctx, run, dir, repo, hit, next)
			if err != nil {
				return rewritten, linked, linkError{hit: hit, err: err}
			}
			rewritten++
			body = answer
		}
		if linksToBranch(body, repo, branch) {
			linked = append(linked, hit.Url)
		}
	}
	return rewritten, linked, nil
}

type linkError struct {
	hit linkHit
	err error
}

func (e linkError) Error() string {
	return fmt.Sprintf("editing %s: %v", e.hit.Url, e.err)
}

func (e linkError) Unwrap() error {
	return e.err
}

// trunkLinks lists the files of the trunk that link to the branch: a document that points at an image of the branch
// breaks with it, and rewriting it is a change to the trunk this does not make.
func trunkLinks(g *gitReader, trunkRef string, repo string, branch string) []string {
	out, err := g.out("grep", "-l", "-z", "-I", "-i", "-F", "-e", branch, trunkRef, "--")
	if err != nil || out == "" {
		return nil
	}
	var rtn []string
	for _, entry := range strings.Split(out, "\x00") {
		file, ok := strings.CutPrefix(entry, trunkRef+":")
		if !ok || file == "" {
			continue
		}
		if len(rtn) >= maxTrunkFilesRead {
			break
		}
		text, err := g.out("show", trunkRef+":"+file)
		// A file that cannot be read in full cannot be cleared: the branch stays, as with every doubt.
		if err != nil || len(text) > maxTrunkFileSize || linksToBranch(text, repo, branch) {
			rtn = append(rtn, file)
		}
	}
	return rtn
}

const (
	maxTrunkFilesRead = 200
	maxTrunkFileSize  = 4 << 20
)
