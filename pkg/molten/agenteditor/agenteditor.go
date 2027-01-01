// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agenteditor is the editor MoltenTerm gives a Claude Code run (#3197): `molten-editor`, set as VISUAL for the
// agent's process alone. When MoltenTerm pressed the agent's editor key to read or rewrite its prompt, the helper gives
// wavesrv the text of the file, or writes the one wavesrv answers, and ends. Any other call (the developer's own Ctrl+G, a
// `git commit` in the agent's shell, MoltenTerm closed) goes to the developer's own editor, in the same terminal, with the
// same arguments and the same exit code.
//
// The small molten program (cmd/molten) runs it, so this package imports the standard library and agenthook only. The text
// of a prompt goes over wavesrv's socket and nowhere else: never in a log, an argument or an environment variable.
package agenteditor

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	// ProgramName is the name the helper is installed under, next to molten.
	ProgramName = "molten-editor"
	// pathFileName holds, next to the helper, the path of the link to it that has no blank (HelperPath).
	pathFileName = ProgramName + ".path"

	visualVarName = "VISUAL"
	editorVarName = "EDITOR"
	// The helper's own variables in the agent's environment. They hold what the developer had, never anything of a prompt.
	varPrefix = "MOLTENTERM_EDITOR_"
	// KeptVisualVarName: the developer's VISUAL, when they had one.
	KeptVisualVarName = varPrefix + "VISUAL"
	// agentPidVarName: the process the launcher replaced with the agent, which tells Claude Code without a look at the
	// processes (calledByClaude).
	agentPidVarName = varPrefix + "AGENTPID"
	// runningVarName: the helper already handed over in this chain of processes.
	runningVarName = varPrefix + "RUNNING"
)

// What the helper and wavesrv say to each other, on the terminal's own link (termupdate's route).
const (
	// must match termupdate.Route
	Route = "molten:termupdate"
	// CallCommand: the helper was started. It says nothing of the file's text.
	CallCommand = "moltenpromptcall"
	// TextCommand gives the file's text, once wavesrv asked for it.
	TextCommand = "moltenprompttext"
	// WrittenCommand: the file holds the text wavesrv answered, or could not be written.
	WrittenCommand = "moltenpromptwritten"

	// DoEditor: nothing is asked of this call, the developer's editor runs.
	DoEditor = "editor"
	// DoLeave: the call is the work of MoltenTerm's key, and the file stays as it is.
	DoLeave = "leave"
	// DoText: wavesrv wants the text of the file.
	DoText = "text"
	// DoWrite: the file gets the answered text.
	DoWrite = "write"

	// MaxTextBytes is the longest text read from or written to a prompt.
	MaxTextBytes = 512 << 10
)

// CallRequest: FileAt and Size are the time (Unix milliseconds) and the length of the helper's file. It does not say which
// process calls: wavesrv asks the system.
type CallRequest struct {
	FileAt int64 `json:"fileat"`
	Size   int64 `json:"size"`
}

// CallAnswer: Id names the request that TextCommand answers (DoText).
type CallAnswer struct {
	Do string `json:"do"`
	Id string `json:"id,omitempty"`
}

// TextRequest: Unread is set, with no text, when the file could not be read as text.
type TextRequest struct {
	Id     string `json:"id"`
	Text   string `json:"text,omitempty"`
	Unread bool   `json:"unread,omitempty"`
}

type TextAnswer struct {
	Do   string `json:"do"`
	Text string `json:"text,omitempty"`
}

type WrittenRequest struct {
	Id string `json:"id"`
	Ok bool   `json:"ok,omitempty"`
}

