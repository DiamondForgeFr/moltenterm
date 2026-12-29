// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"os"
	"path/filepath"
	"strings"
)

// ProjectDirOf is the project folder an agent in a terminal belongs to: the workspace's project when the terminal's
// folder is in it (or unknown), else the folder's git root, else the folder. A linked worktree belongs to its main
// checkout (#1123): the merge queue's agent works in a tree under MoltenTerm's data folder, and its worktree's name is
// never its project. The hand-offs name an agent's project with it (FR-CONT-015), and a first name locked for a project
// (FR-CONT-014, #2324) is keyed by it.
func ProjectDirOf(folder string, project string) string {
	if project != "" && (folder == "" || projectWithin(folder, project)) {
		return project
	}
	if folder == "" {
		return ""
	}
	root := FindGitRoot(folder)
	if root == "" {
		return folder
	}
	main := MainCheckoutOfTree(root)
	if main == "" {
		return root
	}
	if project != "" && sameProjectPath(main, project) {
		return project
	}
	return main
}

// SameProjectFolders says whether two project folders name one project (#2960): one lies in the other, or is the other,
// once each is taken as written, as its main checkout (a linked worktree's repository) and with its symbolic links
// resolved. A workspace's project may be a folder that holds several repositories and their worktrees, and an agent in
// it belongs to that folder while a page it serves belongs to its repository. An empty folder matches nothing, and the
// file system's root, reached through a symbolic link too (a volume's mount point links to it), is no form at all. A wide
// folder holds too much to count as one project: the user's home folder, a folder one level below the root (/Users,
// /tmp), a system folder of macOS (/private/tmp, /private/var) and a mounted volume or the folder holding a user's
// (/Volumes/X, /mnt/X, /media/U, /media/U/X, /run/media/U, /run/media/U/X) only match themselves, never a folder inside them. Wideness belongs to the folder, not to one of its
// forms: when any form is wide or the root (/tmp is /private/tmp, a link may name the home folder), no form holds another.
func SameProjectFolders(a string, b string) bool {
	var homes []string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		homes = []string{home}
	}
	return sameProjectFolders(a, b, homes)
}

func sameProjectFolders(a string, b string, homes []string) bool {
	if a == "" || b == "" {
		return false
	}
	wide := map[string]bool{}
	for _, h := range homes {
		for _, form := range resolvedForms(h) {
			wide[form] = true
		}
	}
	formsA, wideA := projectFolderForms(a, wide)
	formsB, wideB := projectFolderForms(b, wide)
	for _, x := range formsA {
		for _, y := range formsB {
			if x == y {
				return true
			}
			if (!wideB && projectWithin(x, y)) || (!wideA && projectWithin(y, x)) {
				return true
			}
		}
	}
	return false
}

// tooWideToHold: a folder whose subfolders are not its project: the root, a home folder, a folder one level below the
// root, a system folder of macOS, a mounted volume.
func tooWideToHold(dir string, wide map[string]bool) bool {
	if wide[dir] {
		return true
	}
	parent := filepath.Dir(dir)
	if parent == dir || filepath.Dir(parent) == parent {
		return true
	}
	grand := filepath.Dir(parent)
	if filepath.Dir(grand) == grand {
		switch filepath.Base(parent) {
		case "Volumes", "mnt", "private", "media":
			return true
		}
		return false
	}
	great := filepath.Dir(grand)
	if filepath.Dir(great) == great {
		return filepath.Base(grand) == "media" || (filepath.Base(grand) == "run" && filepath.Base(parent) == "media")
	}
	top := filepath.Dir(great)
	return filepath.Dir(top) == top && filepath.Base(grand) == "media" && filepath.Base(great) == "run"
}

// projectFolderForms: a folder's forms (as written, its git root and main checkout, each with its symbolic links
// resolved), and whether the folder is too wide to hold another: one of its forms, the root ones included, is.
func projectFolderForms(folder string, wide map[string]bool) ([]string, bool) {
	folder = filepath.Clean(folder)
	forms := []string{folder}
	if root := FindGitRoot(folder); root != "" {
		forms = append(forms, root)
		if main := MainCheckoutOfTree(root); main != "" {
			forms = append(forms, filepath.Clean(main))
		}
	}
	var rtn []string
	isWide := false
	for _, f := range forms {
		for _, c := range formCandidates(f) {
			if filepath.IsAbs(c) && tooWideToHold(c, wide) {
				isWide = true
			}
		}
		rtn = append(rtn, resolvedForms(f)...)
	}
	return rtn, isWide
}

func formCandidates(folder string) []string {
	candidates := []string{filepath.Clean(folder)}
	if real, err := filepath.EvalSymlinks(folder); err == nil {
		candidates = append(candidates, filepath.Clean(real))
	}
	return candidates
}

// resolvedForms: a folder as written and with its symbolic links resolved, each kept only when it is absolute and not
// the file system's root.
func resolvedForms(folder string) []string {
	var rtn []string
	for _, f := range formCandidates(folder) {
		if !filepath.IsAbs(f) || filepath.Dir(f) == f {
			continue
		}
		rtn = append(rtn, f)
	}
	return rtn
}

func projectWithin(path string, dir string) bool {
	if dir == "" {
		return false
	}
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func sameProjectPath(a string, b string) bool {
	if filepath.Clean(a) == filepath.Clean(b) {
		return true
	}
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}
