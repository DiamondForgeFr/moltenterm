// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// A Claude Code sub-agent is at work only on evidence (#2783): a turn in progress, or background work of its own that
// is still alive. Its files alone cannot tell the second: Claude Code marks the meta finished as a turn ends on
// background work, and an agent that ends (a TaskStop, the end of the lead) leaves the launch of its background
// commands in its transcript with no end after it. Every surface then showed it at work for hours, "waiting for its
// command". The lead's own process tree tells it: Claude Code runs every command of its sub-agents as a child of its
// own process, writing the output of a background one to <task id>.output; a sub-agent in a worktree of its own runs
// its commands there. Only process metadata is read: the folders processes run in, when they started and the names of
// the files they hold open, never what they print.
//
// A turn is in progress while one of its requests is open, never because its transcript was written lately:
//   - a foreground command it runs: a process of the lead in its folder, started since the call (Claude Code moves the
//     command to the background past its timeout, and its result then comes);
//   - a model request or another tool's call: the transcript's last record asks the model (a message it was given, a
//     tool's result, a block of an answer not yet ended) or calls a tool, within Claude Code's own timeout of an API
//     request. Past it, the request failed or the agent was stopped.
//
// A Monitor holds no output file (its shell and its waits hold only sockets): it is alive until the timeout its launch
// gave, a persistent one while the lead runs. Without the lead's process (another computer, a platform whose table is
// not read, a run the process tree did not find) there is no process evidence, and the files' own rules apply.

const (
	// The lead's processes looked at for a sub-agent's work: a build spawning hundreds of workers is not walked further.
	maxEvidenceProcs = 256
	// Claude Code's foreground command timeouts (2 min by default, 10 at most), which BASH_DEFAULT_TIMEOUT_MS and
	// BASH_MAX_TIMEOUT_MS change. Past it Claude Code moves the command to the background and answers its call.
	foregroundCallDefault = 2 * time.Minute
	foregroundCallMax     = 10 * time.Minute
	// Claude Code's timeout of an API request (API_TIMEOUT_MS changes it): a model request open longer has failed.
	apiRequestTimeout = 10 * time.Minute
	// The time a call's or a launch's record and its process take to show, and a Monitor's last report to land.
	evidenceSlack = time.Minute
	// How long every file a follow holds was left unchanged before it is called dead (#3095): a writer outside the lead's
	// processes, which cannot be seen, is given that long to write again.
	deadFollowQuiet = SubagentQuietAfter
	// How deep a follow's processes are looked for under its command's shell.
	maxFollowDepth = 16
)

// The processes a follow is made of (#3095): the follow itself, the filters a pipe gives its lines to and the shells
// that run them, by the kernel's short name. Any other process in the command is work.
var followNames = map[string]bool{"tail": true}

var followHelperNames = map[string]bool{
	"grep": true, "egrep": true, "fgrep": true, "head": true, "sed": true, "awk": true, "cut": true, "tr": true,
	"sh": true, "bash": true, "zsh": true, "dash": true,
}

// envMs is a duration in milliseconds an environment variable sets, def when it is absent or not a number.
func envMs(name string, def time.Duration) int64 {
	v, err := strconv.ParseInt(strings.TrimSpace(os.Getenv(name)), 10, 64)
	if err != nil || v <= 0 {
		return def.Milliseconds()
	}
	return v
}

// workEvidence is what the lead's process tree shows at one moment, read when first needed and once per process.
type workEvidence struct {
	now       int64
	table     *proctree.Table
	lead      int32
	loaded    bool
	procs     []*proctree.Proc
	leadCwd   string
	cwd       func(pid int32) string
	openFiles func(pid int32) []string
	// modTime: a file's last change in Unix milliseconds, false when it cannot be read; nil reads none, so that no
	// follow is called dead (#3095).
	modTime  func(path string) (int64, bool)
	cwds     map[int32]string
	files    map[int32][]string
	resolved map[string]string
	// shared: the folders more than one listed sub-agent works in, which prove nothing of either.
	shared map[string]bool
}

