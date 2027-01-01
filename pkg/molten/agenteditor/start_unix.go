// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agenteditor

import (
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
)

const startFailedCode = 127

// Replaced in tests.
var replaceProcess = syscall.Exec

func isProgram(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0
}

// holdSignals keeps the keys a person types meanwhile (Ctrl+C, Ctrl+\, Ctrl+Z) from ending or stopping the helper.
func holdSignals() {
	signal.Ignore(syscall.SIGINT, syscall.SIGQUIT, syscall.SIGTSTP)
}

// startEditor replaces the helper with the editor: the same process, so the terminal, the signals and the exit code are the
// editor's own. The value is a shell command, as git and crontab read it (arguments, quotes, a variable in front); the path of
// a program whose name holds a blank, which a shell would cut, is run as it is. It returns only when nothing could be started.
func startEditor(editor string, args []string, env []string) int {
	program, argv := "/bin/sh", append([]string{"sh", "-c", editor + ` "$@"`, editor}, args...)
	if strings.ContainsAny(editor, " \t") && isProgram(editor) {
		program, argv = editor, append([]string{editor}, args...)
	}
	err := replaceProcess(program, argv, env)
	fmt.Fprintf(os.Stderr, "%s: cannot run %s: %v\n", ProgramName, program, err)
	return startFailedCode
}
