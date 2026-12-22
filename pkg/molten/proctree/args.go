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

// withEnviron adds the asked variables of a Linux process to its arguments, from /proc/<pid>/stat read before
// /proc/<pid>/environ. The kernel gives a process its arguments, then its environment, then its code's addresses, while
// exec still runs in the child: a read in between gets the arguments and an environment cut short or empty, with no error
// (#3060). So a process whose code is not placed yet is not readable yet, and is asked again; an environment that is all
// there but holds none of the asked variables gives an empty map; one that cannot be read (another user's) leaves the
// variables out, and the arguments are still told.
func withEnviron(args Args, stat []byte, environ []byte, environRead bool, names []string) (Args, bool) {
	if !environRead {
		return args, true
	}
	if !execLoaded(stat) {
		return Args{}, false
	}
	args.Env = pickEnv(environ, names)
	return args, true
}

// execLoaded says whether /proc/<pid>/stat shows the start of the process's code (field 26, startcode), which exec sets
// once the arguments and the environment are written. It is 1 for a process that may not be read, and a stat that cannot
// be read or parsed tells nothing: both keep the answer the environment gives.
func execLoaded(stat []byte) bool {
	end := bytes.LastIndexByte(stat, ')')
	if end < 0 {
		return true
	}
	fields := bytes.Fields(stat[end+1:])
	const startCodeField = 26 - 3
	if len(fields) <= startCodeField {
		return true
	}
	return string(fields[startCodeField]) != "0"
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
