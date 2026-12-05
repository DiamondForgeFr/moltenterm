// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Resource branches and closed pull requests' branches in branch cleaning (#2606, FR-MC-017).
//
// Agents keep the images, recordings and mockup pages of a pull request or a ticket on branches of their own
// (screenshots/pr-2389, evidence/2375, assets/2422-comment-screenshots, design/mockups), most of them orphans: git cannot
// compare them with the trunk, and they are not merged work. A branch that only adds such files is a resource branch: its
// files are copied into the pr-assets branch (<N>/… for a ticket or pull request, mockups/<N>/… for a mockup), the links
// in the project's pull requests and issues that point at the old branch are rewritten, and only then is the branch
// deleted (branches_tidy.go). The branch of a pull request closed without a merge is offered for deletion too, once the
// developer has seen its commits (branches_discard.go). Everything else a doubt keeps, as before.

const (
	ResourceKindPr     = "pr"
	ResourceKindTicket = "ticket"

	maxClosedCommits = 10
	// The folder of pr-assets that holds the mockups, one folder per ticket under it.
	mockupsFolder = "mockups"
)

// BranchCommit is a commit a closed pull request's branch holds that the trunk lacks.
type BranchCommit struct {
	Sha     string `json:"sha"`
	Subject string `json:"subject"`
}

// resourceFile is a file a resource branch adds, as the branch names it.
type resourceFile struct {
	path string
	mode string
	oid  string
}

// closedPr is a pull request closed without being merged, from gh's list.
type closedPr struct {
	Number            int    `json:"number"`
	HeadRefName       string `json:"headRefName"`
	HeadRefOid        string `json:"headRefOid"`
	State             string `json:"state"`
	ClosedAt          string `json:"closedAt"`
	MergedAt          string `json:"mergedAt"`
	IsCrossRepository bool   `json:"isCrossRepository"`
}

// What a resource branch may hold: images, recordings, documents, a mockup's page and the style and fonts it brings.
// Scripts and data stay out: a branch with one is code, and every doubt keeps a branch.
var resourceExts = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".svg": true, ".avif": true, ".bmp": true,
	".ico": true, ".apng": true, ".mp4": true, ".webm": true, ".mov": true, ".m4v": true, ".pdf": true,
	".html": true, ".htm": true, ".css": true, ".woff": true, ".woff2": true, ".ttf": true, ".otf": true,
}

// The files a resource branch may hold next to its resources without being code: they only describe the branch, and are
// not copied.
var resourceCompanions = map[string]bool{"readme.md": true, "readme": true, "readme.txt": true, ".gitkeep": true}

var nameNumberRegex = regexp.MustCompile(`(?:^|/)(?:pr-)?(\d{1,9})(?:[-/]|$)`)
var prNameRegex = regexp.MustCompile(`(?:^|/)pr-\d`)
var leadNumberRegex = regexp.MustCompile(`^(?:pr-)?(\d{1,9})$`)
var scopeNumberRegex = regexp.MustCompile(`\(#(\d{1,9})\)`)
var mentionNumberRegex = regexp.MustCompile(`#(\d{1,9})\b`)

// codeOnTrunk tells whether the trunk already has everything the branch brings, by content or by patches.
func codeOnTrunk(f branchFacts) bool {
	if f.onTrunk == nil {
		return false
	}
	return *f.onTrunk || (f.patches != nil && *f.patches)
}

type rawEntry struct {
	path  string
	mode  string
	oid   string
	added bool
}

// addedEntries reads what a branch brings over the trunk: the files it adds since their merge base, or, for an orphan
// branch (no merge base), every file at its tip. false when git could not say.
func addedEntries(g *gitReader, trunkRef string, ref string) ([]rawEntry, bool) {
	base, err := g.out("merge-base", trunkRef, ref)
	if err == nil && treeIdRegex.MatchString(base) {
		out, err := g.out("diff", "--raw", "-z", "--no-renames", "--no-abbrev", base, ref)
		if err != nil {
			return nil, false
		}
		return parseRawDiff(out), true
	}
	out, err := g.out("ls-tree", "-r", "-z", "--full-tree", ref)
	if err != nil {
		return nil, false
	}
	return parseLsTree(out), true
}

