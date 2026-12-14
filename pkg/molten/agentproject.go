// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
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
// it belongs to that folder while a page it serves belongs to its repository. A folder that is the file system's root
// contains nothing here, and an empty one matches nothing.
func SameProjectFolders(a string, b string) bool {
	if a == "" || b == "" {
		return false
	}
	formsA, formsB := projectFolderForms(a), projectFolderForms(b)
	for _, x := range formsA {
		for _, y := range formsB {
			if projectWithin(x, y) || projectWithin(y, x) {
				return true
			}
		}
	}
	return false
}

func projectFolderForms(folder string) []string {
	folder = filepath.Clean(folder)
	forms := []string{folder}
	if root := FindGitRoot(folder); root != "" {
		forms = append(forms, root)
		if main := MainCheckoutOfTree(root); main != "" {
			forms = append(forms, filepath.Clean(main))
		}
	}
	var rtn []string
	for _, f := range forms {
		if !filepath.IsAbs(f) || filepath.Dir(f) == f {
			continue
		}
		rtn = append(rtn, f)
		if real, err := filepath.EvalSymlinks(f); err == nil && real != f {
			rtn = append(rtn, real)
		}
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
