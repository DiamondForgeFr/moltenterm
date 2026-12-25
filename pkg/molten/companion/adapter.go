// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

const (
	// How much of a transcript's start discovery reads to learn its folder and start time.
	headReadBytes = 1024 * 1024
	headMaxLines  = 200
	// Codex's session_meta carries the base instructions: tens of KB.
	headLineMax = 512 * 1024
	// A session modified this long before the agent started cannot be this run's.
	startSlack = 2 * time.Second
)

// Adapter reads one agent's transcripts (DS-SHELL-019). Adapters are the future mod surface for other agents.
type Adapter interface {
	Id() string
	// Roots: the folders the agent's sessions live in; only files under them are ever opened.
	Roots() []string
	// ValidLayout checks a path relative to a root has the shape of a session file of this agent.
	ValidLayout(rel string) bool
	// Discover lists the sessions of a folder modified since the agent started, newest first.
	Discover(cwd string, since time.Time) []Candidate
	// Parse reads one record into the session; it tells whether the record is one the adapter knows.
	Parse(rec map[string]any, s *Session) bool
}

// ConversationReader is an adapter whose sessions the conversation view shows as a conversation (FR-CONV-004): it tells
// the timeline what its records hold (convtap.go). An adapter that is not one is an agent the view leaves to its
// terminal, whatever its name; the view and the windows never test an agent's name for it.
type ConversationReader interface {
	ReadsConversation() bool
}

// adapterReadsConversation tells whether the adapter is a ConversationReader that reads.
func adapterReadsConversation(a Adapter) bool {
	r, ok := a.(ConversationReader)
	return ok && r.ReadsConversation()
}

// AgentReadsConversation tells whether the conversation view shows the sessions of an agent, by its adapter.
func AgentReadsConversation(agent string) bool {
	return adapterReadsConversation(AdapterFor(agent))
}

// SessionInitializer is an adapter whose session metadata lives next to the transcript rather than inside it.
type SessionInitializer interface {
	InitSession(path string, s *Session)
}

func initSession(adapter Adapter, path string, s *Session) {
	if init, ok := adapter.(SessionInitializer); ok {
		init.InitSession(path, s)
	}
}

// SessionFinder is an adapter that resolves one of its sessions' transcripts from the session id an agent reports
// (Codex's notify payload). The path it returns is still validated like any reported path.
type SessionFinder interface {
	FindSession(id string) (string, bool)
	// SessionMatches tells whether a transcript path is the one of a session id, without reading anything.
	SessionMatches(path string, id string) bool
	// IsSubagent tells whether a transcript is a sub-agent's (or a reviewer's), which no pane is linked to.
	IsSubagent(path string) bool
}

// SettingsReader is an adapter whose agent writes its run's model and effort level only in its transcript (#549).
type SettingsReader interface {
	// ReadSettings reads them from the end of a transcript; false when it holds none.
	ReadSettings(path string) (molten.AgentSettings, bool)
}

// SessionNamer is an adapter whose agent keeps its sessions' names outside the transcript (Codex's session index):
// the name is read for the session shown, like a name its transcript records (#991).
type SessionNamer interface {
	// SessionName gives the agent's current name of a session; false when it has none.
	SessionName(sessionPath string, id string) (string, bool)
}

// SubagentWriter is an adapter whose background agents write transcripts of their own, next to their session's:
// when one was last written tells whether the agent still works when its end was never recorded.
type SubagentWriter interface {
	// SubagentWritten: when the agent last wrote its transcript, in Unix milliseconds; 0 when it has none.
	SubagentWritten(sessionPath string, agentId string) int64
}

// SubagentReader is an adapter whose sub-agents' own transcripts say their model, effort and branch (#601).
type SubagentReader interface {
	// SubagentIds maps the calls that started sub-agents to the agents' ids, for the agents whose call result did not
	// give it yet (a foreground agent's comes with its end).
	SubagentIds(sessionPath string) map[string]string
	// ReadSubagent reads the latest facts of a sub-agent's transcript; false when it has none.
	ReadSubagent(sessionPath string, agentId string) (SubagentFacts, bool)
}

// WorkFolderReader is an adapter whose agent may work in another folder than its terminal's (#1476): a session sent
// to a ticket's worktree runs its commands there (Codex: a shell call's workdir) or moves there (Claude Code: its
// records' cwd), so Integration places it on that worktree's branch, not its terminal's.
type WorkFolderReader interface {
	// WorkFolder reads, from the end of a session's transcript, the folder its agent works in now; false when it
	// names none.
	WorkFolder(sessionPath string) (string, bool)
}

// SubagentFinder is an adapter whose sub-agents' transcripts name their parent, so the sub-agents a sub-agent starts
// (which its parent's transcript never records) are found by their own (#986).
type SubagentFinder interface {
	// FindSubagents lists the agents whose parent is one of parents, started since the given time (Unix ms).
	FindSubagents(sessionPath string, parents []string, since int64) []FoundSubagent
}

