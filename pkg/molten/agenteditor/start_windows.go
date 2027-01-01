// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package agenteditor

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
)

const startFailedCode = 127

func isProgram(path string) bool {
	for _, ext := range []string{"", ".exe", ".cmd", ".bat"} {
		if info, err := os.Stat(path + ext); err == nil && info.Mode().IsRegular() {
			return true
		}
	}
	return false
}

// readProgram: the agents get no helper on Windows (shellutil's installMoltenEditor), so nobody asks.
func readProgram(int) (program, bool) {
	return program{}, false
}

func holdSignals() {
	signal.Ignore(os.Interrupt)
}

// startEditor runs the editor as a child on the same console, since Windows has no exec, and returns its exit code. The value
// is a command line of cmd's, as the agent and git read it.
func startEditor(editor string, args []string, env []string) int {
	line := editor
	if strings.ContainsAny(editor, " \t") && isProgram(editor) {
		line = `"` + editor + `"`
	}
	for _, arg := range args {
		line += ` "` + arg + `"`
	}
	c := exec.Command("cmd.exe")
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: `cmd.exe /d /s /c "` + line + `"`}
	c.Stdin, c.Stdout, c.Stderr, c.Env = os.Stdin, os.Stdout, os.Stderr, env
	signal.Ignore(os.Interrupt)
	if err := c.Run(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return ee.ExitCode()
		}
		fmt.Fprintf(os.Stderr, "%s: cannot run the editor: %v\n", ProgramName, err)
		return startFailedCode
	}
	return 0
}
