// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package spawns

import (
	"slices"
	"testing"
)

func TestGitEnvDropsEveryVariableThatNamesAnotherRepository(t *testing.T) {
	t.Parallel()
	env := []string{
		"PATH=/usr/bin",
		"GIT_DIR=/elsewhere/.git",
		"GIT_WORK_TREE=/elsewhere",
		"GIT_COMMON_DIR=/elsewhere/.git",
		"GIT_INDEX_FILE=/elsewhere/.git/index",
		"GIT_OBJECT_DIRECTORY=/elsewhere/.git/objects",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES=/more/objects",
		"GIT_NAMESPACE=other",
		"GIT_CONFIG_GLOBAL=/config",
		"GIT_AUTHOR_NAME=Ada",
		"HOME=/home/ada",
		"GIT_DIRECTORY_OF_NOTHING=kept",
	}
	got := gitEnvOf(env, "GIT_OPTIONAL_LOCKS=0")
	want := []string{
		"PATH=/usr/bin",
		"GIT_CONFIG_GLOBAL=/config",
		"GIT_AUTHOR_NAME=Ada",
		"HOME=/home/ada",
		"GIT_DIRECTORY_OF_NOTHING=kept",
		"GIT_OPTIONAL_LOCKS=0",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}

func TestGitEnvKeepsAnEmptyEnvironmentEmpty(t *testing.T) {
	t.Parallel()
	if got := gitEnvOf(nil); len(got) != 0 {
		t.Errorf("got %v", got)
	}
	if got := gitEnvOf([]string{"GIT_DIR="}, "A=1"); !slices.Equal(got, []string{"A=1"}) {
		t.Errorf("an empty value still names a repository: %v", got)
	}
}

func TestGitEnvOfTheProcessHasNoneOfThem(t *testing.T) {
	t.Setenv("GIT_DIR", "/elsewhere/.git")
	t.Setenv("GIT_WORK_TREE", "/elsewhere")
	for _, entry := range GitEnv("GIT_TERMINAL_PROMPT=0") {
		if namesRepository(entry) {
			t.Errorf("%s was handed down", entry)
		}
	}
	if !slices.Contains(GitEnv("GIT_TERMINAL_PROMPT=0"), "GIT_TERMINAL_PROMPT=0") {
		t.Errorf("the extra variables are kept")
	}
}