// FoundSubagent is an agent its own transcript describes.
type FoundSubagent struct {
	AgentId  string
	ParentId string
	Path     string
	// Name: its task in readable form, else its nickname.
	Name    string
	Kind    string
	Started int64
	// Nested: started by a sub-agent, not by the session.
	Nested bool
}

// SubagentFacts is what a sub-agent's own transcript last says of it.
type SubagentFacts struct {
	Model  string
	Effort string
	Branch string
	// Worktree: the folder it works in, its branch's (#1035).
	Worktree string
	// Ended: its latest turn ended (Codex); only an agent found by its transcript takes its state from it.
	Ended bool
}

// Candidate is a session discovery found for a block.
type Candidate struct {
	Path     string `json:"path"`
	Id       string `json:"id,omitempty"`
	Started  int64  `json:"started,omitempty"`
	Modified int64  `json:"modified,omitempty"`
	// Prompt: the session's first prompt, cut short, to tell sessions apart in the picker (shown locally only).
	Prompt string `json:"prompt,omitempty"`
	// Command: the first slash command of the session ("/clear"), the title while there is no prompt yet.
	Command string `json:"command,omitempty"`
	// Current: the session this terminal's companion shows now (the history lists it first).
	Current bool `json:"current,omitempty"`
	// Elsewhere: another terminal's companion shows it as a guess; picking it here takes it.
	Elsewhere bool `json:"elsewhere,omitempty"`
	// Earlier: a session this terminal showed before its current one (#600).
	Earlier bool `json:"earlier,omitempty"`
	// Live: the session the agent runs now, while the companion shows an earlier one.
	Live bool `json:"live,omitempty"`
	cwd  string
}

func homeDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return home
}

// AdapterFor returns the adapter of an agent id, or nil when no companion exists for it.
func AdapterFor(agent string) Adapter {
	switch agent {
	case molten.AgentIdClaude:
		return MakeClaudeAdapter(nil)
	case molten.AgentIdCodex:
		return MakeCodexAdapter(nil)
	case molten.AgentIdKimi:
		return MakeKimiAdapter(nil)
	}
	return nil
}

// SupportedAgents are the agents with a companion.
var SupportedAgents = []string{molten.AgentIdClaude, molten.AgentIdCodex, molten.AgentIdKimi}

// ValidateSessionPath accepts a transcript path only when it is a regular .jsonl file under one of the adapter's
// roots, symlinks resolved on both sides (no escape through a link), in the adapter's layout. It returns the
// resolved path.
func ValidateSessionPath(a Adapter, path string) (string, error) {
	if path == "" || len(path) > MaxPathBytes || strings.ContainsRune(path, 0) {
		return "", fmt.Errorf("invalid session path")
	}
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("the session path must be absolute")
	}
	if !strings.HasSuffix(path, ".jsonl") {
		return "", fmt.Errorf("not a session transcript (.jsonl)")
	}
	resolved, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", fmt.Errorf("session transcript not found")
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf("session transcript is not a regular file")
	}
	for _, root := range a.Roots() {
		realRoot, err := filepath.EvalSymlinks(root)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(realRoot, resolved)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			continue
		}
		if a.ValidLayout(filepath.ToSlash(rel)) {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("the session transcript is not under %s's session folder", a.Id())
}

// ValidateReportedSessionPath is ValidateSessionPath for a hook's report, which may come before the transcript exists:
// Claude Code runs SessionStart (after /clear too) before it writes the new session's first record. A missing file
// is accepted when its folder passes the same checks; pending then tells the companion to wait for it.
func ValidateReportedSessionPath(a Adapter, path string) (resolved string, pending bool, err error) {
	resolved, err = ValidateSessionPath(a, path)
	if err == nil {
		return resolved, false, nil
	}
	if path == "" || len(path) > MaxPathBytes || strings.ContainsRune(path, 0) || !filepath.IsAbs(path) || !strings.HasSuffix(path, ".jsonl") {
		return "", false, err
	}
	clean := filepath.Clean(path)
	if _, statErr := os.Lstat(clean); !errors.Is(statErr, fs.ErrNotExist) {
		return "", false, err
	}
	dir, err := reportedSessionFolder(filepath.Dir(clean))
	if err != nil {
		return "", false, err
	}
	resolved = filepath.Join(dir, filepath.Base(clean))
	for _, root := range a.Roots() {
		realRoot, err := filepath.EvalSymlinks(root)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(realRoot, resolved)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			continue
		}
		if a.ValidLayout(filepath.ToSlash(rel)) {
			return resolved, true, nil
		}
	}
	return "", false, fmt.Errorf("the session transcript is not under %s's session folder", a.Id())
}

