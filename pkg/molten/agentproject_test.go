// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"testing"
)

// The project of an agent's terminal (#2324): the workspace's project when the terminal's folder is in it, else the
// folder's git root, else the folder. The linked worktrees are tested through the hand-offs (agenthandoff).
func TestProjectDirOf(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "alpha")
	other := filepath.Join(base, "beta")
	plain := filepath.Join(base, "plain")
	for _, dir := range []string{filepath.Join(project, "pkg", "deep"), filepath.Join(other, ".git"), filepath.Join(other, "src"), plain} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		name    string
		folder  string
		project string
		want    string
	}{
		{"the project's own folder", project, project, project},
		{"a folder inside the project", filepath.Join(project, "pkg", "deep"), project, project},
		{"no folder known", "", project, project},
		{"a repository outside the workspace's project", filepath.Join(other, "src"), project, other},
		{"a sibling folder with the project's name as a prefix", project + "-site", project, project + "-site"},
		{"no workspace project, in a repository", filepath.Join(other, "src"), "", other},
		{"no workspace project, in no repository", plain, "", plain},
		{"nothing known", "", "", ""},
	}
	for _, c := range cases {
		if got := ProjectDirOf(c.folder, c.project); got != c.want {
			t.Errorf("%s: ProjectDirOf(%q, %q) = %q, want %q", c.name, c.folder, c.project, got, c.want)
		}
	}
}

// Two project folders name one project when one lies in the other, in either direction, through a symbolic link too
// (#2960); a sibling, a sibling whose name starts with the other's, the file system's root and an empty folder do not.
// The linked worktrees are tested through the drawings sent to an agent (mission).
func TestSameProjectFolders(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	company := filepath.Join(base, "company")
	site := filepath.Join(company, "site")
	other := filepath.Join(base, "other")
	link := filepath.Join(base, "company-link")
	for _, dir := range []string{filepath.Join(site, ".git"), other} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(company, link); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		a, b string
		want bool
	}{
		{"the same folder", company, company, true},
		{"a repository inside the project folder", site, company, true},
		{"the project folder holding the repository", company, site, true},
		{"a subfolder of the repository", filepath.Join(site, "src"), company, true},
		{"through a symbolic link", filepath.Join(link, "site"), company, true},
		{"a sibling project", other, company, false},
		{"a sibling whose name starts with the project's", company + "-site", company, false},
		{"the file system's root", string(filepath.Separator), company, false},
		{"an empty folder", "", company, false},
	}
	for _, c := range cases {
		if got := SameProjectFolders(c.a, c.b); got != c.want {
			t.Errorf("%s: SameProjectFolders(%q, %q) = %v, want %v", c.name, c.a, c.b, got, c.want)
		}
		if got := SameProjectFolders(c.b, c.a); got != c.want {
			t.Errorf("%s, the other way: SameProjectFolders(%q, %q) = %v, want %v", c.name, c.b, c.a, got, c.want)
		}
	}
}