// makeWorkEvidence takes the lead's process tree: nil when it cannot be read, so that nothing is taken for proof.
func makeWorkEvidence(now int64, table *proctree.Table, lead int32, leadStartMs int64, cwd func(int32) string, openFiles func(int32) []string) *workEvidence {
	if !evidenceSupported || table == nil || lead <= 0 || cwd == nil || openFiles == nil {
		return nil
	}
	if table.Get(lead) == nil || (leadStartMs != 0 && !table.Same(lead, leadStartMs)) {
		return nil
	}
	return &workEvidence{
		now: now, table: table, lead: lead, cwd: cwd, openFiles: openFiles, modTime: fileModTime,
		cwds: map[int32]string{}, files: map[int32][]string{}, resolved: map[string]string{}, shared: map[string]bool{},
	}
}

// fileModTime is a file's last change, read from its metadata only.
func fileModTime(path string) (int64, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return 0, false
	}
	return info.ModTime().UnixMilli(), true
}

// load walks the lead's processes the first time a sub-agent needs them: none does when every one finished cleanly.
// The commands that only follow files nobody writes any more are left out (deadFollows): they are no work.
func (e *workEvidence) load() {
	if e.loaded {
		return
	}
	e.loaded = true
	e.procs = e.table.Descendants(e.lead)
	whole := len(e.procs) <= maxEvidenceProcs
	if !whole {
		e.procs = e.procs[:maxEvidenceProcs]
	}
	e.leadCwd = e.folder(e.cwd(e.lead))
	if !whole {
		return
	}
	if dead := e.deadFollows(); len(dead) > 0 {
		e.procs = slices.DeleteFunc(e.procs, func(p *proctree.Proc) bool { return dead[p.Pid] })
	}
}

// A wait that cannot end (#3095). A sub-agent waited for its tests with `tail -f run.output | grep -m 1 done`; the run
// ended without the line, the log never grew again, and the follow never exits: its process wrote the task's output
// and the sub-agent read "waiting for its command" for 22 hours, at work for every surface and in the agents' budget.
// A command is such a follow, on evidence, when every process of it (the lead's child that runs it and everything
// under that) is a follow (tail) or a filter or shell around it, at least one follows, and every file they hold is held
// by no other process of the lead and unchanged for deadFollowQuiet. A writer of the lead (the tests, `molten ci run`)
// holds its file however quiet it is, so a long run keeps counting; a file whose change cannot be read, a process whose
// files cannot be read, or a tree cut at maxEvidenceProcs leaves the command alive. Nothing is stopped: it is only no
// longer counted as work.
func (e *workEvidence) deadFollows() map[int32]bool {
	if e.modTime == nil {
		return nil
	}
	commands := map[int32][]*proctree.Proc{}
	for _, p := range e.procs {
		if root := e.commandRoot(p); root > 0 {
			commands[root] = append(commands[root], p)
		}
	}
	held := map[string]map[int32]bool{}
	heldBy := func(path string) map[int32]bool {
		if h, ok := held[path]; ok {
			return h
		}
		h := map[int32]bool{}
		for _, p := range e.procs {
			if slices.Contains(e.filesOf(p.Pid), path) {
				h[p.Pid] = true
			}
		}
		held[path] = h
		return h
	}
	var dead map[int32]bool
	for _, procs := range commands {
		if !e.followOnly(procs, heldBy) {
			continue
		}
		if dead == nil {
			dead = map[int32]bool{}
		}
		for _, p := range procs {
			dead[p.Pid] = true
		}
	}
	return dead
}

// commandRoot is the lead's child a process runs under: the command's own shell, 0 when the chain is not the lead's.
func (e *workEvidence) commandRoot(p *proctree.Proc) int32 {
	for depth := 0; p != nil && depth < maxFollowDepth; depth++ {
		if p.Ppid == e.lead {
			return p.Pid
		}
		p = e.table.Get(p.Ppid)
	}
	return 0
}

