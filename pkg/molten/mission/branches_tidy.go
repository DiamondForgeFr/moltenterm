// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// "Move into pr-assets" (#2606), the developer's confirmed click on a resource branch: its files are committed into the
// pr-assets branch, the links to the old branch are rewritten, then the branch is deleted. The order is the safety:
// everything is read first (the links, the trunk's files), the copy is only added to pr-assets and can be run again, a
// link is rewritten only once its target is published, and the branch goes only when no link to it is left.

const tidyTimeout = 10 * time.Minute

type BranchesTidyRequest struct {
	Dir  string `json:"dir"`
	Name string `json:"name"`
}

type resourceMove struct {
	from string
	to   string
	mode string
	oid  string
}

// keptText is the sentence of a branch the cleaning keeps, as every refusal words it.
func keptText(b BranchPlan) *uimsg.Text {
	return uimsg.Make("mission.branches.kept", "branch", branchLabel(b), "reason", b.Reason, "pr", strconv.Itoa(b.Pr),
		"processes", processesList(b.Processes), "operation", b.Operation)
}

func validDest(dest string) bool {
	for _, segment := range strings.Split(dest, "/") {
		if segment == "" || segment == "." || segment == ".." || strings.ContainsAny(segment, "\\\x7f") {
			return false
		}
		for _, c := range segment {
			if c < 0x20 {
				return false
			}
		}
	}
	return true
}

// resourceMoves says where each file of a resource branch goes in pr-assets. The branch's copies (its local branch and
// its copy on origin) are read together, so that neither holds a file that is lost.
func resourceMoves(name string, entries []BranchPlan) ([]resourceMove, error) {
	mockupBranch := strings.Contains(strings.ToLower(name), "mockup")
	byDest := map[string]resourceMove{}
	for _, b := range entries {
		for _, f := range b.resFiles {
			dest, ok := resourceDest(mockupBranch, b.resNumber, f.path)
			if !ok {
				return nil, uimsg.Errorf(uimsg.Make("mission.branches.tidyNoNumber", "branch", name, "path", f.path),
					"%s: nothing names the ticket or pull request of %s, so no pr-assets folder fits it", name, f.path)
			}
			if !validDest(dest) {
				return nil, uimsg.Errorf(uimsg.Make("mission.branches.tidyBadPath", "path", dest), "%s is not a path pr-assets can hold", dest)
			}
			if prev, ok := byDest[dest]; ok {
				if prev.oid != f.oid {
					return nil, uimsg.Errorf(uimsg.Make("mission.branches.tidyConflict", "path", dest),
						"%s is in pr-assets with other content, or two files of the branch share it: nothing was changed", dest)
				}
				continue
			}
			byDest[dest] = resourceMove{from: f.path, to: dest, mode: f.mode, oid: f.oid}
		}
	}
	moves := make([]resourceMove, 0, len(byDest))
	for _, move := range byDest {
		moves = append(moves, move)
	}
	sort.Slice(moves, func(i, j int) bool { return moves[i].to < moves[j].to })
	return moves, nil
}

// moveFolders names the folders of pr-assets the files go to: 2389/, mockups/2511/.
func moveFolders(moves []resourceMove) []string {
	seen := map[string]bool{}
	var rtn []string
	for _, move := range moves {
		parts := strings.Split(move.to, "/")
		folder := parts[0] + "/"
		if parts[0] == mockupsFolder && len(parts) > 2 {
			folder = parts[0] + "/" + parts[1] + "/"
		}
		if !seen[folder] {
			seen[folder] = true
			rtn = append(rtn, folder)
		}
	}
	return rtn
}

// tidyRepo is the repository the links are read and rewritten in: origin's, as GitHub names it. "" when origin is no
// forge at all, so no link exists. A forge that cannot be read, or one this does not know how to read, refuses: a link
// that cannot be checked may be there.
func (r *Runs) tidyRepo(ctx context.Context, dir string, origin string) (string, error) {
	if web := GitHubWebUrl(origin); web != "" {
		repo := strings.TrimPrefix(web, "https://github.com/")
		if parts := strings.Split(repo, "/"); len(parts) == 2 && parts[0] != "" && parts[1] != "" {
			return repo, nil
		}
	} else if _, err := ghJson(ctx, r.git, dir, "repo", "view", "--json", "nameWithOwner,url"); err != nil && isNotGithubError(err) {
		return "", nil
	}
	return "", uimsg.Errorf(uimsg.Make("mission.branches.tidyForge"), "origin is a forge this cannot read the links of: nothing was changed")
}