// parseRawDiff reads `git diff --raw -z`: ":<old mode> <new mode> <old id> <new id> <status>", then the path.
func parseRawDiff(out string) []rawEntry {
	tokens := strings.Split(out, "\x00")
	var rtn []rawEntry
	for i := 0; i+1 < len(tokens); i += 2 {
		meta := strings.Fields(strings.TrimPrefix(tokens[i], ":"))
		if len(meta) < 5 {
			rtn = append(rtn, rawEntry{})
			continue
		}
		rtn = append(rtn, rawEntry{path: tokens[i+1], mode: meta[1], oid: meta[3], added: meta[4] == "A"})
	}
	return rtn
}

// parseLsTree reads `git ls-tree -r -z`: "<mode> <type> <id>", a tab, then the path. Only a blob counts as a file.
func parseLsTree(out string) []rawEntry {
	var rtn []rawEntry
	for _, token := range strings.Split(out, "\x00") {
		if token == "" {
			continue
		}
		meta, file, ok := strings.Cut(token, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) < 3 {
			rtn = append(rtn, rawEntry{})
			continue
		}
		rtn = append(rtn, rawEntry{path: file, mode: fields[0], oid: fields[2], added: fields[1] == "blob"})
	}
	return rtn
}

func isResourcePath(file string) bool {
	return resourceExts[strings.ToLower(path.Ext(file))]
}

func isResourceCompanion(file string) bool {
	return !strings.Contains(file, "/") && resourceCompanions[strings.ToLower(file)]
}

// resourceFilesOf lists the resources a branch adds, nil unless every file it brings is one (a companion aside): a
// single script, document, change to a file the trunk has or deleted file makes it work, which is not ours to move.
func resourceFilesOf(g *gitReader, trunkRef string, ref string) []resourceFile {
	entries, ok := addedEntries(g, trunkRef, ref)
	if !ok {
		return nil
	}
	var rtn []resourceFile
	for _, e := range entries {
		if !e.added || (e.mode != "100644" && e.mode != "100755") {
			return nil
		}
		switch {
		case isResourceCompanion(e.path):
		case isResourcePath(e.path):
			rtn = append(rtn, resourceFile{path: e.path, mode: e.mode, oid: e.oid})
		default:
			return nil
		}
	}
	return rtn
}

func atoiNumber(text string) int {
	n, err := strconv.Atoi(text)
	if err != nil {
		return 0
	}
	return n
}

// numberOfName reads the ticket or pull request number a resource branch is named after: screenshots/pr-2389,
// evidence/2375, assets/2422-comment-screenshots.
func numberOfName(name string) int {
	m := nameNumberRegex.FindStringSubmatch(name)
	if m == nil {
		return 0
	}
	return atoiNumber(m[1])
}

// numberOfLead reads a number from the folder a file sits in: 2511, pr-2389.
func numberOfLead(segment string) int {
	m := leadNumberRegex.FindStringSubmatch(segment)
	if m == nil {
		return 0
	}
	return atoiNumber(m[1])
}

// resourceNumbers names the tickets and pull requests a resource branch serves, and the one its files without a folder
// of their own belong to: the branch's name first, then the folders of its files, then its commits' subjects.
func resourceNumbers(name string, files []resourceFile, subjects func() []string) ([]int, int) {
	found := map[int]bool{}
	byName := numberOfName(name)
	if byName > 0 {
		found[byName] = true
	}
	for _, f := range files {
		if first, _, ok := strings.Cut(f.path, "/"); ok {
			if n := numberOfLead(first); n > 0 {
				found[n] = true
			}
		}
	}
	branchNumber := byName
	if len(found) == 0 {
		found, branchNumber = subjectNumbers(subjects())
	}
	numbers := make([]int, 0, len(found))
	for n := range found {
		numbers = append(numbers, n)
	}
	sort.Ints(numbers)
	return numbers, branchNumber
}

