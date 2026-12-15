// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package workfolder

import (
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #2969, security review: a link in the work folder (a cloned repository can carry one) must never lead a write out of
// the project or over a file the project tracks, and git must be asked, not assumed, that what is written is ignored.

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func linkTo(t *testing.T, target string, link string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("no links here: %v", err)
	}
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var rtn []string
	for _, e := range entries {
		rtn = append(rtn, e.Name())
	}
	return rtn
}

func pagePieces(t *testing.T) []Piece {
	t.Helper()
	dir := t.TempDir()
	page := write(t, filepath.Join(dir, "index.html"), `<link href="css/style.css" rel="stylesheet">`)
	style := write(t, filepath.Join(dir, "css", "style.css"), "body{}")
	return []Piece{{Src: page}, {Src: style, Rel: "css/style.css"}}
}

func TestPlaceNeverWritesThroughALinkedSubfolder(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	write(t, filepath.Join(outside, "index.html"), "OUTSIDE")
	write(t, filepath.Join(outside, "css", "style.css"), "OUTSIDE CSS")
	linkTo(t, outside, filepath.Join(f.Path, "index"))
	if _, wrote, err := Place(f, pagePieces(t)); err == nil || wrote || !strings.Contains(err.Error(), "is a link") {
		t.Fatalf("a page whose folder is a link is refused: %v %v", wrote, err)
	}
	if got := readFile(t, filepath.Join(outside, "index.html")); got != "OUTSIDE" {
		t.Errorf("a file outside the project was written over: %q", got)
	}
	if got := readFile(t, filepath.Join(outside, "css", "style.css")); got != "OUTSIDE CSS" {
		t.Errorf("a file outside the project was written over: %q", got)
	}
	if got := names(t, outside); len(got) != 2 {
		t.Errorf("nothing was added outside the project: %v", got)
	}
}

func TestPlaceNeverWritesThroughALinkedFolderBelowTheCopy(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, _ := Ensure(project, 42, nil, testDay)
	outside := t.TempDir()
	write(t, filepath.Join(outside, "style.css"), "OUTSIDE CSS")
	if err := os.MkdirAll(filepath.Join(f.Path, "index"), 0o700); err != nil {
		t.Fatal(err)
	}
	linkTo(t, outside, filepath.Join(f.Path, "index", "css"))
	if _, _, err := Place(f, pagePieces(t)); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Fatalf("a folder of the copy that is a link is refused: %v", err)
	}
	if got := readFile(t, filepath.Join(outside, "style.css")); got != "OUTSIDE CSS" {
		t.Errorf("a file outside the project was written over: %q", got)
	}
	if got := names(t, outside); len(got) != 1 {
		t.Errorf("nothing was added outside the project: %v", got)
	}
}

func TestRefreshNeverWritesThroughALinkedSubfolder(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, _ := Ensure(project, 42, nil, testDay)
	pieces := pagePieces(t)
	main, _, err := Place(f, pieces)
	if err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	write(t, filepath.Join(outside, "style.css"), "OUTSIDE CSS")
	if err := os.RemoveAll(filepath.Join(filepath.Dir(main), "css")); err != nil {
		t.Fatal(err)
	}
	linkTo(t, outside, filepath.Join(filepath.Dir(main), "css"))
	os.WriteFile(pieces[0].Src, []byte("<p>changed</p>"), 0o644)
	if changed, err := Refresh(project, main, pieces); err == nil || changed {
		t.Fatalf("a refresh through a link is refused: %v %v", changed, err)
	}
	if got := readFile(t, filepath.Join(outside, "style.css")); got != "OUTSIDE CSS" {
		t.Errorf("a file outside the project was written over: %q", got)
	}
	if got := readFile(t, main); strings.Contains(got, "changed") {
		t.Errorf("nothing of a refused refresh is written: %q", got)
	}

	// The copy itself reached through a link: the project's own link is refused, whatever it leads to.
	inside := filepath.Join(project, "src")
	write(t, filepath.Join(inside, "x.txt"), "x")
	linkTo(t, inside, filepath.Join(f.Path, "alias"))
	if _, err := Refresh(project, filepath.Join(f.Path, "alias", "index.html"), pieces); err == nil {
		t.Errorf("a copy reached through a link that stays in the project is refused too")
	}
}

