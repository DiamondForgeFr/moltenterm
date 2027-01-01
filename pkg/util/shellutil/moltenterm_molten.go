// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package shellutil

import (
	"bytes"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"text/template"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

// MoltenCommandName is the name `molten` is installed under next to wsh (DS-MORPH-004). wsh recognises it and runs its
// molten command group (cmd/wsh/cmd/wshcmd-molten.go).
const MoltenCommandName = "molten"

// MoltenOpenCommandName is the BROWSER handler of local terminals (FR-BRW-007, DS-BRW-008), installed next to molten.
// wsh recognises it and runs `molten open --from-browser-env` (cmd/wsh/cmd/wshcmd-molten-browserenv.go).
const MoltenOpenCommandName = "molten-open"

// BrowserVarName is the variable programs read to open a web page (gh, npm, Python's webbrowser, xdg-open...).
const BrowserVarName = "BROWSER"

// AgentBinDirName is the folder of the agent launchers (FR-SHELL-036, DS-SHELL-044), under the wsh bin folder: the
// shell integration scripts put it first on PATH after the user's startup files, so `claude` runs the launcher.
const AgentBinDirName = "agents"

// MoltenShellGeneration is the generation of MoltenTerm's managed shell environment (FR-SHELL-041, DS-SHELL-073): bump
// it whenever what the shell integration sets up for MoltenTerm changes (PATH, variables), never just for a new
// version. 1: the agent launchers' folder first on PATH and the refresh hook. A local shell records the generation it
// got in its job's environment; a shell with an older one is outdated.
const MoltenShellGeneration = 1

// MoltenShellGenVarName records the generation in a local shell job's environment (next to MOLTEN_JOB_PROTOCOL).
const MoltenShellGenVarName = "MOLTEN_SHELL_GEN"

// MoltenRefreshDir holds the refresh files the shell integration sources before each prompt and command
// (DS-SHELL-074), under the data folder.
const MoltenRefreshDir = "shell/molten"

const (
	moltenRefreshShName   = "refresh.sh"
	moltenRefreshFishName = "refresh.fish"
)

var (
	//go:embed shellintegration/molten_refresh.sh
	moltenRefreshShTemplate string

	//go:embed shellintegration/molten_refresh.fish
	moltenRefreshFishTemplate string
)

// AgentLauncherNames are the agents started through a launcher; must match pkg/molten/agentlaunch's adapters
// (checked by its tests).
var AgentLauncherNames = []string{"claude", "codex"}

// SleepShimNames are the inhibitor shims (FR-SHELL-023, DS-SHELL-024), installed next to the agent launchers where
// the tool exists: caffeinate on macOS, systemd-inhibit on Linux. wsh recognises them (wshcmd-molten-sleepshim.go).
func SleepShimNames() []string {
	switch runtime.GOOS {
	case "darwin":
		return []string{"caffeinate"}
	case "linux":
		return []string{"systemd-inhibit"}
	}
	return nil
}

// OpenerBinDirName holds the opener shims alone (FR-BRW-007, #2176), under the wsh bin folder, for terminals that do not
// get the agent launchers' folder on PATH: an agent's sign-in panel puts it first on its PATH.
const OpenerBinDirName = "openers"

// OpenerShimNames are the OS openers programs call instead of BROWSER (the npm open package, a provider's sign-in):
// open on macOS, xdg-open on Linux. wsh recognises them (wshcmd-molten-openershim.go): one http(s) page goes to
// molten-open, every other call to the real opener.
func OpenerShimNames() []string {
	switch runtime.GOOS {
	case "darwin":
		return []string{"open"}
	case "linux":
		return []string{"xdg-open"}
	}
	return nil
}

// OpenerBinDir is the absolute path of the local openers folder, or "" when no shim is installed there.
func OpenerBinDir() string {
	names := OpenerShimNames()
	if len(names) == 0 {
		return ""
	}
	dir := filepath.Join(wavebase.GetWaveDataDir(), WaveHomeBinDir, OpenerBinDirName)
	if _, err := os.Stat(filepath.Join(dir, names[0])); err != nil {
		return ""
	}
	return dir
}

// moltenRefreshParams adds the refresh files' paths to the integration scripts' template values.
func moltenRefreshParams(waveHome string, params map[string]string) {
	params["MOLTENREFRESH"] = HardQuote(filepath.Join(waveHome, MoltenRefreshDir, moltenRefreshShName))
	params["MOLTENREFRESH_FISH"] = HardQuoteFish(filepath.Join(waveHome, MoltenRefreshDir, moltenRefreshFishName))
	params["GEN"] = strconv.Itoa(MoltenShellGeneration)
}

// writeMoltenRefreshFiles writes the refresh files. Running shells source them at any moment, so each is replaced by
// a rename, never truncated in place: a shell reads the old file or the new one, never half of one.
func writeMoltenRefreshFiles(waveHome string, params map[string]string) error {
	dir := filepath.Join(waveHome, MoltenRefreshDir)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("creating %s: %w", dir, err)
	}
	files := map[string]string{moltenRefreshShName: moltenRefreshShTemplate, moltenRefreshFishName: moltenRefreshFishTemplate}
	for name, tmpl := range files {
		var buf bytes.Buffer
		if err := template.Must(template.New(name).Parse(tmpl)).Execute(&buf, params); err != nil {
			return fmt.Errorf("rendering %s: %w", name, err)
		}
		if err := writeFileAtomic(filepath.Join(dir, name), buf.Bytes()); err != nil {
			return err
		}
	}
	return nil
}

