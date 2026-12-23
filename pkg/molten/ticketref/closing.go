// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package ticketref

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// GitHub fills closingIssuesReferences only for a pull request into the repository's default branch: one into develop
// or into a release line (rc-X.Y.Z) has an empty list, though its body says `Resolves #N` (#3079). The issues such a
// pull request closes are read from its body, with GitHub's own keywords.

var htmlCommentRegex = regexp.MustCompile(`(?s)<!--.*?-->`)
var fenceRegex = regexp.MustCompile("^ {0,3}(```|~~~)")
var codeSpanRegex = regexp.MustCompile("``[^`]*``|`[^`]*`")

// A keyword of GitHub's (close, fix, resolve and their -s and -d forms), an optional colon, then #N, owner/repo#N or the
// issue's URL. The leading group keeps "unresolved" or "prefixes" from reading as a keyword.
var closingKeywordRegex = regexp.MustCompile(`(?i)(?:^|[^\w/#-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+` +
	`(?:#(\d+)|([\w.-]+/[\w.-]+)#(\d+)|https?://github\.com/([\w.-]+/[\w.-]+)/issues/(\d+))\b`)

// BodyClosing lists the issues of repo ("owner/name") a pull request's body closes with a keyword, in their order and
// once each. An issue of another repository is never one; text in an HTML comment, a code span, a fenced block or a
// quoted line closes nothing, and neither do "Part of #N" or "Refs #N".
func BodyClosing(body string, repo string) []int {
	var rtn []int
	inFence := ""
	for _, line := range strings.Split(htmlCommentRegex.ReplaceAllString(body, ""), "\n") {
		if m := fenceRegex.FindStringSubmatch(line); m != nil {
			if inFence == "" {
				inFence = m[1]
			} else if inFence == m[1] {
				inFence = ""
			}
			continue
		}
		if inFence != "" || strings.HasPrefix(strings.TrimLeft(line, " \t"), ">") {
			continue
		}
		line = codeSpanRegex.ReplaceAllString(line, "")
		for _, m := range closingKeywordRegex.FindAllStringSubmatch(line, -1) {
			number, other := m[1], ""
			switch {
			case m[3] != "":
				number, other = m[3], m[2]
			case m[5] != "":
				number, other = m[5], m[4]
			}
			if other != "" && !strings.EqualFold(other, repo) {
				continue
			}
			if n, err := strconv.Atoi(number); err == nil && n > 0 && !slices.Contains(rtn, n) {
				rtn = append(rtn, n)
			}
		}
	}
	return rtn
}

// ClosingIssues lists the issues a pull request closes: GitHub's closingIssuesReferences first, then the closing
// keywords of its body (BodyClosing), once each.
func ClosingIssues(refs []int, body string, repo string) []int {
	var rtn []int
	for _, n := range append(slices.Clone(refs), BodyClosing(body, repo)...) {
		if n > 0 && !slices.Contains(rtn, n) {
			rtn = append(rtn, n)
		}
	}
	return rtn
}
