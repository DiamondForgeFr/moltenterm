// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
)

// The fixtures of #2606: a project whose resource branches (orphan or not, image-only, mixed) and closed pull
// requests' branches the cleaning reads, and a fake GitHub that holds the bodies a branch's links hide in.

const fakeRepo = "acme/widgets"

type fakeItem struct {
	kind   string
	id     int64
	number int
	body   string
}

// fakeForge answers the gh calls of the plan and of the move into pr-assets, and keeps what it was asked to edit.
type fakeForge struct {
	lock    sync.Mutex
	noForge bool
	// closedJson answers `pr list --state closed`.
	closedJson string
	items      []*fakeItem
	patched    []string
	apiCalls   int
	failScan   bool
	// failEdit: the endpoint whose edit GitHub refuses.
	failEdit string
}

func (g *fakeForge) add(kind string, id int64, number int, body string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.items = append(g.items, &fakeItem{kind: kind, id: id, number: number, body: body})
}

func (g *fakeForge) bodyOf(kind string, id int64) string {
	g.lock.Lock()
	defer g.lock.Unlock()
	for _, item := range g.items {
		if item.kind == kind && item.id == id {
			return item.body
		}
	}
	return ""
}

func (g *fakeForge) setBody(kind string, id int64, body string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	for _, item := range g.items {
		if item.kind == kind && item.id == id {
			item.body = body
		}
	}
}

func (g *fakeForge) patchedEndpoints() []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return append([]string{}, g.patched...)
}

func (g *fakeForge) apiCallCount() int {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.apiCalls
}

func (g *fakeForge) countAPI() {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.apiCalls++
}

func (g *fakeForge) setClosed(answer string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.closedJson = answer
}

func (g *fakeForge) closedAnswer() string {
	g.lock.Lock()
	defer g.lock.Unlock()
	if g.closedJson == "" {
		return "[]"
	}
	return g.closedJson
}

var quotedRegex = regexp.MustCompile(`"([^"]*)"`)

// scan answers `gh api --paginate repos/<repo>/<endpoint> --jq <filter>`: the items of the endpoint whose body holds one
// of the filter's needles, as the projection prints them, one JSON object a line.
func (g *fakeForge) scan(endpoint string, filter string) ([]byte, error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	if g.failScan {
		return nil, errors.New("gh: HTTP 502")
	}
	kind := linkKindIssue
	switch {
	case strings.HasPrefix(endpoint, "issues/comments"):
		kind = linkKindComment
	case strings.HasPrefix(endpoint, "pulls/comments"):
		kind = linkKindReview
	}
	list := filter[:strings.Index(filter, "] | any")]
	var needles []string
	for _, m := range quotedRegex.FindAllStringSubmatch(list, -1) {
		needles = append(needles, m[1])
	}
	var out strings.Builder
	for _, item := range g.items {
		if item.kind != kind {
			continue
		}
		for _, needle := range needles {
			if strings.Contains(strings.ToLower(item.body), needle) {
				hit := linkHit{Kind: item.kind, Id: item.id, Number: item.number, Url: fakeUrl(item), Body: item.body}
				raw, _ := json.Marshal(hit)
				out.Write(raw)
				out.WriteString("\n")
				break
			}
		}
	}
	return []byte(out.String()), nil
}

func fakeUrl(item *fakeItem) string {
	return fmt.Sprintf("https://github.com/%s/issues/%d#%s-%d", fakeRepo, item.number, item.kind, item.id)
}

// patch answers `gh api -X PATCH repos/<repo>/<endpoint> -f body=…`.
func (g *fakeForge) patch(endpoint string, body string) ([]byte, error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	if endpoint == g.failEdit {
		return nil, errors.New("gh: HTTP 403")
	}
	kind, id := linkKindIssue, int64(0)
	switch {
	case strings.HasPrefix(endpoint, "issues/comments/"):
		kind = linkKindComment
		fmt.Sscanf(strings.TrimPrefix(endpoint, "issues/comments/"), "%d", &id)
	case strings.HasPrefix(endpoint, "pulls/comments/"):
		kind = linkKindReview
		fmt.Sscanf(strings.TrimPrefix(endpoint, "pulls/comments/"), "%d", &id)
	default:
		fmt.Sscanf(strings.TrimPrefix(endpoint, "issues/"), "%d", &id)
	}
	for _, item := range g.items {
		if item.kind == kind && item.id == id {
			item.body = body
			g.patched = append(g.patched, endpoint)
			raw, _ := json.Marshal(map[string]string{"body": item.body})
			return raw, nil
		}
	}
	return nil, errors.New("gh: HTTP 404")
}

