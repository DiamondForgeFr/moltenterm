// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"bytes"
	"encoding/binary"
	"strings"
)

// Args is what a process was started with: its argument list, and the environment variables that were asked for (never
// the whole environment: it holds secrets, and nobody here needs more than a name or two).
type Args struct {
	// Argv starts with the program's own name, as the process was started.
	Argv []string
	// Env holds, of the variables asked for, those the process has (an empty value included).
	Env map[string]string
}

// ReadArgs reads a process's arguments and the named variables of its environment, once, from the system: the caller works
// out what it needs and drops the rest. It says false when the process cannot be read (an ended one, another user's, a
// system that gives nothing).
func ReadArgs(pid int32, env ...string) (Args, bool) {
	if pid <= 0 {
		return Args{}, false
	}
	return readArgs(pid, env)
}

// parseProcArgs2 reads what macOS's kern.procargs2 answers: the argument count (native endianness, the system's own), the
// executable's path and the NUL padding after it, the arguments, then the environment, each string ended by a NUL.
func parseProcArgs2(data []byte, env []string) (Args, bool) {
	if len(data) < 4 {
		return Args{}, false
	}
	argc := int(binary.LittleEndian.Uint32(data[:4]))
	rest := data[4:]
	exec, rest, found := bytes.Cut(rest, []byte{0})
	if !found || len(exec) == 0 {
		return Args{}, false
	}
	rest = bytes.TrimLeft(rest, "\x00")
	args := Args{}
	for i := 0; i < argc; i++ {
		word, after, ok := bytes.Cut(rest, []byte{0})
		if !ok && len(rest) == 0 {
			break
		}
		args.Argv = append(args.Argv, string(word))
		rest = after
	}
	if len(env) > 0 {
		args.Env = pickEnv(rest, env)
	}
	return args, len(args.Argv) > 0
}

// parseNulStrings splits NUL-separated strings (/proc/<pid>/cmdline, /proc/<pid>/environ), dropping the empty tail the last
// NUL leaves.
func parseNulStrings(data []byte) []string {
	if len(data) == 0 {
		return nil
	}
	data = bytes.TrimSuffix(data, []byte{0})
	parts := bytes.Split(data, []byte{0})
	rtn := make([]string, len(parts))
	for i, part := range parts {
		rtn[i] = string(part)
	}
	return rtn
}

// pickEnv keeps the asked variables of NUL-separated NAME=value strings, and nothing else.
func pickEnv(data []byte, names []string) map[string]string {
	want := make(map[string]bool, len(names))
	for _, name := range names {
		want[name] = true
	}
	rtn := map[string]string{}
	for _, entry := range bytes.Split(data, []byte{0}) {
		name, value, ok := strings.Cut(string(entry), "=")
		if ok && want[name] {
			rtn[name] = value
		}
	}
	return rtn
}
