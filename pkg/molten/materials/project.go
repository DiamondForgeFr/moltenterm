// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
)

// A drawer's key (DS-MAT-001) is a fingerprint of the main repository's root folder: a worktree and its main checkout
// share one drawer, and a renamed workspace keeps its materials. The git files are read, no git process runs.

var projectKeyRegex = regexp.MustCompile(`^(?:[0-9a-f]{16}|` + molten.MaterialsNoProject + `)$`)

func validProjectKey(key string) bool {
	return projectKeyRegex.MatchString(key)
}

// MainRoot is the folder a project folder's materials belong to: the main checkout of its repository (a linked
// worktree is mapped back through the git common folder), its git root, or the folder itself. The work folder of the
// project (.molten/work, #2969) lives in the same folder: `molten work path` reads it through the same function.
func MainRoot(folder string) string {
	return workfolder.MainRoot(folder)
}

// ProjectKey is the drawer of a project folder ("" gives No project) and the folder it names.
func ProjectKey(folder string) (string, string) {
	root := MainRoot(folder)
	if root == "" {
		return molten.MaterialsNoProject, ""
	}
	sum := sha256.Sum256([]byte(realOrClean(root)))
	return hex.EncodeToString(sum[:])[:16], root
}
