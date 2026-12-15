// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
)

// #2969: `molten work path [<ticket>]` makes the project's work folder and prints its path.

var moltenWorkDay = time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

func moltenWorkGit(t *testing.T, dir string, args ...string) string {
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

func moltenWorkRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	moltenWorkGit(t, dir, "init", "-q")
	return dir
}

// gh answers with a title for the one test that stubs it, and is never run for real.
func moltenWorkStubGh(t *testing.T, answer func(args []string) ([]byte, error)) {
	t.Helper()
	was := workfolder.Gh
	workfolder.Gh = func(ctx context.Context, dir string, args ...string) ([]byte, error) { return answer(args) }
	t.Cleanup(func() { workfolder.Gh = was })
}

func TestMoltenWorkTicketReadsANumberOnly(t *testing.T) {
	t.Parallel()
	for arg, want := range map[string]int{"2969": 2969, "#2969": 2969, " 12 ": 12} {
		if got, err := moltenWorkTicket([]string{arg}); err != nil || got != want {
			t.Errorf("%q: %d %v", arg, got, err)
		}
	}
	if got, err := moltenWorkTicket(nil); err != nil || got != 0 {
		t.Errorf("no ticket is the misc folder: %d %v", got, err)
	}
	for _, arg := range []string{"0", "-3", "abc", "29 69", "2969x", "02969", "../2969", "1234567890", ""} {
		if got, err := moltenWorkTicket([]string{arg}); err == nil {
			t.Errorf("%q was read as ticket %d", arg, got)
		}
	}
}

