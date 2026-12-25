// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenttoolkit

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// The slash commands a session's folders hold as files (the conversation view's "/" list, FR-CONV-003, #3070): the Markdown
// files of a `commands` folder, in the user's configuration folder, in the project's `.claude` folders and in the plugins
// the session uses. Only a name and one line of description are read, the way a skill's are: the head of the file, through
// the same read-only open that refuses a pipe, a device or a file that changes under it. A folder that is a link is not
// entered, and a name the agent could not take as a command typed on one line is not listed.

const (
	commandFileExt   = ".md"
	maxCommandDepth  = 3
	maxCommandVisits = 1000
	maxCommandName   = 64
)

var commandNamePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.-]*$`)

// ValidCommandName tells whether a command name can be typed as /name on one line.
func ValidCommandName(name string) bool {
	return len(name) <= maxCommandName && commandNamePattern.MatchString(name)
}

// readCommands lists the commands of a folder: each Markdown file is the command of its file name; one in a subfolder is
// the command of its file name too (the subfolder only organizes them), and the nearest of two with one name wins. A plugin's
// command is typed with its plugin's name, "plugin:name".
func readCommands(dir string, scope string, plugin string) []Command {
	var rtn []Command
	visits := 0
	var walk func(folder string, depth int)
	walk = func(folder string, depth int) {
		entries, err := os.ReadDir(folder)
		if err != nil {
			return
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
		var subs []string
		for _, e := range entries {
			visits++
			if visits > maxCommandVisits {
				return
			}
			switch {
			case e.IsDir():
				if depth < maxCommandDepth {
					subs = append(subs, filepath.Join(folder, e.Name()))
				}
			case strings.EqualFold(filepath.Ext(e.Name()), commandFileExt):
				base := strings.TrimSuffix(e.Name(), filepath.Ext(e.Name()))
				if !ValidCommandName(base) {
					continue
				}
				head, ok := readCommandHead(filepath.Join(folder, e.Name()))
				if !ok {
					continue
				}
				name := base
				if plugin != "" {
					if !ValidCommandName(plugin) {
						continue
					}
					name = plugin + ":" + base
				}
				rtn = append(rtn, Command{Name: name, Description: head, Scope: scope, Plugin: plugin})
			}
		}
		for _, sub := range subs {
			walk(sub, depth+1)
		}
	}
	walk(dir, 0)
	return rtn
}

// readCommandHead reads a command's description: its front matter's description, else the first line of its text.
func readCommandHead(path string) (string, bool) {
	f := openRegular(path, 0)
	if f == nil {
		return "", false
	}
	defer f.Close()
	buf := make([]byte, skillHeadBytes)
	n, _ := f.Read(buf)
	data := bytes.TrimLeft(bytes.TrimPrefix(buf[:n], []byte("\xef\xbb\xbf")), " \t\r\n")
	if bytes.HasPrefix(data, []byte("---")) {
		rest := data[3:]
		end := bytes.Index(rest, []byte("\n---"))
		if end < 0 {
			return "", true
		}
		var head skillHead
		if yaml.Unmarshal(rest[:end], &head) == nil && strings.TrimSpace(head.Description) != "" {
			return oneLine(head.Description), true
		}
		data = bytes.TrimLeft(rest[end+4:], " \t\r\n")
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "#"))
		if line != "" {
			return oneLine(line), true
		}
	}
	return "", true
}