// IsHelper tells whether a program was started as the helper, by the name it was started under.
func IsHelper(arg0 string) bool {
	base := arg0[strings.LastIndexAny(arg0, `/\`)+1:]
	return strings.TrimSuffix(base, ".exe") == ProgramName
}

// RunsHelper tells whether a process, by its program and its arguments, is the helper installed in binDir. Any program may
// take the name: only MoltenTerm's own gives the prompt it is asked for and says truly that it wrote one.
func RunsHelper(binDir string, exe string, argv []string) bool {
	if exe == "" || len(argv) == 0 || !IsHelper(argv[0]) {
		return false
	}
	installed, err := os.Stat(filepath.Join(binDir, ProgramName))
	if err != nil {
		return false
	}
	running, err := os.Stat(exe)
	return err == nil && os.SameFile(installed, running)
}

// namesHelper tells whether an editor value runs the helper: handing over to it would come back here.
func namesHelper(value string) bool {
	return strings.Contains(value, ProgramName)
}

// plainPath: a path that an agent reads the same way whether it gives the editor's value to a shell or cuts it at its
// blanks. MoltenTerm's data folder on macOS ("Application Support") is not one.
func plainPath(path string) bool {
	if !utf8.ValidString(path) {
		return false
	}
	for _, r := range path {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case strings.ContainsRune("/._-+@:,%", r):
		case r >= 0x80 && !isWideBlank(r):
		default:
			return false
		}
	}
	return path != ""
}

func isWideBlank(r rune) bool {
	return strings.TrimSpace(string(r)) == ""
}

// InstallLink makes the helper of binDir reachable under a path with no blank: itself when its own path has none, else a
// link in linkDir. Without one the helper is not offered (HelperPath). The path stays the same from one version to the next.
func InstallLink(binDir string, linkDir string) error {
	helper, record := filepath.Join(binDir, ProgramName), filepath.Join(binDir, pathFileName)
	link := filepath.Join(linkDir, ProgramName)
	if plainPath(helper) || linkDir == "" || !plainPath(link) {
		return removeIfThere(record)
	}
	if err := os.MkdirAll(linkDir, 0700); err != nil {
		return err
	}
	if current, err := os.Readlink(link); err != nil || current != helper {
		// Replaced by a rename: an agent may start its editor at any moment.
		tmp := link + ".new"
		if err := removeIfThere(tmp); err != nil {
			return err
		}
		if err := os.Symlink(helper, tmp); err != nil {
			return err
		}
		if err := os.Rename(tmp, link); err != nil {
			return err
		}
	}
	if current, err := os.ReadFile(record); err == nil && string(current) == link {
		return nil
	}
	return os.WriteFile(record, []byte(link), 0600)
}

func removeIfThere(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// HelperPath is the path to give an agent for the helper installed in binDir, "" when there is none that it can be given.
func HelperPath(binDir string) string {
	if !filepath.IsAbs(binDir) {
		return ""
	}
	helper := filepath.Join(binDir, ProgramName)
	info, err := os.Stat(helper)
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	if plainPath(helper) {
		return helper
	}
	record, err := os.ReadFile(filepath.Join(binDir, pathFileName))
	if err != nil {
		return ""
	}
	link := string(record)
	linked, err := os.Stat(link)
	if err != nil || !filepath.IsAbs(link) || !plainPath(link) || !IsHelper(link) || !os.SameFile(info, linked) {
		return ""
	}
	return link
}

func envValue(env []string, name string) (string, bool) {
	for _, kv := range env {
		if value, ok := strings.CutPrefix(kv, name+"="); ok {
			return value, true
		}
	}
	return "", false
}

// developerVisual is the VISUAL the developer set: the one in the environment, or the one kept when it is the helper (an
// agent started from inside another one's editor or shell).
func developerVisual(env []string) (string, bool) {
	visual, ok := envValue(env, visualVarName)
	if !ok || !namesHelper(visual) {
		return visual, ok
	}
	kept, ok := envValue(env, KeptVisualVarName)
	return kept, ok && !namesHelper(kept)
}

// DeveloperEnv is an environment without the helper: VISUAL is the developer's own again, or unset.
func DeveloperEnv(env []string) []string {
	visual, had := developerVisual(env)
	rtn := make([]string, 0, len(env)+1)
	for _, kv := range env {
		if strings.HasPrefix(kv, varPrefix) || strings.HasPrefix(kv, visualVarName+"=") {
			continue
		}
		rtn = append(rtn, kv)
	}
	if had {
		rtn = append(rtn, visualVarName+"="+visual)
	}
	return rtn
}

// LaunchEnv is the environment of an agent that gets the helper: VISUAL is the helper and the developer's own is kept next to
// it. EDITOR stays as it is and is read when the helper runs, so an `EDITOR=… git commit` in the agent's shell works. agentPid
// is the launcher's process, which the agent takes over.
func LaunchEnv(env []string, helper string, agentPid int) []string {
	visual, had := developerVisual(env)
	rtn := make([]string, 0, len(env)+3)
	for _, kv := range env {
		if strings.HasPrefix(kv, varPrefix) || strings.HasPrefix(kv, visualVarName+"=") {
			continue
		}
		rtn = append(rtn, kv)
	}
	if had {
		rtn = append(rtn, KeptVisualVarName+"="+visual)
	}
	return append(rtn, visualVarName+"="+helper, agentPidVarName+"="+strconv.Itoa(agentPid))
}