func TestAWorkFolderThatIsALinkInsideTheProjectIsRefused(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	src := filepath.Join(project, "src")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	linkTo(t, src, Root(project))
	if _, err := Ensure(project, 5, nil, testDay); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf(".molten/work leads to a folder of the project: %v", err)
	}
	if _, err := os.Stat(filepath.Join(src, ".gitignore")); err == nil {
		t.Errorf("a .gitignore was written into a folder of the project")
	}
	if _, err := Protect(project); err == nil {
		t.Errorf("a link is not protected")
	}
	if ok, err := CheckRoot(project); ok || err == nil {
		t.Errorf("the work folder is a link: %v %v", ok, err)
	}
	if got := names(t, src); len(got) != 0 {
		t.Errorf("nothing was made in the folder of the project: %v", got)
	}

	other := gitRepo(t)
	if err := os.MkdirAll(filepath.Join(other, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	linkTo(t, filepath.Join(other, "src"), filepath.Join(other, MoltenName))
	if _, err := Ensure(other, 5, nil, testDay); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf(".molten leads to a folder of the project: %v", err)
	}
	if got := names(t, filepath.Join(other, "src")); len(got) != 0 {
		t.Errorf("nothing was made through .molten: %v", got)
	}
}

func TestACheckedFolderThatIsSwappedForALinkIsRefused(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, _ := Ensure(project, 42, nil, testDay)
	outside := t.TempDir()
	if err := os.Remove(f.Path); err != nil {
		t.Fatal(err)
	}
	linkTo(t, outside, f.Path)
	src := write(t, filepath.Join(t.TempDir(), "note.md"), "# Note")
	if _, _, err := Place(f, []Piece{{Src: src}}); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Fatalf("the folder Ensure made was swapped for a link: %v", err)
	}
	if got := names(t, outside); len(got) != 0 {
		t.Errorf("nothing was written through the swapped folder: %v", got)
	}
}

func TestACopyNeverTakesTheNameOfAFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	write(t, filepath.Join(dir, "plan.md"), "kept")
	src := write(t, filepath.Join(t.TempDir(), "plan.md"), "new")
	if _, err := copyTo(root, "plan.md", src, false, nil); err != errTaken {
		t.Fatalf("a taken name is reported: %v", err)
	}
	if got := readFile(t, filepath.Join(dir, "plan.md")); got != "kept" {
		t.Errorf("the file was written over: %q", got)
	}
	if _, err := copyTo(root, "fresh.md", src, false, nil); err != nil || readFile(t, filepath.Join(dir, "fresh.md")) != "new" {
		t.Errorf("a free name is written: %v", err)
	}
	sum, err := copyTo(root, "plan.md", src, true, nil)
	if err != nil || readFile(t, filepath.Join(dir, "plan.md")) != "new" {
		t.Errorf("the main file of a refresh is written over: %v", err)
	}
	if want := sha256.Sum256([]byte("new")); sum != want {
		t.Errorf("the hash is of what was written: %x", sum)
	}
	linkTo(t, filepath.Join(dir, "fresh.md"), filepath.Join(dir, "alias.md"))
	if _, err := copyTo(root, "alias.md", src, true, nil); err == nil {
		t.Errorf("a link is never written over, not even by a refresh")
	}
	stale := sha256.Sum256([]byte("kept"))
	if _, err := copyTo(root, "plan.md", write(t, filepath.Join(t.TempDir(), "plan.md"), "newer"), true, &stale); err != errEdited {
		t.Errorf("a file that is no longer what was read is kept: %v", err)
	}
	if got := readFile(t, filepath.Join(dir, "plan.md")); got != "new" {
		t.Errorf("the edited file was written over: %q", got)
	}
	for _, name := range names(t, dir) {
		if strings.Contains(name, ".tmp-") {
			t.Errorf("a temporary file was left behind: %s", name)
		}
	}
}

func TestAGitignoreThatIsALinkIsRefused(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	root := Root(project)
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	outside := write(t, filepath.Join(t.TempDir(), "elsewhere"), "OUTSIDE")
	linkTo(t, outside, filepath.Join(root, IgnoreName))
	if _, err := Ensure(project, 5, nil, testDay); err == nil {
		t.Errorf("a .gitignore that is a link is neither followed nor trusted")
	}
	if got := readFile(t, outside); got != "OUTSIDE" {
		t.Errorf("the file the link leads to was written: %q", got)
	}
}

// What git is asked, not assumed.

func trackedWork(t *testing.T, project string, rel string, content string) string {
	t.Helper()
	path := write(t, filepath.Join(project, filepath.FromSlash(rel)), content)
	runGit(t, project, "add", "-f", "--", rel)
	runGit(t, project, "commit", "-q", "-m", "track "+rel)
	return path
}