// followOnly tells whether a command's processes only follow files nobody writes any more (deadFollows).
func (e *workEvidence) followOnly(procs []*proctree.Proc, heldBy func(string) map[int32]bool) bool {
	in := make(map[int32]bool, len(procs))
	follows := false
	for _, p := range procs {
		if !followNames[p.Name] && !followHelperNames[p.Name] {
			return false
		}
		follows = follows || followNames[p.Name]
		in[p.Pid] = true
	}
	if !follows {
		return false
	}
	for _, p := range procs {
		files := e.filesOf(p.Pid)
		if followNames[p.Name] && len(e.followedFiles(files)) == 0 {
			return false
		}
		for _, f := range e.followedFiles(files) {
			changed, ok := e.modTime(f)
			if !ok || e.now-changed < deadFollowQuiet.Milliseconds() {
				return false
			}
			for pid := range heldBy(f) {
				if !in[pid] {
					return false
				}
			}
		}
	}
	return true
}

// followedFiles are the files a process holds, its terminal and the system's devices left out.
func (e *workEvidence) followedFiles(files []string) []string {
	var rtn []string
	for _, f := range files {
		if f == "" || !filepath.IsAbs(f) || strings.HasPrefix(f, "/dev/") {
			continue
		}
		rtn = append(rtn, f)
	}
	return rtn
}

// folder is an absolute folder, cleaned and with its symbolic links resolved (/tmp is /private/tmp on macOS): a
// process's folder comes resolved from the system, a sub-agent's as Claude Code wrote it.
func (e *workEvidence) folder(path string) string {
	if path == "" || !filepath.IsAbs(path) {
		return ""
	}
	path = filepath.Clean(path)
	if r, ok := e.resolved[path]; ok {
		return r
	}
	r := path
	if real, err := filepath.EvalSymlinks(path); err == nil {
		r = real
	}
	e.resolved[path] = r
	return r
}

func within(path string, folder string) bool {
	return path == folder || strings.HasPrefix(path, folder+string(filepath.Separator))
}

func (e *workEvidence) cwdOf(pid int32) string {
	if c, ok := e.cwds[pid]; ok {
		return c
	}
	c := e.folder(e.cwd(pid))
	e.cwds[pid] = c
	return c
}

func (e *workEvidence) filesOf(pid int32) []string {
	if f, ok := e.files[pid]; ok {
		return f
	}
	f := e.openFiles(pid)
	e.files[pid] = f
	return f
}

// shareFolders notes the folders several listed sub-agents work in (a reviewer in the ticket agent's worktree).
func (e *workEvidence) shareFolders(folders []string) {
	seen := map[string]bool{}
	for _, f := range folders {
		f = e.folder(f)
		if f == "" {
			continue
		}
		if seen[f] {
			e.shared[f] = true
		}
		seen[f] = true
	}
}

// ownFolder is a sub-agent's folder when it is its own: a worktree apart from the lead's folder (often inside it), in
// which no process of the lead's runs unless the sub-agent started it, and that no other listed sub-agent works in.
func (e *workEvidence) ownFolder(folder string) string {
	e.load()
	folder = e.folder(folder)
	if folder == "" || e.leadCwd == "" || within(e.leadCwd, folder) || e.shared[folder] {
		return ""
	}
	return folder
}

// processIn tells whether a process of the lead, started at or after since (0: whenever), runs in folder.
func (e *workEvidence) processIn(folder string, since int64) bool {
	if folder == "" {
		return false
	}
	e.load()
	for _, p := range e.procs {
		if since > 0 && p.StartMs > 0 && p.StartMs < since-evidenceSlack.Milliseconds() {
			continue
		}
		if c := e.cwdOf(p.Pid); c != "" && within(c, folder) {
			return true
		}
	}
	return false
}

// outputsAlive tells whether a process of the lead still writes the output of one of the background commands.
func (e *workEvidence) outputsAlive(taskIds []string) bool {
	if len(taskIds) == 0 {
		return false
	}
	e.load()
	names := make(map[string]bool, len(taskIds))
	for _, id := range taskIds {
		names[id+".output"] = true
	}
	for _, p := range e.procs {
		for _, f := range e.filesOf(p.Pid) {
			if names[filepath.Base(f)] {
				return true
			}
		}
	}
	return false
}

// monitorAlive tells whether a Monitor still watches: until the timeout its launch gave, a persistent one (or one whose
// launch gave neither its time nor its timeout) while the lead runs.
func monitorAlive(t backgroundTask, now int64) bool {
	if t.persistent || t.job.Since <= 0 || t.timeoutMs <= 0 {
		return true
	}
	return now <= t.job.Since+t.timeoutMs+evidenceSlack.Milliseconds()
}

