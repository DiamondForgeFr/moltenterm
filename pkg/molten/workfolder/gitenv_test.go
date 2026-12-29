// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package workfolder

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #2969, security review round 2: `molten work path` runs from a git hook, or from a shell that exports GIT_DIR or
// GIT_WORK_TREE. The git it starts must still answer for the project's folder, never for the repository the variable
// names. These tests set the environment, as that hook does, so they are not parallel: Go runs the parallel tests once
// every serial one is over. Each builds its folders first, since the helpers' own git would inherit what is set.

func excludeOf(t *testing.T, repo string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(repo, ".git", "info", "exclude"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(data)
}

func TestAnInheritedGitDirNeverSendsTheExcludeToAnotherRepository(t *testing.T) {
	project := gitRepo(t)
	other := gitRepo(t)
	t.Setenv("GIT_DIR", filepath.Join(other, ".git"))
	t.Setenv("GIT_INDEX_FILE", filepath.Join(other, ".git", "index"))
	if _, err := Ensure(project, 42, nil, testDay); err != nil {
		t.Fatal(err)
	}
	if got := excludeOf(t, other); strings.Contains(got, ExcludeLine) {
		t.Errorf("the other repository's info/exclude was written: %q", got)
	}
	if got := excludeOf(t, project); !strings.Contains(got, ExcludeLine) {
		t.Errorf("the project's own info/exclude names the work folder: %q", got)
	}
}

func TestAnInheritedGitDirNeverMakesGitSayIgnoredForAnotherRepository(t *testing.T) {
	project := gitRepo(t)
	trackedWork(t, project, ".molten/work/.gitignore", "!*\n")
	other := gitRepo(t)
	if err := EnsureExclude(other); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(excludeOf(t, other), ExcludeLine) {
		t.Fatal("the other repository ignores the work folder")
	}
	t.Setenv("GIT_DIR", filepath.Join(other, ".git"))
	rel := ".molten/work/7/new.md"
	if err := IgnoredByGit(project, []string{rel}); err == nil || !strings.Contains(err.Error(), "git would track") {
		t.Fatalf("the project's own rules say git would track it, whatever another repository ignores: %v", err)
	}
}

func TestAnInheritedGitDirNeverLetsACopyBeWrittenWhereTheProjectTracksIt(t *testing.T) {
	project := gitRepo(t)
	trackedWork(t, project, ".molten/work/.gitignore", "!*\n")
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(project, ".git", "info", "exclude")); err != nil {
		t.Fatal(err)
	}
	other := gitRepo(t)
	if err := EnsureExclude(other); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_DIR", filepath.Join(other, ".git"))
	src := write(t, filepath.Join(t.TempDir(), "note.md"), "# Note")
	if _, wrote, err := Place(f, []Piece{{Src: src}}); err == nil || wrote {
		t.Errorf("git would track the copy of the project: %v %v", wrote, err)
	}
	if _, err := os.Stat(filepath.Join(f.Path, "note.md")); err == nil {
		t.Errorf("the copy was written")
	}
}

func TestTheGitEnvironmentOfAnotherRepositorysHookNeverMakesGitRefuseAProjectsCopy(t *testing.T) {
	project := gitRepo(t)
	other := gitRepo(t)
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_DIR", filepath.Join(other, ".git"))
	t.Setenv("GIT_WORK_TREE", other)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(other, ".git", "index"))
	rel := ".molten/work/42/new.md"
	if err := IgnoredByGit(project, []string{rel}); err != nil {
		t.Errorf("git answers for the project's folder: %v", err)
	}
	src := write(t, filepath.Join(t.TempDir(), "note.md"), "# Note")
	if _, wrote, err := Place(f, []Piece{{Src: src}}); err != nil || !wrote {
		t.Errorf("the copy is made: %v %v", wrote, err)
	}
}