func (g *fakeForge) handle(args []string) ([]byte, error) {
	call := strings.Join(args, " ")
	prefix := "repos/" + fakeRepo + "/"
	switch {
	case strings.HasPrefix(call, "pr list --state open"), strings.HasPrefix(call, "pr list --state merged"):
		return []byte(`[]`), nil
	case strings.HasPrefix(call, "pr list --state closed"):
		return []byte(g.closedAnswer()), nil
	case strings.HasPrefix(call, "repo view --json deleteBranchOnMerge"):
		return []byte(`{"deleteBranchOnMerge":true}`), nil
	case strings.HasPrefix(call, "repo view --json nameWithOwner"):
		if g.noForge {
			return nil, errors.New("none of the git remotes configured for this repository point to a known GitHub host")
		}
		return []byte(`{"nameWithOwner":"` + fakeRepo + `","url":"https://github.com/` + fakeRepo + `"}`), nil
	case len(args) == 5 && args[0] == "api" && args[1] == "--paginate" && strings.HasPrefix(args[2], prefix) && args[3] == "--jq":
		g.countAPI()
		return g.scan(strings.TrimPrefix(args[2], prefix), args[4])
	case len(args) == 6 && args[0] == "api" && args[1] == "-X" && args[2] == "PATCH" && strings.HasPrefix(args[3], prefix) && args[4] == "-f" && strings.HasPrefix(args[5], "body="):
		g.countAPI()
		return g.patch(strings.TrimPrefix(args[3], prefix), strings.TrimPrefix(args[5], "body="))
	}
	return nil, errors.New("unexpected gh " + call)
}

// forgeRunner runs git for real with an identity (the pr-assets commit is made through plumbing, which needs one) and the
// environment the code under test asks for, answers gh with the fake and, with a forge, says origin is on GitHub.
func forgeRunner(gh *fakeForge, forge bool) Runner {
	return func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "gh" {
			return gh.handle(args)
		}
		if forge && name == "git" && strings.Join(args, " ") == "remote get-url origin" {
			return []byte("https://github.com/" + fakeRepo + ".git\n"), nil
		}
		cmd := exec.CommandContext(ctx, name, args...)
		cmd.Dir = dir
		cmd.Env = append(append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t"), runEnvOf(ctx)...)
		out, err := cmd.Output()
		if err != nil {
			var failed *exec.ExitError
			if errors.As(err, &failed) {
				return out, fmt.Errorf("%s %s: %s", name, strings.Join(args, " "), strings.TrimSpace(string(failed.Stderr)))
			}
			return out, err
		}
		return out, nil
	}
}