// workAlive tells whether background work of the sub-agent's own is alive: a command still writing its output, a
// Monitor within its timeout, or a process in its own folder while it has work pending.
func (e *workEvidence) workAlive(tasks []backgroundTask, folder string) bool {
	if len(tasks) == 0 {
		return false
	}
	var outputs []string
	for _, t := range tasks {
		if t.monitor {
			if monitorAlive(t, e.now) {
				return true
			}
			continue
		}
		outputs = append(outputs, t.id)
	}
	return e.outputsAlive(outputs) || e.processIn(e.ownFolder(folder), 0)
}

// pendingCall is a sub-agent's last tool call when nothing answered it.
type pendingCall struct {
	open bool
	// foreground: a command it runs in the foreground (Bash without run_in_background).
	foreground bool
	at         int64
	timeoutMs  int64
}

// foregroundBound is how long Claude Code lets a foreground command run before it answers its call.
func (c pendingCall) foregroundBound() int64 {
	timeout := c.timeoutMs
	if timeout <= 0 {
		timeout = envMs("BASH_DEFAULT_TIMEOUT_MS", foregroundCallDefault)
	}
	return min(timeout, envMs("BASH_MAX_TIMEOUT_MS", foregroundCallMax))
}

// turnBlock is a block of a record's content, as far as a turn's start and an open request need it.
type turnBlock struct {
	Type      string `json:"type"`
	Id        string `json:"id"`
	Name      string `json:"name"`
	ToolUseId string `json:"tool_use_id"`
	Input     struct {
		Background bool  `json:"run_in_background"`
		Timeout    int64 `json:"timeout"`
	} `json:"input"`
}

type turnRecord struct {
	Type    string `json:"type"`
	Message struct {
		StopReason string          `json:"stop_reason"`
		Content    json.RawMessage `json:"content"`
	} `json:"message"`
}

// turnFacts is what a sub-agent's latest records say of its turn.
type turnFacts struct {
	// start: when its latest turn began, 0 when the records read hold no beginning.
	start int64
	// earliest: the first time among the records read, the floor of a turn that began before them.
	earliest int64
	// pending: its last tool call when nothing answered it.
	pending pendingCall
	// asking: since when its last record waits for the model (a message, a tool's result, an answer not yet ended), 0
	// when it does not.
	asking int64
}

// claudeTurnFacts reads a sub-agent's latest records. A turn begins with a message it is given: its task, a SendMessage
// that resumes it, the notification that its own background work ended; Claude Code writes each as a user record whose
// content is text, the results of its tools as user records made of tool_result blocks. An answer that ends the turn
// carries its stop reason (end_turn).
func claudeTurnFacts(lines [][]byte) turnFacts {
	var facts turnFacts
	calls := map[string]pendingCall{}
	last := ""
	for _, line := range lines {
		var rec turnRecord
		if len(line) == 0 || json.Unmarshal(line, &rec) != nil {
			continue
		}
		at := recordStampMs(line)
		if at > 0 && (facts.earliest == 0 || at < facts.earliest) {
			facts.earliest = at
		}
		if rec.Type != "user" && rec.Type != "assistant" {
			continue
		}
		content := bytes.TrimSpace(rec.Message.Content)
		if len(content) > 0 && content[0] == '"' {
			if rec.Type == "user" {
				facts.start, facts.asking, last = max(facts.start, at), at, ""
			}
			continue
		}
		var blocks []turnBlock
		if len(content) == 0 || json.Unmarshal(content, &blocks) != nil {
			continue
		}
		text, results, uses := false, false, false
		for _, b := range blocks {
			switch b.Type {
			case "text":
				text = true
			case "tool_result":
				results = true
				delete(calls, b.ToolUseId)
			case "tool_use":
				if b.Id == "" || len(calls) >= maxPendingCommand {
					continue
				}
				uses = true
				calls[b.Id] = pendingCall{open: true, foreground: b.Name == "Bash" && !b.Input.Background, at: at, timeoutMs: b.Input.Timeout}
				last = b.Id
			}
		}
		switch {
		case rec.Type == "user":
			if text && !results {
				facts.start = max(facts.start, at)
			}
			facts.asking, last = at, ""
		case uses:
			facts.asking = 0
		case rec.Message.StopReason == "" || rec.Message.StopReason == "tool_use":
			facts.asking, last = at, ""
		default:
			facts.asking, last = 0, ""
		}
	}
	if last != "" {
		facts.pending = calls[last]
	}
	return facts
}

