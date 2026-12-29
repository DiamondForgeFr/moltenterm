// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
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
	size  int64
	mod   int64
	stops map[string]int64
}

const (
	maxLeadStopsCache = 64
	// The ends kept per lead: the newest, a long lead session having started hundreds of agents.
	maxLeadEnds = 256
)

// claudeLeadStops reads, at most once per version of the lead's transcript, the sub-agents its last part says ended,
// with when: agent id → Unix milliseconds. An end read before stays known while the transcript grows (#2886): a busy
// lead writes more than the part read in an hour, and the end of an agent that left a command pending would be lost.
func claudeLeadStops(sessionPath string) map[string]int64 {
	info, err := os.Stat(sessionPath)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	leadStops.lock.Lock()
	entry, ok := leadStops.entries[sessionPath]
	leadStops.lock.Unlock()
	if ok && entry.size == info.Size() && entry.mod == info.ModTime().UnixNano() {
		return entry.stops
	}
	tail, err := readFileTail(sessionPath, subagentBackgroundTail)
	if err != nil {
		return nil
	}
	ends, reopened := leadStopsOf(tail)
	if ok && info.Size() >= entry.size {
		ends = mergeLeadEnds(entry.stops, ends, reopened)
	}
	leadStops.lock.Lock()
	defer leadStops.lock.Unlock()
	if len(leadStops.entries) >= maxLeadStopsCache {
		leadStops.entries = map[string]leadStopsEntry{}
	}
	leadStops.entries[sessionPath] = leadStopsEntry{size: info.Size(), mod: info.ModTime().UnixNano(), stops: ends}
	return ends
}

// leadEndStatus tells whether a task notification's status ends the agent it names.
func leadEndStatus(status string) bool {
	switch status {
	case "completed", "failed", "error", "killed", "stopped", "cancelled", "canceled":
		return true
	}
	return false
}

// leadStopsOf reads the ends a part of the lead's transcript tells, in order: ends, agent id → when; reopened, the
// agents whose latest notification there says they wait on their own background work, which ends nothing before it.
func leadStopsOf(tail []byte) (map[string]int64, map[string]int64) {
	ends, reopened := map[string]int64{}, map[string]int64{}
	for _, line := range splitLines(tail) {
		hasStop, hasNotification := bytes.Contains(line, stopMarker), bytes.Contains(line, notificationMarker)
		if !hasStop && !hasNotification {
			continue
		}
		at := recordStampMs(line)
		end := func(id string) {
			delete(reopened, id)
			ends[id] = max(ends[id], at)
		}
		if hasStop {
			for _, m := range backgroundStopRegex.FindAllSubmatch(line, -1) {
				end(string(m[1]))
			}
		}
		if !hasNotification {
			continue
		}
		notes, _ := taskNotifications(string(line))
		for _, n := range notes {
			id, status := n[0], n[1]
			if status == notificationWaitingStatus {
				if at >= ends[id] {
					delete(ends, id)
					reopened[id] = at
				}
				continue
			}
			if leadEndStatus(status) {
				end(id)
			}
		}
	}
	trimLeadEnds(ends)
	return ends, reopened
}

// mergeLeadEnds keeps the ends read before (old) that the newer part read does not reopen, with those it tells.
func mergeLeadEnds(old map[string]int64, ends map[string]int64, reopened map[string]int64) map[string]int64 {
	rtn := make(map[string]int64, len(old)+len(ends))
	for id, at := range old {
		if r, ok := reopened[id]; ok && r >= at {
			continue
		}
		rtn[id] = at
	}
	for id, at := range ends {
		rtn[id] = max(rtn[id], at)
	}
	trimLeadEnds(rtn)
	return rtn
}

// trimLeadEnds drops the oldest ends past maxLeadEnds.
func trimLeadEnds(ends map[string]int64) {
	for len(ends) > maxLeadEnds {
		oldest, first := "", true
		for id, at := range ends {
			if first || at < ends[oldest] || (at == ends[oldest] && id < oldest) {
				oldest, first = id, false
			}
		}
		delete(ends, oldest)
	}
}

// applyLeadStops ends the sub-agents the lead saw end during or after their current turn.
func applyLeadStops(ids []SubagentIdentity, stops map[string]int64) {
	for i := range ids {
		id := &ids[i]
		at, ok := stops[id.AgentId]
		if !ok || id.Finished || (at > 0 && at < id.TurnStart) {
			continue
		}
		id.Finished, id.Ended, id.Waiting, id.Jobs = true, at, false, nil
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