// reportedSessionFolder resolves the folder of a reported transcript that does not exist yet. Claude Code creates the folder
// of a project with the session's first record, so a session started in a folder it never ran in reports a path whose own
// folder is missing too (#3097): its parent must exist then, and the folder's name is kept as it is. The layout under the
// agent's roots is checked on the result, and the whole path again once the transcript exists (Manager.report).
func reportedSessionFolder(dir string) (string, error) {
	notFound := fmt.Errorf("session folder not found")
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		if info, err := os.Stat(real); err != nil || !info.IsDir() {
			return "", notFound
		}
		return real, nil
	}
	if _, err := os.Lstat(dir); !errors.Is(err, fs.ErrNotExist) {
		return "", notFound
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(dir))
	if err != nil {
		return "", notFound
	}
	if info, err := os.Stat(parent); err != nil || !info.IsDir() {
		return "", notFound
	}
	return filepath.Join(parent, filepath.Base(dir)), nil
}

// samePath compares two folders, symlinks resolved when they exist (/tmp and /private/tmp on macOS).
func samePath(a string, b string) bool {
	if a == "" || b == "" {
		return false
	}
	a, b = filepath.Clean(a), filepath.Clean(b)
	if a == b {
		return true
	}
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}

// headReaders: one reader buffer per concurrent head read, not one per transcript discovery looks at (#2142).
var headReaders = sync.Pool{New: func() any { return bufio.NewReaderSize(nil, headLineMax) }}

// A head's facts are checked against its first bytes, at most this many, before they are kept for a grown file.
const headPrintMax = 64 * 1024

// headPrint identifies the first n bytes of a transcript: the ones its head facts were read from.
type headPrint struct {
	n   int
	sum uint64
}

// readHead reads the first records of a transcript (complete lines only), for discovery.
func readHead(path string, maxLines int) []map[string]any {
	var rtn []map[string]any
	readHeadUntil(path, maxLines, func(rec map[string]any) bool {
		rtn = append(rtn, rec)
		return false
	})
	return rtn
}

// readHeadUntil gives the first records of a transcript to visit, until it returns true or a limit is reached. atEnd:
// the read stopped at the end of the file, so a file that grows may add records to its head; a head read to visit's
// end or to its limits stays as it is while the file is only appended to. hp identifies the bytes read.
func readHeadUntil(path string, maxLines int, visit func(rec map[string]any) bool) (hp headPrint, atEnd bool) {
	f, err := openTranscript(path)
	if err != nil {
		return headPrint{}, true
	}
	defer f.Close()
	reader := headReaders.Get().(*bufio.Reader)
	reader.Reset(io.LimitReader(f, headReadBytes))
	defer func() {
		reader.Reset(nil)
		headReaders.Put(reader)
	}()
	hash := fnv.New64a()
	read := 0
	take := func(line []byte) {
		if read < headPrintMax {
			hash.Write(line[:min(len(line), headPrintMax-read)])
		}
		read += len(line)
	}
	printed := func() headPrint {
		return headPrint{n: min(read, headPrintMax), sum: hash.Sum64()}
	}
	for lines := 0; lines < maxLines; {
		line, err := reader.ReadSlice('\n')
		take(line)
		if err == bufio.ErrBufferFull {
			// A long record (a tool result): skip it.
			for err == bufio.ErrBufferFull {
				line, err = reader.ReadSlice('\n')
				take(line)
			}
			continue
		}
		if err != nil {
			return printed(), read < headReadBytes
		}
		var rec map[string]any
		if json.Unmarshal(line, &rec) != nil {
			continue
		}
		lines++
		if visit(rec) {
			return printed(), false
		}
	}
	return printed(), false
}

// samePrint tells whether a transcript still starts with the bytes hp identifies.
func samePrint(path string, hp headPrint) bool {
	f, err := openTranscript(path)
	if err != nil {
		return false
	}
	defer f.Close()
	reader := headReaders.Get().(*bufio.Reader)
	reader.Reset(io.LimitReader(f, int64(hp.n)))
	defer func() {
		reader.Reset(nil)
		headReaders.Put(reader)
	}()
	hash := fnv.New64a()
	n, err := io.Copy(hash, reader)
	return err == nil && n == int64(hp.n) && hash.Sum64() == hp.sum
}

// headFacts is what discovery reads from a transcript's head. complete: nothing appended later can change it.
type headFacts struct {
	cwd      string
	id       string
	started  int64
	prompt   string
	command  string
	subagent bool
	complete bool
	hp       headPrint
	// realCwd: cwd with its symlinks resolved when it was read, "" when it could not be.
	realCwd string
}

// queryFolder is the folder discovery looks for, its symlinks resolved once for all its transcripts.
type queryFolder struct {
	path string
	real string
}

