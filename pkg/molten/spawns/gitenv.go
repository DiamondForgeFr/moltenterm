// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package spawns

import (
	"os"
	"runtime"
	"strings"
)

// repositoryVariables are what tells git which repository to work on, instead of finding it from the folder it runs in.
// A hook of another repository, or a shell that exports one of them, hands them down to everything it starts.
var repositoryVariables = []string{
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
}

func namesRepository(entry string) bool {
	name, _, _ := strings.Cut(entry, "=")
	for _, variable := range repositoryVariables {
		if name == variable || (runtime.GOOS == "windows" && strings.EqualFold(name, variable)) {
			return true
		}
	}
	return false
}

// GitEnv is the environment of a git that answers for the folder it runs in: this process's own, without the variables
// that name another repository (they would make it read, and write, that repository's ignore rules), then extra.
func GitEnv(extra ...string) []string {
	return gitEnvOf(os.Environ(), extra...)
}

func gitEnvOf(env []string, extra ...string) []string {
	rtn := make([]string, 0, len(env)+len(extra))
	for _, entry := range env {
		if !namesRepository(entry) {
			rtn = append(rtn, entry)
		}
	}
	return append(rtn, extra...)
}