func commitFiles(t *testing.T, dir string, files map[string]string, msg string) {
	t.Helper()
	for file, content := range files {
		full := filepath.Join(dir, file)
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", msg)
}

// orphanBranch makes a branch with no history in common with develop, holding only these files, and pushes it.
func orphanBranch(t *testing.T, dir string, name string, files map[string]string, msg string) {
	t.Helper()
	gitIn(t, dir, "checkout", "-q", "--orphan", name)
	gitIn(t, dir, "rm", "-rfq", ".")
	commitFiles(t, dir, files, msg)
	gitIn(t, dir, "push", "-q", "origin", name)
	gitIn(t, dir, "checkout", "-q", "-f", "develop")
}

// branchFrom makes a branch from develop with these files and pushes it.
func branchFrom(t *testing.T, dir string, name string, files map[string]string, msg string) {
	t.Helper()
	gitIn(t, dir, "checkout", "-q", "-b", name, "develop")
	commitFiles(t, dir, files, msg)
	gitIn(t, dir, "push", "-q", "origin", name)
	gitIn(t, dir, "checkout", "-q", "develop")
}

func pngOf(name string) string {
	return "\x89PNG, a fake image: " + name + "\n"
}

type resourceOptions struct {
	// forge: origin is on GitHub, as the fake GitHub says.
	forge bool
	// A file of the trunk that links to screenshots/pr-2389.
	trunkLink bool
	// prAssets: "" none, "other" one with the folder 2389 already holding an image under another content.
	prAssets string
	// noOrigin: the project has no remote at all.
	noOrigin bool
	// lean: only the branches the move and the deletion need, which costs fewer git calls.
	lean bool
}

type resourceFixture struct {
	r      *Runs
	dir    string
	origin string
	gh     *fakeForge
	opts   resourceOptions
}

// makeResourceFixture builds the cases of #2606: orphan branches (screenshots/pr-2389, evidence/2375, evidence/1200,
// assets/pictures, assets/nonumber, design/mockups, screenshots/mixed-2400), a branch from develop that only adds
// images (assets/2422-comment-screenshots) and one that adds an image and code (assets/2501-with-code), one that
// edits an image the trunk has (assets/2502-edits-logo), the pr-assets branch, and the branches of two pull requests
// closed without a merge: #1200 (feature/1184-view-states, with a commit its pull request never had) and #1210.
func makeResourceFixture(t *testing.T, opts resourceOptions) *resourceFixture {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("uses git from the PATH")
	}
	origin := t.TempDir()
	gitIn(t, origin, "init", "-q", "--bare", "-b", "develop")
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "develop")
	gitIn(t, dir, "remote", "add", "origin", origin)
	files := map[string]string{"a.txt": "a\n", "docs/logo.png": pngOf("logo")}
	if opts.trunkLink {
		files["docs/shots.md"] = "The screenshots: https://github.com/acme/widgets/blob/screenshots/pr-2389/pr-2389/acme.png\n"
	}
	commitFiles(t, dir, files, "init")
	gitIn(t, dir, "push", "-q", "origin", "develop")

	orphanBranch(t, dir, "screenshots/pr-2389", map[string]string{
		"pr-2389/acme.png": pngOf("acme"), "pr-2389/borealis.png": pngOf("borealis"),
	}, "chore(#2389): screenshots for the pull request")
	orphanBranch(t, dir, "evidence/2375", map[string]string{
		"after.gif": pngOf("after"), "before.gif": pngOf("before"),
	}, "evidence for #2375: recordings of the final build")
	if !opts.lean {
		orphanBranch(t, dir, "evidence/1200", map[string]string{"proof.png": pngOf("proof")}, "evidence")
		orphanBranch(t, dir, "assets/pictures", map[string]string{"shot.png": pngOf("shot")},
			"chore(#2389): screenshots taken after the review")
		branchFrom(t, dir, "assets/2501-with-code", map[string]string{"x.png": pngOf("x"), "main.go": "package main\n"}, "mixed with code")
		branchFrom(t, dir, "assets/2502-edits-logo", map[string]string{"docs/logo.png": pngOf("logo, retouched")}, "edits an image the trunk has")
	}
	orphanBranch(t, dir, "assets/nonumber", map[string]string{"pic.png": pngOf("pic")}, "pictures")
	orphanBranch(t, dir, "design/mockups", map[string]string{
		"README.md":                    "Validated mockups, one folder per ticket.\n",
		"2511/mockup-2511.html":        "<html>2511</html>\n",
		"2511/mockup-1-first-time.png": pngOf("m1"),
		"2583/mockup-2583.html":        "<html>2583</html>\n",
		"2583/mockup.png":              pngOf("m2"),
	}, "docs(#2583): keep the validated mockups of #2583 and #2511 with their screenshots")
	orphanBranch(t, dir, "screenshots/mixed-2400", map[string]string{"shot.png": pngOf("mixed"), "notes.go": "package notes\n"}, "mixed")
	branchFrom(t, dir, "assets/2422-comment-screenshots", map[string]string{
		"comment-list.png": pngOf("list"), "comment-open.png": pngOf("open"),
	}, "chore(#2422): synthetic screenshots")

	switch opts.prAssets {
	case "other":
		orphanBranch(t, dir, "pr-assets", map[string]string{"1409/old.png": pngOf("old"), "2389/acme.png": pngOf("another acme")}, "docs: old assets")
	default:
		orphanBranch(t, dir, "pr-assets", map[string]string{"1409/old.png": pngOf("old")}, "docs: old assets")
	}

	gitIn(t, dir, "checkout", "-q", "-b", "feature/1184-view-states", "develop")
	commitFiles(t, dir, map[string]string{"views.txt": "views\n"}, "feat(#1184): the view states")
	gitIn(t, dir, "tag", "pr1200-head")
	commitFiles(t, dir, map[string]string{"views.txt": "views, after the pull request closed\n"}, "fix(#1184): a commit pushed after")
	gitIn(t, dir, "push", "-q", "origin", "feature/1184-view-states")
	gitIn(t, dir, "checkout", "-q", "-b", "feature/1190-simple", "develop")
	commitFiles(t, dir, map[string]string{"simple.txt": "simple\n"}, "feat(#1190): simple")
	gitIn(t, dir, "push", "-q", "origin", "feature/1190-simple")
	gitIn(t, dir, "checkout", "-q", "develop")

	gh := &fakeForge{noForge: !opts.forge}
	gh.closedJson = fmt.Sprintf(`[
		{"number":1200,"headRefName":"feature/1184-view-states","headRefOid":%q,"state":"CLOSED","closedAt":"2026-05-04T10:00:00Z","mergedAt":null,"isCrossRepository":false},
		{"number":1210,"headRefName":"feature/1190-simple","headRefOid":%q,"state":"CLOSED","closedAt":"2026-05-05T10:00:00Z","mergedAt":null,"isCrossRepository":false},
		{"number":1211,"headRefName":"feature/1190-simple","headRefOid":%q,"state":"MERGED","closedAt":"2026-05-06T10:00:00Z","mergedAt":"2026-05-06T10:00:00Z","isCrossRepository":false}]`,
		headOf(t, dir, "pr1200-head"), headOf(t, dir, "feature/1190-simple"), headOf(t, dir, "develop"))

	data := t.TempDir()
	r := makeTestRuns(filepath.Join(data, "runs"), MakeTrustStore(filepath.Join(data, TrustFileName)), nil)
	t.Cleanup(func() { waitRunsIdle(t, r) })
	r.treeCwds = func() []procCwd { return nil }
	r.git = forgeRunner(gh, opts.forge)
	if opts.noOrigin {
		gitIn(t, dir, "remote", "remove", "origin")
	}
	return &resourceFixture{r: r, dir: dir, origin: origin, gh: gh, opts: opts}
}

// onOrigin lists the files of a branch of the bare origin.
func (fx *resourceFixture) onOrigin(t *testing.T, branch string) []string {
	t.Helper()
	out := gitIn(t, fx.origin, "ls-tree", "-r", "--name-only", branch)
	if out == "" {
		return nil
	}
	files := strings.Split(out, "\n")
	sort.Strings(files)
	return files
}

func (fx *resourceFixture) branchExistsOnOrigin(t *testing.T, branch string) bool {
	t.Helper()
	return gitIn(t, fx.origin, "branch", "--list", branch) != ""
}

func (fx *resourceFixture) branchExistsLocally(t *testing.T, branch string) bool {
	t.Helper()
	return gitIn(t, fx.dir, "branch", "--list", branch) != ""
}

// rowOf finds a plan row by its label ("origin/…" for the copy on origin).
func rowOf(t *testing.T, plan BranchesPlan, label string) BranchPlan {
	t.Helper()
	for _, b := range plan.Branches {
		if branchLabel(b) == label {
			return b
		}
	}
	t.Fatalf("no row %s in %v", label, planOf(plan))
	return BranchPlan{}
}