// subjectNumbers reads the numbers commit subjects name: the scope of a conventional commit, "chore(#2389): …", when
// there is one, else any "#N". The branch's own number is the one, if there is only one.
func subjectNumbers(subjects []string) (map[int]bool, int) {
	for _, re := range []*regexp.Regexp{scopeNumberRegex, mentionNumberRegex} {
		found := map[int]bool{}
		for _, subject := range subjects {
			for _, m := range re.FindAllStringSubmatch(subject, -1) {
				if n := atoiNumber(m[1]); n > 0 {
					found[n] = true
				}
			}
		}
		if len(found) == 0 {
			continue
		}
		if len(found) == 1 {
			for n := range found {
				return found, n
			}
		}
		return found, 0
	}
	return map[int]bool{}, 0
}

// resourceKind says whether the single number a resource branch serves is a pull request's or a ticket's: its name says
// (pr-2389), or the pull requests GitHub listed hold it; a number none of them holds is a ticket's. "" when GitHub did
// not answer.
func resourceKind(name string, number int, prNumbers map[int]bool) string {
	switch {
	case prNameRegex.MatchString(name), prNumbers[number]:
		return ResourceKindPr
	case prNumbers != nil:
		return ResourceKindTicket
	}
	return ""
}

func fillResources(g *gitReader, b *BranchPlan, trunkRef string, ref string, head string, files []resourceFile, prNumbers map[int]bool) {
	subjects := func() []string {
		return g.lines("log", "--format=%s", "-n", "50", trunkRef+".."+ref)
	}
	numbers, branchNumber := resourceNumbers(b.Name, files, subjects)
	b.Head, b.ResourceFor, b.ResourceFiles = head, numbers, len(files)
	b.resFiles, b.resNumber = files, branchNumber
	if len(numbers) == 1 {
		b.ResourceKind = resourceKind(b.Name, numbers[0], prNumbers)
	}
	b.ResourceFolders = resourceFolders(b.Name, branchNumber, files)
}

// resourceFolders names the folders of pr-assets the files of a branch go to; nil when a file has no ticket to be filed
// under.
func resourceFolders(name string, branchNumber int, files []resourceFile) []string {
	mockupBranch := strings.Contains(strings.ToLower(name), "mockup")
	moves := make([]resourceMove, 0, len(files))
	for _, f := range files {
		dest, ok := resourceDest(mockupBranch, branchNumber, f.path)
		if !ok {
			return nil
		}
		moves = append(moves, resourceMove{to: dest})
	}
	return moveFolders(moves)
}

func isMockupFile(file string) bool {
	base := strings.ToLower(path.Base(file))
	ext := path.Ext(base)
	return strings.HasPrefix(base, "mockup") || ext == ".html" || ext == ".htm"
}

// resourceDest says where a resource goes in pr-assets: <N>/<file>, or mockups/<N>/<file> for a mockup, a page or any
// file of a branch named after mockups. A file inside a folder named after a ticket (2511/, pr-2389/) keeps that ticket
// and drops the folder, the rest of the branch's files belong to its own number. false when no number says which.
func resourceDest(mockupBranch bool, branchNumber int, file string) (string, bool) {
	number, rest := branchNumber, file
	if first, tail, ok := strings.Cut(file, "/"); ok {
		if n := numberOfLead(first); n > 0 {
			number, rest = n, tail
		}
	}
	if number == 0 {
		return "", false
	}
	dir := strconv.Itoa(number)
	if mockupBranch || isMockupFile(rest) {
		dir = mockupsFolder + "/" + dir
	}
	return dir + "/" + rest, true
}

