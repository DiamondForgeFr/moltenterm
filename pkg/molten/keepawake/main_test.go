// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/ghguard"
)

// The rules look at the agents' folders of the home folder (protection.go): the tests have an empty one of their own, and
// none of the developer's agent variables.
func TestMain(m *testing.M) {
	home, err := os.MkdirTemp("", "keepawakehome")
	if err != nil {
		fmt.Println(err)
		os.Exit(1)
	}
	home, _ = filepath.EvalSymlinks(home)
	os.Setenv("HOME", home)
	os.Setenv("USERPROFILE", home)
	for _, name := range append([]string{"XDG_CONFIG_HOME"}, configDirVars...) {
		os.Unsetenv(name)
	}
	code := ghguard.Main(m)
	os.RemoveAll(home)
	os.Exit(code)
}
