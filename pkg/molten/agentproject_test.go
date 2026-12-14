// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"runtime"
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
	checkSameProjectFolders(t, cases, filepath.Join(base, "home"))
}

func checkSameProjectFolders(t *testing.T, cases []struct {
	name string
	a, b string
	want bool
}, home string) {
	t.Helper()
	for _, c := range cases {
		if got := sameProjectFolders(c.a, c.b, []string{home}); got != c.want {
			t.Errorf("%s: sameProjectFolders(%q, %q) = %v, want %v", c.name, c.a, c.b, got, c.want)
		}
		if got := sameProjectFolders(c.b, c.a, []string{home}); got != c.want {
			t.Errorf("%s, the other way: sameProjectFolders(%q, %q) = %v, want %v", c.name, c.b, c.a, got, c.want)
		}
	}
}

// A symbolic link to the file system's root (a volume's mount point is one) is no project folder: it holds nothing,
// and a window naming it reaches no agent (#2960).
func TestSameProjectFoldersRefusesALinkToTheRoot(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "company", "site")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	disk := filepath.Join(base, "Macintosh HD")
	if err := os.Symlink(string(filepath.Separator), disk); err != nil {
		t.Fatal(err)
	}
	checkSameProjectFolders(t, []struct {
		name string
		a, b string
		want bool
	}{
		{"a link to the root", disk, project, false},
		{"a link to the root, against its own target's child", disk, filepath.Dir(project), false},
	}, filepath.Join(base, "home"))
	if SameProjectFolders(disk, project) {
		t.Errorf("SameProjectFolders(%q, %q) = true through the real home's rules too", disk, project)
	}
	// The wide-folder rule would also stop the root from holding the project: the form itself must be dropped, so that
	// the root is never compared at all.
	for _, form := range projectFolderForms(disk) {
		if filepath.Dir(form) == form {
			t.Errorf("projectFolderForms(%q) keeps the root %q", disk, form)
		}
	}
}

// A wide folder holds too much to count as one project (#2960): the home folder, a folder one level below the root and a
// mounted volume match themselves only, never a folder inside them. The home folder is a fake one, never the real.
func TestSameProjectFoldersWideFoldersMatchOnlyThemselves(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(base, "home", "dev")
	repo := filepath.Join(home, "work", "site")
	if err := os.MkdirAll(filepath.Join(repo, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "home-link")
	if err := os.Symlink(home, link); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		a, b string
		want bool
	}{
		{"a repository in the home folder", repo, home, false},
		{"a repository in the home folder, named through a link", repo, link, false},
		{"the home folder itself", home, home, true},
		{"a folder of the home folder that holds the repository", repo, filepath.Join(home, "work"), true},
	}
	if runtime.GOOS != "windows" {
		cases = append(cases, []struct {
			name string
			a, b string
			want bool
		}{
			{"a folder one level below the root", repo, "/Users", false},
			{"a folder one level below the root, holding a folder", "/Users/dev/site", "/Users", false},
			{"a mounted volume", "/Volumes/Disk/site", "/Volumes/Disk", false},
			{"a mounted volume itself", "/Volumes/Disk", "/Volumes/Disk", true},
		}...)
	}
	checkSameProjectFolders(t, cases, home)
}