// turnOpen tells whether the sub-agent's turn has a request open now: a foreground command whose process runs (in its
// own folder, else in its records' folder since the call, within the command's timeout), another tool's call or a model
// request within Claude Code's timeout of an API request.
func (e *workEvidence) turnOpen(turn turnFacts, folder string) bool {
	apiBound := envMs("API_TIMEOUT_MS", apiRequestTimeout)
	if p := turn.pending; p.open {
		if !p.foreground {
			return p.at > 0 && e.now-p.at <= apiBound
		}
		if p.at > 0 && e.now-p.at <= evidenceSlack.Milliseconds() {
			return true
		}
		if own := e.ownFolder(folder); own != "" {
			return e.processIn(own, p.at)
		}
		e.load()
		return p.at > 0 && e.now-p.at <= p.foregroundBound()+evidenceSlack.Milliseconds() && e.processIn(e.folder(folder), p.at)
	}
	return turn.asking > 0 && e.now-turn.asking <= apiBound
}

// A sub-agent the lead saw end (#2783, #2886): its TaskStop's result, or a task notification that it was killed, that
// it failed, or that it completed (not one that says it waits on its own background work). TaskStop and Esc leave its
// meta unfinished and its transcript where it stood; a completed agent whose last command never reported its end (a
// PreToolUse with no PostToolUse, a background launch with no notification in its own transcript) leaves that command
// pending in its files for good. Its own files cannot tell either end: the lead's transcript does, and it is the same
// evidence Claude Code's own task list goes by.
var leadStops = struct {
	lock    sync.Mutex
	entries map[string]leadStopsEntry
}{entries: map[string]leadStopsEntry{}}

type leadStopsEntry struct {
	size int64
	mod  int64
	// read: the bytes of the transcript already read, up to the end of its last whole line.
	read  int64
	stops map[string]leadEnd
	// failed: when each of the lead's calls that failed did, by call id (failedCallsOf).
	failed map[string]int64
}

// leadEnd is the latest end the lead saw of a sub-agent, in Unix milliseconds. stopped: it was stopped (the lead's
// TaskStop, or a notification that it was killed, stopped or cancelled), it did not complete or fail (#3169).
type leadEnd struct {
	at      int64
	stopped bool
}

const (
	// The first read of a lead's transcript goes back this far; the next ones read only what was appended.
	maxLeadStopsRead  = 64 * 1024 * 1024
	maxLeadStopsCache = 64
	// The ends kept per lead: the newest, a long lead session having started hundreds of agents.
	maxLeadEnds = 256
)

// claudeLeadStops reads, at most once per version of the lead's transcript, the sub-agents it says ended, by agent id. An
// end read before stays known while the transcript grows (#2886), and the first read goes back over the whole of it
// (#3169): a busy lead writes megabytes in an hour, so after a restart of MoltenTerm the stop of an agent lay before any
// last part read, and the agent read as quiet for good.
func claudeLeadStops(sessionPath string) map[string]leadEnd {
	return readLeadEnds(sessionPath).stops
}

func readLeadEnds(sessionPath string) leadStopsEntry {
	info, err := os.Stat(sessionPath)
	if err != nil || !info.Mode().IsRegular() {
		return leadStopsEntry{}
	}
	leadStops.lock.Lock()
	entry, ok := leadStops.entries[sessionPath]
	leadStops.lock.Unlock()
	if ok && entry.size == info.Size() && entry.mod == info.ModTime().UnixNano() {
		return entry
	}
	grew := ok && info.Size() >= entry.size
	from := int64(0)
	if grew {
		from = entry.read
	}
	records, read, err := leadEndRecords(sessionPath, from)
	if err != nil {
		return leadStopsEntry{}
	}
	ends, reopened := leadStopsOf(records)
	failed := failedCallsOf(records)
	if grew {
		ends = mergeLeadEnds(entry.stops, ends, reopened)
		failed = mergeFailedCalls(entry.failed, failed)
	}
	trimOldest(failed, maxLeadEnds, func(at int64) int64 { return at })
	leadStops.lock.Lock()
	defer leadStops.lock.Unlock()
	if len(leadStops.entries) >= maxLeadStopsCache {
		leadStops.entries = map[string]leadStopsEntry{}
	}
	entry = leadStopsEntry{size: info.Size(), mod: info.ModTime().UnixNano(), read: read, stops: ends, failed: failed}
	leadStops.entries[sessionPath] = entry
	return entry
}

