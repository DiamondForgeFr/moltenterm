// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// What a transcript tells of the agent's context (FR-LRN-009, #3041), kept as the adapters read it for the companion's
// Context block (contextview.go): the files the agent read, the skills and the server tools it used, and the last report of
// its own /context. Names only: no content of a file, no argument of a call.
//
// A sub-agent's records never reach here: what it reads fills its own context, not this one.

const (
	maxContextReads  = 300
	maxContextSkills = 200
	maxContextTools  = 400
	maxPendingReads  = 100
	// The prefix of a server's tool, in every agent that has servers: mcp__<server>__<tool>.
	mcpToolPrefix = "mcp__"

	contextReportCommand = "/context"
)

// commandPrintedRegex is a record that holds what a command printed, and nothing else.
var commandPrintedRegex = regexp.MustCompile(`(?s)^\s*<local-command-stdout>(.*)</local-command-stdout>\s*$`)

type contextFacts struct {
	// rev changes with anything below, so that an open block asks again only when it has something new to show.
	rev int64
	// reads: the files read since the last compaction, the latest last. readsBefore counts those read before it, whose
	// content the summary replaced.
	reads       []string
	readsBefore int
	compactions int
	// readCalls: the reading calls that wait for their result. A read that failed put no file in the context.
	readCalls map[string]string
	// skills: as the agent names them. commands: the slash commands typed, some of which are skills.
	skills   []string
	commands []string
	tools    []string
	report   *ContextReport
	// reportAsked: the last thing the prompt took is /context. reportPrinted: what it printed was read since.
	reportAsked   bool
	reportPrinted bool
}

// addRecent keeps one copy of a value, the latest last, and at most max of them; false when nothing changed.
func addRecent(list []string, value string, max int) ([]string, bool) {
	if value == "" || len(value) > MaxPathBytes {
		return list, false
	}
	if len(list) > 0 && list[len(list)-1] == value {
		return list, false
	}
	list = slices.DeleteFunc(list, func(v string) bool { return v == value })
	list = append(list, value)
	if len(list) > max {
		list = append([]string(nil), list[len(list)-max:]...)
	}
	return list, true
}

func (f *contextFacts) changed(did bool) {
	if did {
		f.rev++
	}
}

// NoteContextRead: the agent asked to read a file; it counts once the call's result says it was read.
func (s *Session) NoteContextRead(callId string, path string) {
	if path == "" || callId == "" || len(path) > MaxPathBytes {
		return
	}
	if !filepath.IsAbs(path) && s.Cwd != "" {
		path = filepath.Join(s.Cwd, path)
	}
	f := &s.ctx
	if f.readCalls == nil || len(f.readCalls) >= maxPendingReads {
		f.readCalls = map[string]string{}
	}
	f.readCalls[callId] = path
}

func (s *Session) noteContextReadDone(callId string, failed bool) {
	f := &s.ctx
	path, ok := f.readCalls[callId]
	if !ok {
		return
	}
	delete(f.readCalls, callId)
	if failed {
		return
	}
	reads, did := addRecent(f.reads, path, maxContextReads)
	f.reads = reads
	f.changed(did)
}

// NoteContextSkill: the agent opened a skill, or the developer named one in his message.
func (s *Session) NoteContextSkill(name string) {
	skills, did := addRecent(s.ctx.skills, cutString(oneLine(name), maxContextName), maxContextSkills)
	s.ctx.skills = skills
	s.ctx.changed(did)
}

// noteContextCommand: a slash command the developer typed, which names a skill when the agent has one of that name.
func (s *Session) noteContextCommand(name string) {
	name = strings.TrimPrefix(name, "/")
	if name == "" {
		return
	}
	commands, did := addRecent(s.ctx.commands, cutString(name, maxContextName), maxContextSkills)
	s.ctx.commands = commands
	s.ctx.changed(did)
}

// NoteContextTool: the agent called a tool; only a server's is kept.
func (s *Session) NoteContextTool(name string) {
	if !strings.HasPrefix(name, mcpToolPrefix) {
		return
	}
	tools, did := addRecent(s.ctx.tools, cutString(name, maxContextName), maxContextTools)
	s.ctx.tools = tools
	s.ctx.changed(did)
}

// noteContextCompact: the conversation was replaced by its summary. The files read before it are no longer in the context
// as they were, and the agent's last report describes a context that is gone. An agent writes several records for one
// compaction: the ones after the first find nothing left to move, so compactions says that one was made, never how many.
func (s *Session) noteContextCompact() {
	f := &s.ctx
	f.compactions++
	f.readsBefore += len(f.reads)
	f.reads, f.report = nil, nil
	f.rev++
}