// closedPrSignal finds the pull request closed without a merge whose branch this is: the newest one, from this
// repository, whose head is the branch's head or one the branch holds or came from. A branch reusing the name of a closed
// pull request's with other history belongs to none.
func closedPrSignal(g *gitReader, head string, prs []closedPr) *closedPr {
	if len(prs) == 0 || !treeIdRegex.MatchString(head) {
		return nil
	}
	sorted := append([]closedPr{}, prs...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Number > sorted[j].Number })
	for i := range sorted {
		pr := &sorted[i]
		if pr.IsCrossRepository || !treeIdRegex.MatchString(pr.HeadRefOid) {
			continue
		}
		if pr.HeadRefOid == head || isAncestor(g, pr.HeadRefOid, head) || isAncestor(g, head, pr.HeadRefOid) {
			return pr
		}
	}
	return nil
}

func isAncestor(g *gitReader, ancestor string, descendant string) bool {
	_, err := g.out("merge-base", "--is-ancestor", ancestor, descendant)
	return err == nil
}

// fillClosed names what deleting a closed pull request's branch would lose: the commits the trunk lacks (the newest are
// listed) and those after the pull request's last commit, which the pull request's page does not keep.
func fillClosed(g *gitReader, b *BranchPlan, trunkRef string, ref string, head string, pr *closedPr) {
	b.Head, b.ClosedAt = head, pr.ClosedAt
	if count, err := g.out("rev-list", "--count", trunkRef+".."+ref); err == nil {
		b.CommitCount = atoiNumber(strings.TrimSpace(count))
	}
	for _, line := range g.lines("log", "--format=%h%x09%s", "-n", strconv.Itoa(maxClosedCommits), trunkRef+".."+ref) {
		sha, subject, _ := strings.Cut(line, "\t")
		b.Commits = append(b.Commits, BranchCommit{Sha: sha, Subject: subject})
	}
	if pr.HeadRefOid != head && isAncestor(g, pr.HeadRefOid, head) {
		if count, err := g.out("rev-list", "--count", pr.HeadRefOid+".."+ref); err == nil {
			b.OutsidePr = atoiNumber(strings.TrimSpace(count))
		}
	}
}

// readClosedPrs reads the pull requests closed without a merge, by head name; nil when GitHub did not answer.
func readClosedPrs(ctx context.Context, run Runner, dir string) map[string][]closedPr {
	out, err := ghJson(ctx, run, dir, "pr", "list", "--state", "closed", "--limit", mergedPrsLimit, "--json",
		"number,headRefName,headRefOid,state,closedAt,mergedAt,isCrossRepository")
	if err != nil {
		return nil
	}
	var prs []closedPr
	if json.Unmarshal(out, &prs) != nil {
		return nil
	}
	rtn := map[string][]closedPr{}
	for _, pr := range prs {
		if strings.EqualFold(pr.State, "MERGED") || (pr.MergedAt != "" && !strings.HasPrefix(pr.MergedAt, "0001-")) {
			continue
		}
		rtn[pr.HeadRefName] = append(rtn[pr.HeadRefName], pr)
	}
	return rtn
}

// branchEntries are the plan's rows of a branch name: its local branch and its copy on origin.
func branchEntries(plan BranchesPlan, name string) []BranchPlan {
	var rtn []BranchPlan
	for _, b := range plan.Branches {
		if b.Name == name {
			rtn = append(rtn, b)
		}
	}
	return rtn
}

func keptResult(b BranchPlan) BranchesCleanResult {
	result := BranchesCleanResult{Deleted: []string{}, Failed: 1}
	result.Errors = []string{fmt.Sprintf("%s: kept (%s)", branchLabel(b), b.Reason)}
	result.ErrorsText = append(result.ErrorsText, keptText(b))
	return result
}

// escapePath writes a file path as it appears in a link: each segment escaped, the slashes kept.
func escapePath(file string) string {
	parts := strings.Split(file, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