func writeFileAtomic(path string, data []byte) error {
	if current, err := os.ReadFile(path); err == nil && bytes.Equal(current, data) {
		return nil
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return fmt.Errorf("writing %s: %w", path, err)
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return fmt.Errorf("writing %s: %w", path, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("writing %s: %w", path, err)
	}
	if err := os.Chmod(tmp.Name(), 0644); err != nil {
		return fmt.Errorf("writing %s: %w", path, err)
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return fmt.Errorf("writing %s: %w", path, err)
	}
	return nil
}

// MoltenProgramPath is the small molten program built for this platform (cmd/molten, FR-PERF-012) in the app's
// binaries, or "" when there is none (Windows, or a build without it); replaced in tests.
var MoltenProgramPath = func() string {
	if runtime.GOOS == "windows" {
		return ""
	}
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	path := filepath.Join(wavebase.GetWaveAppBinPath(), fmt.Sprintf("molten-%s-%s.%s", wavebase.WaveVersion, runtime.GOOS, arch))
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	return path
}

// InstallMoltenCommand makes `molten` and `molten-open` available wherever wsh is: a relative symlink to wsh, so that
// they follow every wsh update, or a copy on Windows, where symlinks need extra rights. Where the small molten program
// exists, molten is a copy of it instead: it runs the agents' hook commands without starting wsh and hands wsh, next to
// it, every other command (FR-PERF-012). molten-editor, the editor of the Claude Code runs, is the same file. The agent
// launchers and the inhibitor shims go in their own folder (agents/claude -> ../wsh), which only local shells put on PATH;
// the opener shims go there too, and in the openers folder for the panels that only get that one.
func InstallMoltenCommand(binDir string, wshPath string) error {
	if program := MoltenProgramPath(); program != "" {
		if err := utilfn.AtomicRenameCopy(filepath.Join(binDir, MoltenCommandName), program, 0755); err != nil {
			return err
		}
	} else if err := installWshAlias(binDir, wshPath, MoltenCommandName, filepath.Base(wshPath)); err != nil {
		return err
	}
	if err := installWshAlias(binDir, wshPath, MoltenOpenCommandName, filepath.Base(wshPath)); err != nil {
		return err
	}
	if err := installMoltenEditor(binDir, wshPath); err != nil {
		return err
	}
	agentDir := filepath.Join(binDir, AgentBinDirName)
	if err := os.MkdirAll(agentDir, 0755); err != nil {
		return fmt.Errorf("creating %s: %w", agentDir, err)
	}
	parentWsh := filepath.Join("..", filepath.Base(wshPath))
	names := append(append(append([]string{}, AgentLauncherNames...), SleepShimNames()...), OpenerShimNames()...)
	for _, name := range names {
		if err := installWshAlias(agentDir, wshPath, name, parentWsh); err != nil {
			return err
		}
	}
	if len(OpenerShimNames()) == 0 {
		return nil
	}
	openerDir := filepath.Join(binDir, OpenerBinDirName)
	if err := os.MkdirAll(openerDir, 0755); err != nil {
		return fmt.Errorf("creating %s: %w", openerDir, err)
	}
	for _, name := range OpenerShimNames() {
		if err := installWshAlias(openerDir, wshPath, name, parentWsh); err != nil {
			return err
		}
	}
	return nil
}

// installMoltenEditor installs the editor of the Claude Code runs (pkg/molten/agenteditor, #3197): a second name of the file
// molten is, and a path to it with no blank, in MoltenTerm's own part of the configuration folder when the data folder's has
// one. Windows has none: its processes cannot be read, so no prompt is read there.
//
// It is no symbolic link: an older MoltenTerm, started later on the same data, puts its own molten there, which does not know
// this name, and the agents that still run have it as their VISUAL. Their key would then open no editor at all.
func installMoltenEditor(binDir string, wshPath string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	if err := linkMoltenEditor(filepath.Join(binDir, agenteditor.ProgramName), filepath.Join(binDir, MoltenCommandName)); err != nil {
		log.Printf("molten: %s is a symbolic link: %v\n", agenteditor.ProgramName, err)
		if err := installWshAlias(binDir, wshPath, agenteditor.ProgramName, MoltenCommandName); err != nil {
			return err
		}
	}
	linkDir := ""
	if configDir := wavebase.GetWaveConfigDir(); configDir != "" {
		linkDir = filepath.Join(configDir, "molten", "bin")
	}
	if err := agenteditor.InstallLink(binDir, linkDir); err != nil {
		// The agents then start without the helper; the rest of the install does not depend on it.
		log.Printf("molten: linking %s: %v\n", agenteditor.ProgramName, err)
	}
	return nil
}

// linkMoltenEditor is replaced by a rename: an agent may start its editor at any moment.
func linkMoltenEditor(editorPath string, moltenPath string) error {
	program, err := filepath.EvalSymlinks(moltenPath)
	if err != nil {
		return err
	}
	tmp := editorPath + ".new"
	if err := os.Remove(tmp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.Link(program, tmp); err != nil {
		return err
	}
	// Renaming one name of a file to another one it already has does nothing, and would leave tmp there.
	defer os.Remove(tmp)
	return os.Rename(tmp, editorPath)
}

func installWshAlias(binDir string, wshPath string, name string, target string) error {
	if runtime.GOOS == "windows" {
		return utilfn.AtomicRenameCopy(filepath.Join(binDir, name+".exe"), wshPath, 0755)
	}
	aliasPath := filepath.Join(binDir, name)
	if current, err := os.Readlink(aliasPath); err == nil && current == target {
		return nil
	}
	err := os.Remove(aliasPath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("replacing %s: %w", aliasPath, err)
	}
	err = os.Symlink(target, aliasPath)
	if err != nil {
		return fmt.Errorf("linking %s to %s: %w", aliasPath, target, err)
	}
	return nil
}

// MoltenOpenPath is the absolute path of molten-open in the local wsh bin dir, or "" when it is not installed: a
// BROWSER naming a missing file would make every program that opens a link fail.
func MoltenOpenPath() string {
	name := MoltenOpenCommandName
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(wavebase.GetWaveDataDir(), WaveHomeBinDir, name)
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	return path
}