// noteContextAsked: the prompt took a command or a message, or the agent answered. Only what comes right after /context can
// be its report.
func (s *Session) noteContextAsked(asked bool) {
	s.ctx.reportAsked, s.ctx.reportPrinted = asked, false
}

// NoteContextOutput reads the report of /context, only from the records that come right after that command: the output it
// printed, once, and those the CLI writes itself (meta) for the agent. The same words in the output of another command, in a
// skill's text, in a message or in a tool's result are not the agent's own.
func (s *Session) NoteContextOutput(text string, meta bool, at int64) {
	f := &s.ctx
	if !f.reportAsked {
		return
	}
	m := commandPrintedRegex.FindStringSubmatch(text)
	switch {
	case m != nil && !f.reportPrinted:
		f.reportPrinted = true
		text = m[1]
	case m == nil && meta:
	default:
		return
	}
	report, ok := parseContextReport(text)
	if !ok {
		return
	}
	report.At = at
	if old := f.report; old != nil && old.Used == report.Used && old.Window == report.Window && old.rows() > report.rows() {
		// The same report in the agent's other form, which lists less.
		return
	}
	f.report = report
	f.rev++
}

func (r *ContextReport) rows() int {
	return len(r.Files) + len(r.SkillRows) + len(r.ToolRows)
}

// ContextFacts is a copy of what the transcript told of the context.
type ContextFacts struct {
	Reads       []string
	ReadsBefore int
	Compactions int
	Skills      []string
	Commands    []string
	Tools       []string
	Report      *ContextReport
}

func (s *Session) ContextFacts() ContextFacts {
	f := &s.ctx
	rtn := ContextFacts{
		Reads:       slices.Clone(f.reads),
		ReadsBefore: f.readsBefore,
		Compactions: f.compactions,
		Skills:      slices.Clone(f.skills),
		Commands:    slices.Clone(f.commands),
		Tools:       slices.Clone(f.tools),
	}
	slices.Reverse(rtn.Reads)
	if f.report != nil {
		// The rows are never written again once the report is read.
		report := *f.report
		rtn.Report = &report
	}
	return rtn
}

func (s *Session) contextRev() int64 {
	return s.ctx.rev
}

var contextNameRegex = regexp.MustCompile(`[^A-Za-z0-9]`)

// mcpKey is a server's name as the names of its tools hold it. The agents replace the characters a tool's name cannot hold
// with an underscore, not all of them the same ones: letters and digits are what they agree on.
func mcpKey(name string) string {
	return strings.ToLower(contextNameRegex.ReplaceAllString(name, "_"))
}

// serverOfTool finds which of the servers (their mcpKey) a tool belongs to, the longest name first: "a__b" owns
// mcp__a__b__tool, which "a" could claim too. "" when none does.
func serverOfTool(tool string, keys []string) string {
	rest, ok := strings.CutPrefix(tool, mcpToolPrefix)
	if !ok {
		return ""
	}
	rest = mcpKey(rest)
	best := ""
	for _, key := range keys {
		if len(key) > len(best) && strings.HasPrefix(rest, key+"__") {
			best = key
		}
	}
	return best
}

// toolParts splits the name of a tool whose server is in no list: at its first separator, all that its name tells.
func toolParts(tool string) (server string, name string) {
	rest := strings.TrimPrefix(tool, mcpToolPrefix)
	server, name, ok := strings.Cut(rest, "__")
	if !ok {
		return rest, ""
	}
	return server, name
}

var codexSkillFragmentRegex = regexp.MustCompile(`(?s)^\s*<skill>\s*<name>([^<]{1,256})</name>`)

// codexSkillFragment is the skill a message of the user carries (codex-rs/ext/skills/src/fragments.rs), "" for any other.
func codexSkillFragment(text string) string {
	m := codexSkillFragmentRegex.FindStringSubmatch(text)
	if m == nil {
		return ""
	}
	return strings.TrimSpace(m[1])
}

// codexToolName is a call's name with its server's, which a version writes as a namespace of its own.
func codexToolName(namespace string, name string) string {
	if !strings.HasPrefix(namespace, mcpToolPrefix) || strings.HasPrefix(name, mcpToolPrefix) {
		return name
	}
	return strings.TrimSuffix(namespace, "__") + "__" + name
}

// codexServerTool is the name the model calls a server's tool by (codex-rs/codex-mcp, sanitize_responses_api_tool_name), from
// the record of a call that was made, which has the server and the tool as they are. It is the only trace of a call made by
// one of Codex's scripts (#3104); the model's own call leaves its name too, the same one.
func codexServerTool(server string, tool string) string {
	if server == "" || tool == "" {
		return ""
	}
	return mcpToolPrefix + contextNameRegex.ReplaceAllString(server, "_") + "__" + contextNameRegex.ReplaceAllString(tool, "_")
}