// commitToPrAssets adds the files to the pr-assets branch as one commit and publishes it: to origin when there is one
// (never forced: a branch that moved since is refused), else to the local branch. It builds the commit on an index of its
// own, so the project's checkout and index are never touched, and it adds only: a file already there with the same
// content is left, one with other content refuses the whole move. It returns how many files it added.
func (r *Runs) commitToPrAssets(ctx context.Context, dir string, name string, number int, moves []resourceMove, hasOrigin bool) (int, error) {
	g := &gitReader{ctx: ctx, run: r.git, dir: dir}
	parent := ""
	refs := []string{"refs/heads/" + prAssetsBranch}
	if hasOrigin {
		refs = []string{"refs/remotes/origin/" + prAssetsBranch, "refs/heads/" + prAssetsBranch}
	}
	for _, ref := range refs {
		if oid, err := g.out("rev-parse", "--verify", "--quiet", ref+"^{commit}"); err == nil && treeIdRegex.MatchString(oid) {
			parent = oid
			break
		}
	}
	tmp, err := os.MkdirTemp("", "moltenterm-pr-assets-")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(tmp)
	ge := &gitReader{ctx: WithRunEnv(ctx, "GIT_INDEX_FILE="+filepath.Join(tmp, "index")), run: r.git, dir: dir}
	existing := map[string]string{}
	if parent != "" {
		if _, err := ge.out("read-tree", parent); err != nil {
			return 0, err
		}
		listing, err := ge.out("ls-files", "-s", "-z")
		if err != nil {
			return 0, err
		}
		for _, token := range strings.Split(listing, "\x00") {
			if meta, file, ok := strings.Cut(token, "\t"); ok {
				if fields := strings.Fields(meta); len(fields) >= 2 {
					existing[file] = fields[1]
				}
			}
		}
	}
	for _, move := range moves {
		if oid, ok := existing[move.to]; ok && oid != move.oid {
			return 0, uimsg.Errorf(uimsg.Make("mission.branches.tidyConflict", "path", move.to),
				"%s is in pr-assets with other content, or two files of the branch share it: nothing was changed", move.to)
		}
	}
	added := 0
	for _, move := range moves {
		if _, ok := existing[move.to]; ok {
			continue
		}
		if _, err := ge.out("update-index", "--add", "--cacheinfo", move.mode+","+move.oid+","+move.to); err != nil {
			return 0, err
		}
		added++
	}
	if added == 0 {
		return 0, nil
	}
	tree, err := ge.out("write-tree")
	if err != nil {
		return 0, err
	}
	message := fmt.Sprintf("chore: resources of %s moved into %s", name, prAssetsBranch)
	if number > 0 {
		message = fmt.Sprintf("chore(#%d): resources of %s moved into %s", number, name, prAssetsBranch)
	}
	args := []string{"commit-tree", tree, "-m", message}
	if parent != "" {
		args = append(args, "-p", parent)
	}
	commit, err := g.out(args...)
	if err != nil {
		return 0, err
	}
	if hasOrigin {
		_, err = g.out("push", "--quiet", "origin", commit+":refs/heads/"+prAssetsBranch)
	} else {
		_, err = g.out("update-ref", "refs/heads/"+prAssetsBranch, commit, parent)
	}
	if err != nil {
		return 0, uimsg.Errorf(uimsg.Make("mission.branches.tidyPush", "detail", err.Error()), "%s could not be updated: %w", prAssetsBranch, err)
	}
	return added, nil
}

// deleteBranchEntries deletes a branch's copy on origin, then its local branch, each as the cleaning does. It stops at
// the first one it cannot delete.
func (r *Runs) deleteBranchEntries(ctx context.Context, dir string, entries []BranchPlan) ([]string, error) {
	sorted := append([]BranchPlan{}, entries...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Remote && !sorted[j].Remote })
	deleted := []string{}
	for _, b := range sorted {
		var err error
		if b.Remote {
			_, err = r.git(ctx, dir, "git", "push", "--quiet", "origin", "--delete", b.Name)
		} else {
			_, err = r.git(ctx, dir, "git", "branch", "-D", b.Name)
		}
		if err != nil {
			return deleted, uimsg.Errorf(uimsg.Make("mission.branches.deleteFailed", "branch", branchLabel(b), "detail", err.Error()).With("detail", uimsg.TextOf(err)),
				"%s: %w", branchLabel(b), err)
		}
		deleted = append(deleted, branchLabel(b))
	}
	return deleted, nil
}

