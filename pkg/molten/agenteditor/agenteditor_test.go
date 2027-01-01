// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agenteditor

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestIsHelper(t *testing.T) {
	for arg0, want := range map[string]bool{
		"molten-editor": true, "/a b/bin/molten-editor": true, `C:\x\molten-editor.exe`: true,
		"molten": false, "molten-editor-x": false, "/molten-editor/molten": false, "": false,
	} {
		if got := IsHelper(arg0); got != want {
			t.Errorf("IsHelper(%q) = %v", arg0, got)
		}
	}
}

// The agent alone gets the helper: what the developer had is kept beside it and comes back whole.
func TestLaunchEnvAndBack(t *testing.T) {
	const helper = "/data/bin/molten-editor"
	for _, tc := range []struct {
		name   string
		env    []string
		launch []string
		back   []string
	}{
		{"both set", []string{"A=1", "VISUAL=code --wait", "EDITOR=vim"},
			[]string{"A=1", "EDITOR=vim", "MOLTENTERM_EDITOR_VISUAL=code --wait", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=42"},
			[]string{"A=1", "EDITOR=vim", "VISUAL=code --wait"}},
		{"EDITOR alone", []string{"EDITOR=vim"},
			[]string{"EDITOR=vim", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=42"}, []string{"EDITOR=vim"}},
		{"an empty VISUAL", []string{"VISUAL="},
			[]string{"MOLTENTERM_EDITOR_VISUAL=", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=42"}, []string{"VISUAL="}},
		{"from inside another agent", []string{"MOLTENTERM_EDITOR_VISUAL=emacs -nw", "VISUAL=/old/bin/molten-editor", "MOLTENTERM_EDITOR_AGENTPID=7", "MOLTENTERM_EDITOR_RUNNING=1"},
			[]string{"MOLTENTERM_EDITOR_VISUAL=emacs -nw", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=42"}, []string{"VISUAL=emacs -nw"}},
		{"the developer's VISUAL set since", []string{"MOLTENTERM_EDITOR_VISUAL=old", "VISUAL=new", "MOLTENTERM_EDITOR_AGENTPID=7"},
			[]string{"MOLTENTERM_EDITOR_VISUAL=new", "VISUAL=" + helper, "MOLTENTERM_EDITOR_AGENTPID=42"}, []string{"VISUAL=new"}},
	} {
		launch := LaunchEnv(tc.env, helper, 42)
		if !slices.Equal(launch, tc.launch) {
			t.Errorf("%s: launched with %q, want %q", tc.name, launch, tc.launch)
		}
		if back := DeveloperEnv(launch); !slices.Equal(back, tc.back) {
			t.Errorf("%s: back to %q, want %q", tc.name, back, tc.back)
		}
	}
	if got := DeveloperEnv([]string{"VISUAL=vim", "B=2"}); !slices.Equal(got, []string{"B=2", "VISUAL=vim"}) {
		t.Errorf("without the helper: %q", got)
	}
}

// AC-8: the path an agent was given leads to the helper after every later install, and holds no blank.
func TestHelperPath(t *testing.T) {
	install := func(t *testing.T, binDir string, content string) {
		t.Helper()
		if err := os.MkdirAll(binDir, 0755); err != nil {
			t.Fatal(err)
		}
		program := filepath.Join(binDir, "molten")
		if err := os.WriteFile(program+".new", []byte(content), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(program+".new", program); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("molten", filepath.Join(binDir, ProgramName)); err != nil && !os.IsExist(err) {
			t.Fatal(err)
		}
	}
	t.Run("a plain folder", func(t *testing.T) {
		binDir := filepath.Join(t.TempDir(), "bin")
		if got := HelperPath(binDir); got != "" {
			t.Fatalf("not installed: %q", got)
		}
		install(t, binDir, "v1")
		if err := InstallLink(binDir, filepath.Join(t.TempDir(), "links")); err != nil {
			t.Fatal(err)
		}
		if got := HelperPath(binDir); got != filepath.Join(binDir, ProgramName) {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("a folder with a blank", func(t *testing.T) {
		binDir, linkDir := filepath.Join(t.TempDir(), "Application Support", "bin"), filepath.Join(t.TempDir(), "links")
		install(t, binDir, "v1")
		if got := HelperPath(binDir); got != "" {
			t.Fatalf("no link yet: %q", got)
		}
		for _, version := range []string{"v1", "v2"} {
			install(t, binDir, version)
			if err := InstallLink(binDir, linkDir); err != nil {
				t.Fatal(err)
			}
			path := HelperPath(binDir)
			if path != filepath.Join(linkDir, ProgramName) {
				t.Fatalf("%s: got %q", version, path)
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != version {
				t.Fatalf("%s: the path leads to %q (%v)", version, data, err)
			}
		}
		// A link that leads elsewhere is another program's.
		link := filepath.Join(linkDir, ProgramName)
		if err := os.Remove(link); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(link, nil, 0755); err != nil {
			t.Fatal(err)
		}
		if got := HelperPath(binDir); got != "" {
			t.Fatalf("a link to another file: %q", got)
		}
	})
	t.Run("no plain folder at all", func(t *testing.T) {
		base := filepath.Join(t.TempDir(), "a b")
		binDir := filepath.Join(base, "bin")
		install(t, binDir, "v1")
		if err := InstallLink(binDir, filepath.Join(base, "links")); err != nil {
			t.Fatal(err)
		}
		if got := HelperPath(binDir); got != "" {
			t.Fatalf("got %q, want none", got)
		}
	})
}
