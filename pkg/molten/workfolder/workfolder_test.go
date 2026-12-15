// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package workfolder

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var testDay = time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

// gitRepo makes a repository in a temporary folder. Git reads nothing of the developer's own configuration.
func gitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-q")
	return dir
}

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+filepath.Join(t.TempDir(), "gitconfig"), "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return string(out)
}

func write(t *testing.T, path string, content string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func titled(title string) func(int) string {
	return func(int) string { return title }
}

func TestEnsureMakesTheTicketFolderNamedAfterItsTitle(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, err := Ensure(project, 2969, titled("Agents' work folder in the project, shown in Materials"), testDay)
	if err != nil {
		t.Fatal(err)
	}
	if f.Name != "2969-agents-work-folder-in-the-project-shown" || !f.Created || f.Ticket != 2969 {
		t.Errorf("folder: %+v", f)
	}
	if f.Path != filepath.Join(project, ".molten", "work", "2969-agents-work-folder-in-the-project-shown") {
		t.Errorf("path: %s", f.Path)
	}
	if info, err := os.Stat(f.Path); err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 {
		t.Errorf("the folder is made with mode 0700: %v %v", info, err)
	}
	again, err := Ensure(project, 2969, titled("A different title now"), testDay)
	if err != nil {
		t.Fatal(err)
	}
	if again.Path != f.Path || again.Created {
		t.Errorf("a ticket that has a folder keeps it and a repeat creates nothing: %+v", again)
	}
}

func TestEnsureWithoutATitleIsTheNumberAlone(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, err := Ensure(project, 2969, titled(""), testDay)
	if err != nil {
		t.Fatal(err)
	}
	if f.Name != "2969" {
		t.Errorf("gh did not answer: %s", f.Name)
	}
	nilTitle, err := Ensure(t.TempDir(), 12, nil, testDay)
	if err != nil || nilTitle.Name != "12" {
		t.Errorf("no title function: %+v %v", nilTitle, err)
	}
}

func TestEnsureFindsTheFolderATicketHasWhateverItsName(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	root := Root(project)
	os.MkdirAll(filepath.Join(root, "2969-old-title"), 0o700)
	os.MkdirAll(filepath.Join(root, "29690-another-ticket"), 0o700)
	asked := false
	f, err := Ensure(project, 2969, func(int) string { asked = true; return "New title" }, testDay)
	if err != nil {
		t.Fatal(err)
	}
	if f.Name != "2969-old-title" || f.Created || asked {
		t.Errorf("an existing folder is kept and gh is not asked: %+v asked=%v", f, asked)
	}
}

func TestEnsureWithoutATicketIsTheDaysMiscFolder(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, err := Ensure(project, 0, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	if f.Name != "misc/2026-12-15" || f.Path != filepath.Join(project, ".molten", "work", "misc", "2026-12-15") || f.Ticket != 0 {
		t.Errorf("misc folder: %+v", f)
	}
}

func TestTheGitignoreIsWrittenOnceAndNothingOfTheFolderIsEverCommitted(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, err := Ensure(project, 2969, titled("Work folder"), testDay)
	if err != nil {
		t.Fatal(err)
	}
	ignore := filepath.Join(Root(project), ".gitignore")
	data, err := os.ReadFile(ignore)
	if err != nil || string(data) != "*\n" {
		t.Fatalf("the work folder's .gitignore holds *: %q %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(project, ".gitignore")); err == nil {
		t.Errorf("the project's own .gitignore is never touched or made")
	}
	write(t, filepath.Join(f.Path, "mockup.html"), "<html></html>")
	write(t, filepath.Join(f.Path, "shots", "one.png"), "png")
	if status := runGit(t, project, "status", "--porcelain", "--untracked-files=all"); strings.TrimSpace(status) != "" {
		t.Errorf("git sees nothing of the work folder:\n%s", status)
	}
	runGit(t, project, "add", "-A")
	if staged := runGit(t, project, "diff", "--cached", "--name-only"); strings.TrimSpace(staged) != "" {
		t.Errorf("git add -A stages nothing of the work folder:\n%s", staged)
	}

	// Written once: a later call, and a folder for another ticket, leave the file as the developer made it.
	os.WriteFile(ignore, []byte("*\n!keep-me\n"), 0o644)
	if _, err := Ensure(project, 7, titled("Another"), testDay); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(ignore); string(data) != "*\n!keep-me\n" {
		t.Errorf("the .gitignore is not written again: %q", data)
	}
	os.Remove(ignore)
	if _, err := Protect(project); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(ignore); string(data) != "*\n" {
		t.Errorf("a missing .gitignore is written back: %q", data)
	}
	os.WriteFile(ignore, []byte("*\n# mine\n"), 0o644)
	if _, err := Protect(project); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(ignore); string(data) != "*\n# mine\n" {
		t.Errorf("and only once: %q", data)
	}
}

func TestAFolderOutsideTheProjectIsRefused(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	outside := t.TempDir()
	os.MkdirAll(filepath.Join(project, ".molten"), 0o700)
	if err := os.Symlink(outside, filepath.Join(project, ".molten", "work")); err != nil {
		t.Skipf("no links here: %v", err)
	}
	if _, err := Ensure(project, 5, nil, testDay); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf("the work folder is a link out: %v", err)
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Errorf("nothing was made outside the project: %v", entries)
	}

	other := t.TempDir()
	root := Root(other)
	os.MkdirAll(root, 0o700)
	target := t.TempDir()
	if err := os.Symlink(target, filepath.Join(root, "5-escape")); err != nil {
		t.Skip(err)
	}
	if _, err := Ensure(other, 5, titled("Escape"), testDay); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf("a link planted as the ticket's folder leads out: %v", err)
	}
	if entries, _ := os.ReadDir(target); len(entries) != 0 {
		t.Errorf("nothing was made through the link: %v", entries)
	}
}

func TestADanglingLinkInThePlaceOfTheFolderIsRefused(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	os.MkdirAll(Root(project), 0o700)
	if err := os.Symlink(filepath.Join(t.TempDir(), "gone"), filepath.Join(Root(project), "misc")); err != nil {
		t.Skip(err)
	}
	if _, err := Ensure(project, 0, nil, testDay); err == nil {
		t.Errorf("misc is a link that leads nowhere")
	}
}

func TestEnsureRefusesWhatIsNoProjectFolder(t *testing.T) {
	t.Parallel()
	if _, err := Ensure("", 1, nil, testDay); err == nil {
		t.Errorf("no folder")
	}
	if _, err := Ensure("relative/folder", 1, nil, testDay); err == nil {
		t.Errorf("a relative folder")
	}
	if _, err := Ensure(t.TempDir(), -3, nil, testDay); err == nil {
		t.Errorf("a negative ticket")
	}
	if _, err := ProjectRoot(t.TempDir()); err == nil {
		t.Errorf("a folder that is in no repository is no project: %v", err)
	}
	if _, err := ProjectRoot("relative"); err == nil {
		t.Errorf("a relative folder")
	}
}

func TestProjectRootOfAWorktreeIsTheMainCheckout(t *testing.T) {
	t.Parallel()
	main := gitRepo(t)
	write(t, filepath.Join(main, "a.txt"), "a")
	runGit(t, main, "add", "a.txt")
	runGit(t, main, "commit", "-q", "-m", "first")
	tree := filepath.Join(t.TempDir(), "tree")
	runGit(t, main, "worktree", "add", "-q", "-b", "feature/9-x", tree)
	sub := filepath.Join(tree, "pkg", "deep")
	os.MkdirAll(sub, 0o755)
	got, err := ProjectRoot(sub)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := filepath.EvalSymlinks(main)
	if gotReal, _ := filepath.EvalSymlinks(got); gotReal != want {
		t.Errorf("a worktree writes into the main checkout's folder: %s, want %s", got, want)
	}
	if plain, err := ProjectRoot(filepath.Join(main, "nowhere")); err != nil || plain != filepath.Clean(main) {
		t.Errorf("the main checkout is its own project: %s %v", plain, err)
	}
}

func TestSlugAndNames(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"Agents' work folder in the project, shown in Materials":          "agents-work-folder-in-the-project-shown",
		"Agents' work folder in the project, shown in Materials and kept": "agents-work-folder-in-the-project-shown",
		"  Éléphant à l'œuvre  ":                                          "elephant-a-l-oeuvre",
		"!!!":                                                             "",
		"../../etc/passwd":                                                "etc-passwd",
		"UPPER_case.and/slash":                                            "upper-case-and-slash",
		"日本語":                                                             "",
	}
	for title, want := range cases {
		if got := Slug(title); got != want {
			t.Errorf("Slug(%q) = %q, want %q", title, got, want)
		}
	}
	if got := Slug(strings.Repeat("word ", 30)); len(got) > 40 || strings.HasSuffix(got, "-") || !strings.HasPrefix(got, "word-word") {
		t.Errorf("a long title is cut at a word: %q", got)
	}
	if got := FolderName(12, "A title"); got != "12-a-title" {
		t.Errorf("name: %s", got)
	}
	if got := FolderName(12, "!!"); got != "12" {
		t.Errorf("a title with nothing to keep: %s", got)
	}
	for name, want := range map[string]int{"2969": 2969, "2969-work": 2969, "02969-x": 2969, "x-2969": 0, "2969x": 0, "": 0, "misc": 0, "12345678901": 0} {
		if got := TicketOfName(name); got != want {
			t.Errorf("TicketOfName(%q) = %d, want %d", name, got, want)
		}
	}
	safe := map[string]string{
		"report.html":    "report.html",
		"a/b\\c:d*e?.md": "a-b-c-d-e-.md",
		".hidden":        "hidden",
		"../escape.html": "-escape.html",
		"name. ":         "name",
		"":               "file",
		"...":            "file",
		"bad\x00\x07‮":   "bad",
	}
	for in, want := range safe {
		got := SafeName(in)
		if got != want {
			t.Errorf("SafeName(%q) = %q, want %q", in, got, want)
		}
		if strings.ContainsAny(got, `/\`) || strings.HasPrefix(got, ".") {
			t.Errorf("SafeName(%q) is not a safe name: %q", in, got)
		}
	}
	long := SafeName(strings.Repeat("x", 300) + ".html")
	if len([]rune(long)) != 120 || !strings.HasSuffix(long, ".html") {
		t.Errorf("a long name keeps its extension: %d %s", len(long), long[len(long)-10:])
	}
}

func TestLocateSaysWhichFolderAFileIsIn(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	root := Root(project)
	cases := []struct {
		rel    string
		name   string
		ticket int
		ok     bool
	}{
		{"2969-work/mock.html", "2969-work", 2969, true},
		{"2969-work/deep/er/shot.png", "2969-work", 2969, true},
		{"2969/a.md", "2969", 2969, true},
		{"misc/2026-12-15/a.md", "misc/2026-12-15", 0, true},
		{"misc/a.md", "misc", 0, true},
		{"notes/a.md", "notes", 0, true},
		{"loose.md", "", 0, true},
	}
	for _, c := range cases {
		path := write(t, filepath.Join(root, filepath.FromSlash(c.rel)), "x")
		name, ticket, ok := Locate(project, path)
		if name != c.name || ticket != c.ticket || ok != c.ok {
			t.Errorf("Locate(%s) = %q %d %v, want %q %d %v", c.rel, name, ticket, ok, c.name, c.ticket, c.ok)
		}
	}
	for _, outside := range []string{
		filepath.Join(project, "README.md"),
		filepath.Join(project, ".molten", "project.json"),
		filepath.Join(project, ".molten", "workish", "a.md"),
		filepath.Join(root, "..", "x.md"),
		root,
		filepath.Join(t.TempDir(), "a.md"),
	} {
		if _, _, ok := Locate(project, outside); ok {
			t.Errorf("%s is not in the work folder", outside)
		}
	}
	if Inside(project, filepath.Join(root, "2969", "a.md")) != true || Inside("", "/x") || Inside(project, "") {
		t.Errorf("Inside")
	}
}

func TestPlaceCopiesAFileOnceWhateverTheTimesItIsShown(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, _ := Ensure(project, 7, nil, testDay)
	src := write(t, filepath.Join(t.TempDir(), "Mock up.md"), "# Plan")
	main, wrote, err := Place(f, []Piece{{Src: src}})
	if err != nil || !wrote || main != filepath.Join(f.Path, "Mock up.md") {
		t.Fatalf("first copy: %s %v %v", main, wrote, err)
	}
	if data, _ := os.ReadFile(main); string(data) != "# Plan" {
		t.Errorf("content: %q", data)
	}
	if info, _ := os.Stat(main); info.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", info.Mode().Perm())
	}
	again, wrote, err := Place(f, []Piece{{Src: src}})
	if err != nil || wrote || again != main {
		t.Errorf("the same file shown again is the same copy: %s %v %v", again, wrote, err)
	}
	elsewhere := write(t, filepath.Join(t.TempDir(), "Mock up.md"), "# Plan")
	same, wrote, err := Place(f, []Piece{{Src: elsewhere}})
	if err != nil || wrote || same != main {
		t.Errorf("the same content from another folder is no second copy: %s %v %v", same, wrote, err)
	}
	if entries, _ := os.ReadDir(f.Path); len(entries) != 1 {
		t.Errorf("one file in the folder: %v", entries)
	}
}

func TestPlaceNeverOverwritesADifferentFileOfTheSameName(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, _ := Ensure(project, 7, nil, testDay)
	first := write(t, filepath.Join(t.TempDir(), "plan.md"), "one")
	second := write(t, filepath.Join(t.TempDir(), "plan.md"), "two")
	a, _, err := Place(f, []Piece{{Src: first}})
	if err != nil {
		t.Fatal(err)
	}
	b, wrote, err := Place(f, []Piece{{Src: second}})
	if err != nil || !wrote || b == a || filepath.Base(b) != "plan-2.md" {
		t.Fatalf("another content gets another name: %s %v %v", b, wrote, err)
	}
	if data, _ := os.ReadFile(a); string(data) != "one" {
		t.Errorf("the first copy is untouched: %q", data)
	}
}

func TestPlaceKeepsAPagesLayoutInAFolderOfItsOwn(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, _ := Ensure(project, 7, nil, testDay)
	dir := t.TempDir()
	page := write(t, filepath.Join(dir, "mock.html"), `<img src="shots/a.png">`)
	shot := write(t, filepath.Join(dir, "shots", "a.png"), "png")
	main, wrote, err := Place(f, []Piece{{Src: page}, {Src: shot, Rel: "shots/a.png"}})
	if err != nil || !wrote {
		t.Fatal(err)
	}
	if main != filepath.Join(f.Path, "mock", "mock.html") {
		t.Errorf("a page with files goes in a folder of its name: %s", main)
	}
	if data, _ := os.ReadFile(filepath.Join(f.Path, "mock", "shots", "a.png")); string(data) != "png" {
		t.Errorf("its image is beside it, where the page looks: %q", data)
	}
	again, wrote, err := Place(f, []Piece{{Src: page}, {Src: shot, Rel: "shots/a.png"}})
	if err != nil || wrote || again != main {
		t.Errorf("shown again, it is the same copy: %s %v %v", again, wrote, err)
	}
	if _, _, err := Place(f, []Piece{{Src: page}, {Src: shot, Rel: "../../escape.png"}}); err == nil {
		t.Errorf("a piece that climbs out of the copy is refused")
	}
	if _, err := os.Stat(filepath.Join(f.Root, "escape.png")); err == nil {
		t.Errorf("nothing was written outside the folder")
	}
}

func TestRefreshBringsACopyUpToDateInPlace(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	f, _ := Ensure(project, 7, nil, testDay)
	dir := t.TempDir()
	page := write(t, filepath.Join(dir, "mock.html"), `<img src="a.png">`)
	shot := write(t, filepath.Join(dir, "a.png"), "v1")
	pieces := []Piece{{Src: page}, {Src: shot, Rel: "a.png"}}
	main, _, err := Place(f, pieces)
	if err != nil {
		t.Fatal(err)
	}
	if changed, err := Refresh(project, main, pieces); err != nil || changed {
		t.Errorf("nothing changed: %v %v", changed, err)
	}
	os.WriteFile(shot, []byte("v2 changed afterwards"), 0o644)
	if changed, err := Refresh(project, main, pieces); err != nil || changed {
		t.Errorf("a piece that is there is left as it is, only the main file is written over: %v %v", changed, err)
	}
	if data, _ := os.ReadFile(filepath.Join(filepath.Dir(main), "a.png")); string(data) != "v1" {
		t.Errorf("a copy never takes the place of a piece: %q", data)
	}
	os.WriteFile(page, []byte(`<img src="a.png"><img src="b.png">`), 0o644)
	capture := write(t, filepath.Join(dir, "b.png"), "captured afterwards")
	pieces = append(pieces, Piece{Src: capture, Rel: "b.png"})
	changed, err := Refresh(project, main, pieces)
	if err != nil || !changed {
		t.Fatalf("the page received its capture afterwards: %v %v", changed, err)
	}
	if data, _ := os.ReadFile(filepath.Join(filepath.Dir(main), "b.png")); string(data) != "captured afterwards" {
		t.Errorf("the capture is added: %q", data)
	}
	if data, _ := os.ReadFile(main); !strings.Contains(string(data), "b.png") {
		t.Errorf("the main file follows: %q", data)
	}
	if entries, _ := os.ReadDir(f.Path); len(entries) != 1 {
		t.Errorf("still one copy: %v", entries)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(main), "*.tmp-*")); len(left) != 0 {
		t.Errorf("no temporary file is left behind: %v", left)
	}
	if _, err := Refresh(project, filepath.Join(dir, "mock.html"), pieces); err == nil {
		t.Errorf("a file outside the work folder is never written over")
	}
}

func TestTicketTitleAsksGhAndSaysNothingWhenItDoesNotAnswer(t *testing.T) {
	prev := Gh
	t.Cleanup(func() { Gh = prev })
	var got []string
	Gh = func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		got = append([]string{dir}, args...)
		return []byte("  The title \n"), nil
	}
	if title := TicketTitle("/project", 2969); title != "The title" {
		t.Errorf("title: %q", title)
	}
	if strings.Join(got, " ") != "/project issue view 2969 --json title --jq .title" {
		t.Errorf("gh was asked: %v", got)
	}
	Gh = func(ctx context.Context, dir string, args ...string) ([]byte, error) {
		return nil, errors.New("not signed in")
	}
	if title := TicketTitle("/project", 2969); title != "" {
		t.Errorf("gh does not answer: %q", title)
	}
}