func makeQueryFolder(cwd string) queryFolder {
	real, err := filepath.EvalSymlinks(cwd)
	if err != nil {
		real = ""
	}
	return queryFolder{path: filepath.Clean(cwd), real: real}
}

// in is samePath(h.cwd, folder) without resolving the transcript's folder again.
func (h headFacts) in(q queryFolder) bool {
	if h.cwd == "" || q.path == "" {
		return false
	}
	if filepath.Clean(h.cwd) == q.path {
		return true
	}
	return h.realCwd != "" && h.realCwd == q.real
}

const maxDiscoveryHeads = 4096

var discoveryHeads = makeFileCache[headFacts](maxDiscoveryHeads)

// cachedHead reads a transcript's head facts again only when they may have changed (#2142): never for an unchanged
// file; for one that grew, only when its head was not complete and its folder (its first record's, never changed)
// may be cwd, or when it no longer starts with the bytes the facts came from (rewritten in place). info is the
// file's Lstat, from its folder's listing.
func cachedHead(adapter Adapter, path string, info os.FileInfo, folder queryFolder, read func(path string) headFacts) headFacts {
	key := adapter.Id() + "\x00" + path
	if e, ok := discoveryHeads.get(key); ok {
		if e.stamp.unchanged(info) {
			return e.value
		}
		settled := e.value.complete || e.value.cwd != "" && !e.value.in(folder)
		if e.stamp.grown(info) && settled && samePrint(path, e.value.hp) {
			discoveryHeads.put(key, info, e.value)
			return e.value
		}
	}
	facts := read(path)
	if facts.cwd != "" {
		if real, err := filepath.EvalSymlinks(facts.cwd); err == nil {
			facts.realCwd = real
		}
	}
	discoveryHeads.put(key, info, facts)
	return facts
}

// JSON helpers: transcripts are read as loose maps so a field that changes type or disappears is skipped, never fatal.

func str(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}

func obj(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	return nil
}

func arr(m map[string]any, key string) []any {
	if m == nil {
		return nil
	}
	if v, ok := m[key].([]any); ok {
		return v
	}
	return nil
}

func boolean(m map[string]any, key string) bool {
	if m == nil {
		return false
	}
	v, _ := m[key].(bool)
	return v
}

func num(m map[string]any, key string) (float64, bool) {
	if m == nil {
		return 0, false
	}
	v, ok := m[key].(float64)
	return v, ok
}

func asObj(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

// compactJSON renders a value for display: strings as they are, the rest as compact JSON.
func compactJSON(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	out, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return string(out)
}

const argStringMax = 300

// argsJSON renders a tool call's arguments for display, each long string cut first: a Write's whole file content is
// neither marshalled nor kept.
func argsJSON(v any) string {
	return compactJSON(shortenStrings(v, 0))
}

func shortenStrings(v any, depth int) any {
	if depth > 8 {
		return nil
	}
	switch val := v.(type) {
	case string:
		if len(val) > argStringMax {
			return cutString(val, argStringMax) + "…"
		}
		return val
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			out[k] = shortenStrings(item, depth+1)
		}
		return out
	case []any:
		if len(val) > 50 {
			val = val[:50]
		}
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = shortenStrings(item, depth+1)
		}
		return out
	}
	return v
}

// parseTime reads an RFC 3339 timestamp into Unix milliseconds (0 when absent or malformed).
func parseTime(value string) int64 {
	if value == "" {
		return 0
	}
	t, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// contentDiff renders a whole new file as one hunk of added lines.
func contentDiff(content string) string {
	if content == "" {
		return ""
	}
	content = cutString(content, MaxDiffBytes)
	lines := strings.Split(strings.TrimSuffix(content, "\n"), "\n")
	var b strings.Builder
	fmt.Fprintf(&b, "@@ -0,0 +1,%d @@\n", len(lines))
	for _, line := range lines {
		b.WriteString("+")
		b.WriteString(line)
		b.WriteString("\n")
	}
	return b.String()
}

// hunksDiff renders structured hunks ({oldStart, oldLines, newStart, newLines, lines}) as unified diff text.
func hunksDiff(hunks []any) string {
	var b strings.Builder
	for _, h := range hunks {
		hunk := asObj(h)
		if hunk == nil {
			continue
		}
		oldStart, _ := num(hunk, "oldStart")
		oldLines, _ := num(hunk, "oldLines")
		newStart, _ := num(hunk, "newStart")
		newLines, _ := num(hunk, "newLines")
		fmt.Fprintf(&b, "@@ -%d,%d +%d,%d @@\n", int(oldStart), int(oldLines), int(newStart), int(newLines))
		for _, l := range arr(hunk, "lines") {
			if b.Len() > MaxDiffBytes {
				return b.String()
			}
			if line, ok := l.(string); ok {
				b.WriteString(line)
				b.WriteString("\n")
			}
		}
	}
	return b.String()
}