// failedCallsOf reads when the lead's calls that failed did. The call that started a foreground sub-agent is answered with
// an error when the turn is interrupted (Escape, #3203): that sub-agent is over, although nothing else says it. The call of
// one in the background was answered as it was launched, without an error, and an interruption leaves it running.
func failedCallsOf(records []byte) map[string]int64 {
	failed := map[string]int64{}
	for _, line := range splitLines(records) {
		var rec turnRecord
		var blocks []struct {
			Type      string `json:"type"`
			ToolUseId string `json:"tool_use_id"`
			IsError   bool   `json:"is_error"`
		}
		if !bytes.Contains(line, failedMarker) || json.Unmarshal(line, &rec) != nil || rec.Type != "user" || json.Unmarshal(rec.Message.Content, &blocks) != nil {
			continue
		}
		for _, b := range blocks {
			if b.Type == "tool_result" && b.IsError && b.ToolUseId != "" {
				failed[b.ToolUseId] = recordStampMs(line)
			}
		}
	}
	return failed
}

func mergeFailedCalls(old map[string]int64, failed map[string]int64) map[string]int64 {
	rtn := make(map[string]int64, len(old)+len(failed))
	maps.Copy(rtn, old)
	maps.Copy(rtn, failed)
	return rtn
}

// noteFailedCalls marks the sub-agents whose call failed during or after their current turn.
func noteFailedCalls(ids []SubagentIdentity, failed map[string]int64) {
	for i := range ids {
		if at := failed[ids[i].CallId]; at > 0 && at >= ids[i].TurnStart {
			ids[i].CallFailed = at
		}
	}
}

// leadEndRecords reads the lead's transcript from an offset and keeps the records that may tell an end. next is where the
// following read starts: a last line still being written is read again whole then.
func leadEndRecords(path string, from int64) (records []byte, next int64, err error) {
	f, err := openTranscript(path)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	from = max(from, info.Size()-maxLeadStopsRead)
	if _, err := f.Seek(from, io.SeekStart); err != nil {
		return nil, 0, err
	}
	reader := bufio.NewReaderSize(f, 256*1024)
	next = from
	for {
		line, err := reader.ReadBytes('\n')
		if bytes.Contains(line, stopMarker) || bytes.Contains(line, notificationMarker) || bytes.Contains(line, failedMarker) {
			records = append(records, line...)
		}
		if err == io.EOF {
			return records, next, nil
		}
		if err != nil {
			return nil, 0, err
		}
		next += int64(len(line))
	}
}

// leadEndStatus tells whether a task notification's status ends the agent it names, and whether that end is a stop.
func leadEndStatus(status string) (ends bool, stopped bool) {
	switch status {
	case "completed", "failed", "error":
		return true, false
	case "killed", "stopped", "cancelled", "canceled":
		return true, true
	}
	return false, false
}