func TestMoltenWorkPathMakesTheTicketsFolderAndItsGitignore(t *testing.T) {
	repo := moltenWorkRepo(t)
	moltenWorkStubGh(t, func(args []string) ([]byte, error) {
		if strings.Join(args, " ") != "issue view 2969 --json title --jq .title" {
			t.Errorf("gh was asked %v", args)
		}
		return []byte("Agents' work folder in the project\n"), nil
	})
	folder, err := moltenWorkFolder(repo, 2969, moltenWorkDay)
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(repo, ".molten", "work", "2969-agents-work-folder-in-the-project")
	if folder.Path != want || !folder.Created || folder.Ticket != 2969 {
		t.Fatalf("folder %+v, want %s", folder, want)
	}
	if info, err := os.Stat(folder.Path); err != nil || !info.IsDir() {
		t.Fatalf("the folder was not made: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(repo, ".molten", "work", ".gitignore"))
	if err != nil || string(data) != "*\n" {
		t.Fatalf("the work folder's .gitignore: %q %v", data, err)
	}
	again, err := moltenWorkFolder(repo, 2969, moltenWorkDay)
	if err != nil || again.Path != folder.Path || again.Created {
		t.Errorf("asked again it is the same folder, made once: %+v %v", again, err)
	}
	if err := os.WriteFile(filepath.Join(folder.Path, "mockup.png"), []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	moltenWorkGit(t, repo, "add", "-A")
	if status := strings.TrimSpace(moltenWorkGit(t, repo, "status", "--porcelain")); status != "" {
		t.Errorf("git sees the work folder:\n%s", status)
	}
}

func TestMoltenWorkPathAnswersWithTheTicketAloneWhenGhDoesNot(t *testing.T) {
	repo := moltenWorkRepo(t)
	moltenWorkStubGh(t, func([]string) ([]byte, error) { return nil, errors.New("gh: not signed in") })
	folder, err := moltenWorkFolder(repo, 2969, moltenWorkDay)
	if err != nil || folder.Name != "2969" || filepath.Base(folder.Path) != "2969" {
		t.Fatalf("no title, the folder is the ticket's number: %+v %v", folder, err)
	}
	moltenWorkStubGh(t, func([]string) ([]byte, error) { return []byte("A title that comes later\n"), nil })
	if later, err := moltenWorkFolder(repo, 2969, moltenWorkDay); err != nil || later.Path != folder.Path {
		t.Errorf("a ticket that has a folder keeps it whatever its title is now: %+v %v", later, err)
	}
}

func TestMoltenWorkPathWithoutATicketIsTheMiscFolderOfTheDay(t *testing.T) {
	repo := moltenWorkRepo(t)
	moltenWorkStubGh(t, func([]string) ([]byte, error) {
		t.Errorf("gh has nothing to say about no ticket")
		return nil, errors.New("no")
	})
	folder, err := moltenWorkFolder(repo, 0, moltenWorkDay)
	if err != nil || folder.Path != filepath.Join(repo, ".molten", "work", "misc", "2026-12-15") || folder.Ticket != 0 {
		t.Fatalf("misc folder: %+v %v", folder, err)
	}
}

// An agent in a worktree writes into the main checkout's folder, where Materials reads it.
func TestMoltenWorkPathFromAWorktreeIsTheMainCheckoutsFolder(t *testing.T) {
	main := moltenWorkRepo(t)
	moltenWorkStubGh(t, func([]string) ([]byte, error) { return nil, errors.New("offline") })
	if err := os.WriteFile(filepath.Join(main, "README.md"), []byte("# Readme"), 0o644); err != nil {
		t.Fatal(err)
	}
	moltenWorkGit(t, main, "add", "README.md")
	moltenWorkGit(t, main, "commit", "-q", "-m", "init")
	tree := filepath.Join(t.TempDir(), "tree")
	moltenWorkGit(t, main, "worktree", "add", "-q", "-b", "feature/1-x", tree)
	if err := os.MkdirAll(filepath.Join(tree, "pkg", "deep"), 0o755); err != nil {
		t.Fatal(err)
	}
	folder, err := moltenWorkFolder(filepath.Join(tree, "pkg", "deep"), 7, moltenWorkDay)
	if err != nil {
		t.Fatal(err)
	}
	realMain, _ := filepath.EvalSymlinks(main)
	realFolder, _ := filepath.EvalSymlinks(folder.Path)
	if realFolder != filepath.Join(realMain, ".molten", "work", "7") {
		t.Errorf("the folder is in %s, want the main checkout's %s", realFolder, realMain)
	}
	if _, err := os.Stat(filepath.Join(tree, ".molten")); err == nil {
		t.Errorf("the worktree got a work folder of its own")
	}
}

func TestMoltenWorkPathRefusesAFolderThatIsNoProject(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	scratch := t.TempDir()
	if _, err := moltenWorkFolder(scratch, 2969, moltenWorkDay); err == nil {
		t.Errorf("a folder in no repository got a work folder")
	}
	if _, err := os.Stat(filepath.Join(scratch, ".molten")); err == nil {
		t.Errorf(".molten was made in a folder that is no project")
	}
	if _, err := moltenWorkFolder("relative/folder", 1, moltenWorkDay); err == nil {
		t.Errorf("a relative folder was accepted")
	}
}

// A work folder that leaves the project through a link is refused before anything is written.
func TestMoltenWorkPathRefusesALinkOutOfTheProject(t *testing.T) {
	repo := moltenWorkRepo(t)
	moltenWorkStubGh(t, func([]string) ([]byte, error) { return nil, errors.New("offline") })
	elsewhere := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repo, ".molten"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(repo, ".molten", "work")); err != nil {
		t.Skip("no symbolic links")
	}
	if _, err := moltenWorkFolder(repo, 2969, moltenWorkDay); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf("a work folder that leads out of the project: %v", err)
	}
	if entries, _ := os.ReadDir(elsewhere); len(entries) != 0 {
		t.Errorf("something was written outside the project: %d entries", len(entries))
	}
}

func TestMoltenWorkPathWarnsWhenTheGitignoreDoesNotIgnoreEverything(t *testing.T) {
	repo := moltenWorkRepo(t)
	moltenWorkStubGh(t, func([]string) ([]byte, error) { return nil, errors.New("offline") })
	ignore := filepath.Join(repo, ".molten", "work", ".gitignore")
	if err := os.MkdirAll(filepath.Dir(ignore), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ignore, []byte("*.png\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	folder, err := moltenWorkFolder(repo, 2969, moltenWorkDay)
	if err != nil || folder.Warning == "" || !strings.Contains(folder.Warning, "does not ignore everything") {
		t.Fatalf("the developer's .gitignore is kept, and said not to ignore everything: %q %v", folder.Warning, err)
	}
	if data, _ := os.ReadFile(ignore); string(data) != "*.png\n" {
		t.Errorf("the .gitignore was edited: %q", data)
	}
	exclude, err := os.ReadFile(filepath.Join(repo, ".git", "info", "exclude"))
	if err != nil || !strings.Contains(string(exclude), "/.molten/work/") {
		t.Errorf("the repository's own exclude keeps the folder out of git: %q %v", exclude, err)
	}
}

func TestMoltenWorkIsAMoltenCommandAndInItsHelp(t *testing.T) {
	var work, path bool
	for _, c := range moltenCmd.Commands() {
		if c.Name() == "work" {
			work = true
			for _, sub := range c.Commands() {
				path = path || sub.Name() == "path"
			}
		}
	}
	if !work || !path {
		t.Errorf("molten work path is not registered: work %v path %v", work, path)
	}
	var listed bool
	for _, entry := range moltenBuiltinHelp {
		listed = listed || strings.HasPrefix(entry[0], "work path")
	}
	if !listed {
		t.Errorf("molten help does not list work path")
	}
}

func TestMoltenWorkResultIsJsonForAgents(t *testing.T) {
	t.Parallel()
	out, err := json.Marshal(moltenWorkResult{Path: "/p/.molten/work/2969", Project: "/p", Name: "2969", Ticket: 2969, Created: true})
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"path", "project", "name", "ticket", "created"} {
		if _, ok := got[key]; !ok {
			t.Errorf("the JSON lacks %q: %s", key, out)
		}
	}
}

// Keeping a page that was opened never fails the open: an address that is no file, a terminal outside MoltenTerm and an
// older MoltenTerm change nothing.
func TestMoltenKeepShownPageIsSilentOutsideMoltenTerm(t *testing.T) {
	t.Setenv("WAVETERM_BLOCKID", "")
	moltenKeepShownPage("https://example.com/")
	moltenKeepShownPage("")
	moltenKeepShownPage("file:///some/page.html")
}

func TestMoltenMaterialListSaysTheTicketAndTheTypeOfWhatIsNotCopied(t *testing.T) {
	t.Parallel()
	if got := moltenMaterialTicket(molten.Material{Ticket: 2969}); got != "#2969" {
		t.Errorf("ticket: %q", got)
	}
	if got := moltenMaterialTicket(molten.Material{}); got != "-" {
		t.Errorf("no ticket: %q", got)
	}
	data := molten.Material{Kind: molten.MaterialKindOther, Copy: molten.MaterialCopyType}
	if got := molten.MaterialForm(data); got != "Not copied: type" {
		t.Errorf("form: %q", got)
	}
	if got := moltenMaterialFormText(data); got != "Not copied: type" {
		t.Errorf("form text: %q", got)
	}
}