func TestGitIsAskedWhetherItWouldTrackWhatIsWritten(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	trackedWork(t, project, ".molten/work/.gitignore", "!*\n")
	rel := ".molten/work/7/new.md"
	if err := IgnoredByGit(project, []string{rel}); err == nil || !strings.Contains(err.Error(), "git would track") {
		t.Fatalf("a tracked .gitignore that takes everything back ignores nothing: %v", err)
	}
	if err := EnsureExclude(project); err != nil {
		t.Fatal(err)
	}
	if err := IgnoredByGit(project, []string{rel, ".molten/work/7/deeper/two.md"}); err != nil {
		t.Errorf("the repository's own exclude ignores the folder whatever its .gitignore says: %v", err)
	}
	if err := IgnoredByGit(project, []string{rel, "README.md"}); err == nil {
		t.Errorf("a path outside the work folder is not ignored")
	}
	if err := IgnoredByGit(t.TempDir(), []string{"anything"}); err != nil {
		t.Errorf("a folder in no repository has nothing to track: %v", err)
	}
	if err := IgnoredByGit(project, nil); err != nil {
		t.Errorf("nothing to check: %v", err)
	}
}

func TestATrackedGitignoreThatTakesEverythingBackStillLeavesTheFolderIgnored(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	trackedWork(t, project, ".molten/work/.gitignore", "!*\n")
	f, err := Ensure(project, 7, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	if f.Warning != IgnoreWarning {
		t.Errorf("the developer is told the .gitignore does not ignore everything: %q", f.Warning)
	}
	src := write(t, filepath.Join(t.TempDir(), "shot.png"), "png")
	main, wrote, err := Place(f, []Piece{{Src: src}})
	if err != nil || !wrote {
		t.Fatalf("the repository's exclude keeps the copy out of git: %v %v", wrote, err)
	}
	if got := readFile(t, main); got != "png" {
		t.Errorf("copy: %q", got)
	}
	if status := runGit(t, project, "status", "--porcelain", "--untracked-files=all"); strings.TrimSpace(status) != "" {
		t.Errorf("git sees the copy:\n%s", status)
	}
	if exclude := readFile(t, filepath.Join(project, ".git", "info", "exclude")); strings.Count(exclude, ExcludeLine) != 1 {
		t.Errorf("the work folder is in info/exclude once: %q", exclude)
	}
}

func TestADeletedGitignoreIsWrittenBackByARefreshAndGitStillIgnores(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, _ := Ensure(project, 7, nil, testDay)
	src := write(t, filepath.Join(t.TempDir(), "plan.md"), "one")
	main, _, err := Place(f, []Piece{{Src: src}})
	if err != nil {
		t.Fatal(err)
	}
	ignore := filepath.Join(Root(project), IgnoreName)
	if err := os.Remove(ignore); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(src, []byte("two, longer"), 0o644)
	changed, err := Refresh(project, main, []Piece{{Src: src}})
	if err != nil || !changed {
		t.Fatalf("refresh: %v %v", changed, err)
	}
	if got := readFile(t, ignore); got != "*\n" {
		t.Errorf("the refresh wrote the work folder's .gitignore back: %q", got)
	}
	if got := readFile(t, main); got != "two, longer" {
		t.Errorf("copy: %q", got)
	}
	os.Remove(ignore)
	if err := os.WriteFile(filepath.Join(project, ".git", "info", "exclude"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(src, []byte("three, longer still"), 0o644)
	if _, err := Refresh(project, main, []Piece{{Src: src}}); err != nil {
		t.Fatal(err)
	}
	if exclude := readFile(t, filepath.Join(project, ".git", "info", "exclude")); !strings.Contains(exclude, ExcludeLine) {
		t.Errorf("and info/exclude is written back: %q", exclude)
	}
	if status := runGit(t, project, "status", "--porcelain", "--untracked-files=all"); strings.TrimSpace(status) != "" {
		t.Errorf("git sees the work folder:\n%s", status)
	}
}

func TestAFileGitTracksIsNeverWrittenOver(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, _ := Ensure(project, 7, nil, testDay)
	tracked := trackedWork(t, project, ".molten/work/7/plan.md", "tracked content")
	src := write(t, filepath.Join(t.TempDir(), "plan.md"), "agent content")
	if changed, err := Refresh(project, tracked, []Piece{{Src: src}}); err == nil || changed || !strings.Contains(err.Error(), "git would track") {
		t.Fatalf("a tracked file is not refreshed: %v %v", changed, err)
	}
	if got := readFile(t, tracked); got != "tracked content" {
		t.Errorf("the tracked file was written over: %q", got)
	}

	// A page whose files git tracks: the copy is refused before any of it is written.
	trackedWork(t, project, ".molten/work/7/index/css/style.css", "tracked css")
	pieces := pagePieces(t)
	if _, wrote, err := Place(f, pieces); err == nil || wrote || !strings.Contains(err.Error(), "git would track") {
		t.Fatalf("a page with a tracked piece is not copied: %v %v", wrote, err)
	}
	if _, err := os.Stat(filepath.Join(f.Path, "index", "index.html")); err == nil {
		t.Errorf("nothing of the refused copy was written")
	}
}

func TestATrackedWorkFolderIsNotWrittenWhenGitWouldTrackTheCopy(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	trackedWork(t, project, ".molten/work/.gitignore", "!*\n")
	trackedWork(t, project, ".molten/work/7/old.md", "old")
	f := Folder{Project: project, Root: Root(project), Path: filepath.Join(Root(project), "7"), Name: "7", Ticket: 7}
	src := write(t, filepath.Join(t.TempDir(), "new.md"), "new")
	if _, wrote, err := Place(f, []Piece{{Src: src}}); err == nil || wrote {
		t.Fatalf("git would track the copy, so it is not made: %v %v", wrote, err)
	}
	if _, err := os.Stat(filepath.Join(f.Path, "new.md")); err == nil {
		t.Errorf("the copy was written")
	}
}

func TestTheRepositorysExcludeIsWrittenOnceAndKeepsWhatIsThere(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	exclude := filepath.Join(project, ".git", "info", "exclude")
	write(t, exclude, "# mine\nnode_modules")
	for i := 0; i < 3; i++ {
		if err := EnsureExclude(project); err != nil {
			t.Fatal(err)
		}
	}
	got := readFile(t, exclude)
	if !strings.HasPrefix(got, "# mine\nnode_modules\n") || strings.Count(got, ExcludeLine) != 1 || !strings.HasSuffix(got, ExcludeLine+"\n") {
		t.Errorf("exclude: %q", got)
	}
	if err := EnsureExclude(t.TempDir()); err != nil {
		t.Errorf("a folder in no repository has none: %v", err)
	}
	runGit(t, project, "config", "user.name", "t")
	write(t, filepath.Join(project, "a.txt"), "a")
	runGit(t, project, "add", "a.txt")
	runGit(t, project, "commit", "-q", "-m", "first")
	tree := filepath.Join(t.TempDir(), "tree")
	runGit(t, project, "worktree", "add", "-q", "-b", "feature/9-x", tree)
	if err := os.WriteFile(exclude, []byte("# mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := EnsureExclude(tree); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, exclude); strings.Count(got, ExcludeLine) != 1 {
		t.Errorf("a worktree shares the main checkout's exclude: %q", got)
	}
}

func TestAnExcludeThatIsALinkIsRefused(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	outside := write(t, filepath.Join(t.TempDir(), "elsewhere"), "OUTSIDE")
	info := filepath.Join(project, ".git", "info")
	if err := os.MkdirAll(info, 0o755); err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(info, "exclude"))
	linkTo(t, outside, filepath.Join(info, "exclude"))
	if err := EnsureExclude(project); err == nil {
		t.Errorf("info/exclude is a link")
	}
	if got := readFile(t, outside); got != "OUTSIDE" {
		t.Errorf("the file the link leads to was written: %q", got)
	}
}

func TestAGitignoreWithoutTheStarIsWarnedAbout(t *testing.T) {
	t.Parallel()
	cases := map[string]bool{
		"*\n":                  true,
		"*\r\n":                true,
		"# mine\n*\n!keep-me":  false,
		"*.png\n":              false,
		"!*\n":                 false,
		"":                     false,
		"  *  \n# comment\n":   true,
		"*\n!important.md\n":   false,
		"/*\n":                 false,
		"*\n*.png\nsecrets/\n": true,
	}
	for text, want := range cases {
		if got := ignoresEverything([]byte(text)); got != want {
			t.Errorf("ignoresEverything(%q) = %v, want %v", text, got, want)
		}
	}
	project := t.TempDir()
	write(t, filepath.Join(Root(project), IgnoreName), "*.png\n")
	f, err := Ensure(project, 3, nil, testDay)
	if err != nil || f.Warning != IgnoreWarning {
		t.Errorf("a .gitignore that does not ignore everything is warned about: %q %v", f.Warning, err)
	}
	if got := readFile(t, filepath.Join(Root(project), IgnoreName)); got != "*.png\n" {
		t.Errorf("and left as it is: %q", got)
	}
	clean := t.TempDir()
	if f, err := Ensure(clean, 3, nil, testDay); err != nil || f.Warning != "" {
		t.Errorf("a .gitignore of our own has nothing to warn about: %q %v", f.Warning, err)
	}
}