// leadStopsOf reads the ends some records of the lead's transcript tell, in order: ends, by agent id; reopened, the
// agents whose latest notification there says they wait on their own background work, which ends nothing before it.
func leadStopsOf(records []byte) (map[string]leadEnd, map[string]int64) {
	ends, reopened := map[string]leadEnd{}, map[string]int64{}
	for _, line := range splitLines(records) {
		hasStop, hasNotification := bytes.Contains(line, stopMarker), bytes.Contains(line, notificationMarker)
		if !hasStop && !hasNotification {
			continue
		}
		at := recordStampMs(line)
		end := func(id string, stopped bool) {
			delete(reopened, id)
			ends[id] = laterEnd(ends[id], leadEnd{at: at, stopped: stopped})
		}
		if hasStop {
			for _, m := range backgroundStopRegex.FindAllSubmatch(line, -1) {
				end(string(m[1]), true)
			}
		}
		if !hasNotification {
			continue
		}
		notes, _ := taskNotifications(string(line))
		for _, n := range notes {
			id, status := n[0], n[1]
			if status == notificationWaitingStatus {
				if at >= ends[id].at {
					delete(ends, id)
					reopened[id] = at
				}
				continue
			}
			if ended, stopped := leadEndStatus(status); ended {
				end(id, stopped)
			}
		}
	}
	trimLeadEnds(ends)
	return ends, reopened
}

func laterEnd(a leadEnd, b leadEnd) leadEnd {
	if b.at >= a.at {
		return b
	}
	return a
}

// mergeLeadEnds keeps the ends read before (old) that the newer part read does not reopen, with those it tells.
func mergeLeadEnds(old map[string]leadEnd, ends map[string]leadEnd, reopened map[string]int64) map[string]leadEnd {
	rtn := make(map[string]leadEnd, len(old)+len(ends))
	for id, end := range old {
		if r, ok := reopened[id]; ok && r >= end.at {
			continue
		}
		rtn[id] = end
	}
	for id, end := range ends {
		rtn[id] = laterEnd(rtn[id], end)
	}
	trimLeadEnds(rtn)
	return rtn
}

// trimLeadEnds drops the oldest ends past maxLeadEnds.
func trimLeadEnds(ends map[string]leadEnd) {
	trimOldest(ends, maxLeadEnds, func(end leadEnd) int64 { return end.at })
}

// trimOldest drops the oldest entries past limit, by the time at gives.
func trimOldest[T any](entries map[string]T, limit int, at func(T) int64) {
	for len(entries) > limit {
		oldest, first := "", true
		for id, e := range entries {
			if first || at(e) < at(entries[oldest]) || (at(e) == at(entries[oldest]) && id < oldest) {
				oldest, first = id, false
			}
		}
		delete(entries, oldest)
	}
}

// applyLeadStops ends the sub-agents the lead saw end during or after their current turn, and marks those it saw
// stopped. One its files say finished is stopped only by a later stop: its turn had ended on background work of its own,
// and TaskStop answers a success for what still runs only.
func applyLeadStops(ids []SubagentIdentity, stops map[string]leadEnd) {
	for i := range ids {
		id := &ids[i]
		end, ok := stops[id.AgentId]
		if !ok || (end.at > 0 && end.at < id.TurnStart) || (id.Finished && (!end.stopped || end.at <= id.Ended)) {
			continue
		}
		id.Finished, id.Ended, id.Waiting, id.Jobs = true, end.at, false, nil
		id.Stopped = end.stopped
		if id.Evidence {
			id.EvidenceState = SubagentDone
		}
	}
}

// evidenceState is a Claude Code sub-agent's state on evidence alone (#2783), with its jobs: finished, and done unless
// background work of its own is alive; else at work while its turn has a request open or its background work is alive,
// and quiet without any of those.
func evidenceState(id *SubagentIdentity, turn turnFacts, tasks []backgroundTask, e *workEvidence) {
	id.Evidence = true
	var jobs []molten.BackgroundJob
	for _, t := range tasks {
		if len(jobs) < maxBackgroundJobs {
			jobs = append(jobs, t.job)
		}
	}
	alive := e.workAlive(tasks, id.evidenceFolder)
	id.Jobs, id.Waiting = nil, false
	if alive {
		id.Jobs = jobs
	}
	if id.Finished {
		if !alive {
			id.EvidenceState = SubagentDone
			return
		}
		id.Finished, id.Ended, id.Waiting = false, 0, true
		id.EvidenceState = SubagentRunning
		return
	}
	if e.turnOpen(turn, id.evidenceFolder) || e.processIn(e.ownFolder(id.evidenceFolder), 0) {
		id.EvidenceState = SubagentRunning
		return
	}
	if alive {
		id.Waiting = true
		id.EvidenceState = SubagentRunning
		return
	}
	id.EvidenceState = SubagentQuiet
}
