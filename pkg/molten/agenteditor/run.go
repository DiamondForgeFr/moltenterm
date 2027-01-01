// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
)

const (
	// must match pkg/wshutil.WaveJwtTokenVarName
	jwtVarName = "WAVETERM_JWT"

	noEditorCode = 1
)

// Replaced in tests.
var (
	// CallWait bounds how long a call waits for wavesrv before the developer's editor starts. A closed MoltenTerm refuses the
	// connection at once; only one that hangs is waited for, and the terminal shows nothing then either.
	CallWait = 5 * time.Second
	// TextWait bounds the rest of the exchange, once wavesrv said that the call is the work of its key.
	TextWait = 10 * time.Second
)

// verdict is what a call comes to: the developer's editor, or the end of the helper with code.
type verdict struct {
	editor bool
	code   int
}

// Run is the helper: args are what the agent, or a program of its shell, gave its editor. It returns the exit code when the
// developer's editor did not take over the process.
func Run(args []string) int {
	env := os.Environ()
	onTerminal := isTerminal(os.Stdin) && isTerminal(os.Stdout)
	if len(args) > 0 && onTerminal {
		if v := ask(args[len(args)-1], os.Getenv); !v.editor {
			return v.code
		}
	}
	pid, _ := envValue(env, agentPidVarName)
	return handOver(env, args, func() bool {
		return onTerminal && (pid == strconv.Itoa(os.Getppid()) || calledByClaude(os.Getppid(), readProgram))
	})
}

// isTerminal: what an agent starts on its own terminal has one. The commands of its shell have a pipe or a file, and their
// editor is never asked about.
func isTerminal(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

// ask tells wavesrv of the call. Whatever goes wrong before wavesrv claims it, the developer's editor runs; after that, the
// call is the work of MoltenTerm's key, and no editor may open for it.
func ask(file string, getenv func(string) string) verdict {
	own := verdict{editor: true}
	token := getenv(jwtVarName)
	if token == "" {
		return own
	}
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() {
		return own
	}
	deadline := time.Now().Add(CallWait)
	c, err := agenthook.Dial(token, deadline)
	if err != nil {
		return own
	}
	defer c.Close()
	data, err := c.Call(CallCommand, Route, CallRequest{FileAt: info.ModTime().UnixMilli(), Size: info.Size()}, deadline)
	if err != nil {
		return own
	}
	var answer CallAnswer
	if json.Unmarshal(data, &answer) != nil {
		return own
	}
	switch answer.Do {
	case DoLeave:
		return verdict{}
	case DoText:
		return verdict{code: exchange(c, answer.Id, file)}
	}
	return own
}

// exchange gives the text of the file, and writes the one it gets. 0: the file holds what wavesrv decided; a file that could
// not be written is put back and the helper fails, so that the agent keeps its prompt. An agent does not read back the file of
// an editor that was interrupted, and wavesrv would have been told that the prompt holds the new text.
func exchange(c *agenthook.Client, id string, file string) int {
	holdSignals()
	deadline := time.Now().Add(TextWait)
	text, ok := readText(file)
	data, err := c.Call(TextCommand, Route, TextRequest{Id: id, Text: text, Unread: !ok}, deadline)
	if err != nil {
		return 0
	}
	var answer TextAnswer
	if json.Unmarshal(data, &answer) != nil || answer.Do != DoWrite || !ok {
		return 0
	}
	err = writeInPlace(file, text, answer.Text)
	c.Call(WrittenCommand, Route, WrittenRequest{Id: id, Ok: err == nil}, deadline)
	if err != nil {
		return 1
	}
	return 0
}

func readText(file string) (string, bool) {
	f, err := os.Open(file)
	if err != nil {
		return "", false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxTextBytes+1))
	if err != nil || len(data) > MaxTextBytes || !utf8.Valid(data) {
		return "", false
	}
	return string(data), true
}

// writeInPlace keeps the file itself, its rights included: the agent reads back a regular file it made, never another one.
func writeInPlace(file string, old string, text string) error {
	f, err := os.OpenFile(file, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	if err = writeWhole(f, text); err != nil {
		writeWhole(f, old)
		f.Close()
		return err
	}
	return f.Close()
}

func writeWhole(f *os.File, text string) error {
	if _, err := f.WriteAt([]byte(text), 0); err != nil {
		return err
	}
	return f.Truncate(int64(len(text)))
}

// editorCommand is the editor that would have run without the helper: the developer's VISUAL, then EDITOR, then what the
// program uses when neither is set. env is the developer's (DeveloperEnv); agent: whether Claude Code itself called, asked
// only when it matters; looped: this call came from an editor the helper handed over to, so the variables lead back here.
func editorCommand(env []string, agent func() bool, looped bool, has func(program string) bool) string {
	if !looped {
		for _, name := range []string{visualVarName, editorVarName} {
			value, _ := envValue(env, name)
			value = strings.TrimSpace(value)
			if value == "" || namesHelper(value) {
				continue
			}
			if form := agentForm(value); form != value && agent() {
				return form
			}
			return value
		}
	}
	defaults := []string{"vi", "nano"}
	switch {
	case runtime.GOOS == "windows":
		return "notepad"
	case agent():
		defaults = []string{"code", "vi", "nano"}
	case runtime.GOOS == "linux":
		// Debian builds git, crontab and the others with its "editor" alternative.
		defaults = []string{"editor", "vi", "nano"}
	}
	for _, program := range defaults {
		if has(program) {
			return agentForm(program)
		}
	}
	return ""
}

// agentForm: Claude Code (2.1.358) gives these two, written alone, the argument that makes them wait for the file to close.
func agentForm(value string) string {
	switch value {
	case "code":
		return "code -w"
	case "subl":
		return "subl --wait"
	}
	return value
}

// handOver runs the developer's editor in the place of the helper, with the environment the developer would have had.
func handOver(env []string, args []string, agent func() bool) int {
	_, looped := envValue(env, runningVarName)
	env = DeveloperEnv(env)
	editor := editorCommand(env, agent, looped, func(program string) bool { return findProgram(env, program) })
	if editor == "" {
		fmt.Fprintf(os.Stderr, "%s: no editor is configured. Set $EDITOR or $VISUAL.\n", ProgramName)
		return noEditorCode
	}
	return startEditor(editor, args, append(env, runningVarName+"=1"))
}

func findProgram(env []string, program string) bool {
	path, _ := envValue(env, "PATH")
	for _, dir := range filepath.SplitList(path) {
		if dir != "" && isProgram(filepath.Join(dir, program)) {
			return true
		}
	}
	return false
}