func validBranchName(name string) error {
	if strings.HasPrefix(name, "-") || !branchNameRegex.MatchString(name) {
		return fmt.Errorf("not a branch name: %q", name)
	}
	return nil
}

// TidyResourceBranch moves a resource branch into pr-assets: see the top of this file. The plan is read again first, and
// every copy of the branch must still be a resource branch. A branch that stays says why in the result (Errors), and
// nothing it changed is lost: the files already in pr-assets, the links already rewritten, point at each other.
func (r *Runs) TidyResourceBranch(req BranchesTidyRequest) (BranchesCleanResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return BranchesCleanResult{}, err
	}
	if err := validBranchName(req.Name); err != nil {
		return BranchesCleanResult{}, err
	}
	dir := filepath.Clean(req.Dir)
	ctx, cancel := context.WithTimeout(context.Background(), tidyTimeout)
	defer cancel()
	plan, err := r.planBranches(ctx, dir)
	if err != nil {
		return BranchesCleanResult{}, err
	}
	entries := branchEntries(plan, req.Name)
	if len(entries) == 0 {
		return BranchesCleanResult{}, uimsg.Errorf(uimsg.Make("mission.branches.gone", "branch", req.Name), "%s is no longer a branch", req.Name)
	}
	for _, b := range entries {
		if b.Reason != BranchKeepResources {
			return keptResult(b), nil
		}
	}
	moves, err := resourceMoves(req.Name, entries)
	if err != nil {
		return BranchesCleanResult{}, err
	}
	g := &gitReader{ctx: ctx, run: r.git, dir: dir}
	origin, _ := g.out("remote", "get-url", "origin")
	origin = strings.TrimSpace(origin)
	repo, err := r.tidyRepo(ctx, dir, origin)
	if err != nil {
		return BranchesCleanResult{}, err
	}
	result := BranchesCleanResult{Deleted: []string{}, Folders: moveFolders(moves)}
	var hits []linkHit
	if repo != "" {
		_, trunkRef := resolveTrunk(ctx, r.git, dir)
		if files := trunkLinks(g, trunkRef, repo, req.Name); len(files) > 0 {
			return linkedResult(result, uimsg.Make("mission.branches.tidyTrunkLinked", "branch", req.Name, "links", shownLinks(files)),
				fmt.Sprintf("%s is kept: files of the trunk still link to it: %s", req.Name, shownLinks(files))), nil
		}
		if hits, err = scanLinks(ctx, r.git, dir, repo, []string{req.Name}); err != nil {
			return BranchesCleanResult{}, uimsg.Errorf(uimsg.Make("mission.branches.tidyScan", "detail", err.Error()), "the links to %s could not be read: %w", req.Name, err)
		}
	}
	if result.Copied, err = r.commitToPrAssets(ctx, dir, req.Name, entries[0].resNumber, moves, origin != ""); err != nil {
		return BranchesCleanResult{}, err
	}
	if repo != "" {
		rules := rewriteRules(repo, req.Name, moves)
		rewritten, linked, err := rewriteHits(ctx, r.git, dir, repo, req.Name, rules, hits)
		result.Rewritten = rewritten
		var edit linkError
		if errors.As(err, &edit) {
			return result, uimsg.Errorf(uimsg.Make("mission.branches.tidyEdit", "url", edit.hit.Url, "detail", edit.err.Error()),
				"%s could not be rewritten: %v", edit.hit.Url, edit.err)
		}
		if err != nil {
			return result, err
		}
		if len(linked) > 0 {
			return linkedResult(result, uimsg.Make("mission.branches.tidyLinked", "branch", req.Name, "links", shownLinks(linked)),
				fmt.Sprintf("%s is kept: %s still link to it", req.Name, shownLinks(linked))), nil
		}
	}
	if result.Deleted, err = r.deleteBranchEntries(ctx, dir, entries); err != nil {
		return result, err
	}
	return result, nil
}

// linkedResult is a result whose branch was kept because links to it are left.
func linkedResult(result BranchesCleanResult, text *uimsg.Text, english string) BranchesCleanResult {
	result.Failed++
	result.Errors = append(result.Errors, english)
	result.ErrorsText = append(result.ErrorsText, text)
	return result
}

// shownLinks names the first few of a list, with how many more there are.
func shownLinks(items []string) string {
	if len(items) <= maxLinkedShown {
		return strings.Join(items, ", ")
	}
	return strings.Join(items[:maxLinkedShown], ", ") + fmt.Sprintf(" +%d", len(items)-maxLinkedShown)
}

const maxLinkedShown = 5
