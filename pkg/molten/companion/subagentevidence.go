// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"strings"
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
// its commands there. Only process metadata is read: the folders processes run in and the names of the files they
// hold open, never what they print.
//
// Without the lead's process (another computer, a platform whose table is not read, a run the process tree did not
// find) there is no evidence either way, and the files' own rules apply as before.

const (
	// The lead's processes looked at for a sub-agent's work: a build spawning hundreds of workers is not walked further.
	maxEvidenceProcs = 256
	// A turn in progress writes its transcript at each step; one silent this long, with no process of its own, has no
	// evidence that it works. A model's longest single answer stays well within it.
	SubagentTurnSilence = 10 * time.Minute
	// Claude Code moves a foreground command to the background past its timeout (2 min by default, 10 at most): an
	// unanswered foreground command older than its timeout and this margin is a call nobody answers any more.
	foregroundCallMargin  = time.Minute
	foregroundCallDefault = 2 * time.Minute
	foregroundCallMax     = 10 * time.Minute
)

// workEvidence is what the lead's process tree shows at one moment, read lazily and once per process.
type workEvidence struct {
	now       int64
	procs     []*proctree.Proc
	leadCwd   string
	cwd       func(pid int32) string
	openFiles func(pid int32) []string
	cwds      map[int32]string
	files     map[int32][]string
}

// makeWorkEvidence reads the lead's process tree: nil when it cannot be read, so that nothing is taken for proof.
func makeWorkEvidence(now int64, table *proctree.Table, lead int32, leadStartMs int64, cwd func(int32) string, openFiles func(int32) []string) *workEvidence {
	if !evidenceSupported || table == nil || lead <= 0 || cwd == nil || openFiles == nil {
		return nil
	}
	if table.Get(lead) == nil || (leadStartMs != 0 && !table.Same(lead, leadStartMs)) {
		return nil
	}
	procs := table.Descendants(lead)
	if len(procs) > maxEvidenceProcs {
		procs = procs[:maxEvidenceProcs]
	}
	return &workEvidence{
		now: now, procs: procs, leadCwd: cleanFolder(cwd(lead)), cwd: cwd, openFiles: openFiles,
		cwds: map[int32]string{}, files: map[int32][]string{},
	}
}

func cleanFolder(folder string) string {
	if folder == "" || !filepath.IsAbs(folder) {
		return ""
	}
	return filepath.Clean(folder)
}

func within(path string, folder string) bool {
	return path == folder || strings.HasPrefix(path, folder+string(filepath.Separator))
}

func (e *workEvidence) cwdOf(pid int32) string {
	if c, ok := e.cwds[pid]; ok {
		return c
	}
	c := cleanFolder(e.cwd(pid))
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

// ownFolder is a sub-agent's folder when it is its own: a worktree apart from the lead's folder (often inside it), in
// which no process of the lead's runs unless the sub-agent started it. A sub-agent that works in the lead's folder, or
// in a folder that holds it, has none: the lead's own processes (its MCP servers, its shells) run there.
func (e *workEvidence) ownFolder(folder string) string {
	folder = cleanFolder(folder)
	if folder == "" || e.leadCwd == "" || within(e.leadCwd, folder) {
		return ""
	}
	return folder
}

// folderAlive tells whether a process of the lead runs in the sub-agent's own folder (a command it runs, in the
// foreground or not).
func (e *workEvidence) folderAlive(folder string) bool {
	folder = e.ownFolder(folder)
	if folder == "" {
		return false
	}
	for _, p := range e.procs {
		if c := e.cwdOf(p.Pid); c != "" && within(c, folder) {
			return true
		}
	}
	return false
}

// tasksAlive tells whether a process of the lead still writes the output of one of the background tasks.
func (e *workEvidence) tasksAlive(taskIds []string) bool {
	if len(taskIds) == 0 {
		return false
	}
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

// pendingCall is a sub-agent's last tool call when nothing answered it: a command it runs in the foreground.
type pendingCall struct {
	foreground bool
	at         int64
	timeoutMs  int64
}

// callRunning tells whether an unanswered foreground command may still run: Claude Code ends or backgrounds it by its
// timeout.
func (c pendingCall) callRunning(now int64) bool {
	if !c.foreground || c.at <= 0 {
		return false
	}
	timeout := c.timeoutMs
	if timeout <= 0 {
		timeout = foregroundCallDefault.Milliseconds()
	}
	return now-c.at <= min(timeout, foregroundCallMax.Milliseconds())+foregroundCallMargin.Milliseconds()
}

// turnBlock is a block of a record's content, as far as a turn's start and an unanswered command need it.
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

// claudeTurnFacts reads, from a sub-agent's latest records, when its latest turn began and its foreground command
// that nothing answered yet. A turn begins with a message it is given: its task, a SendMessage that resumes it, the
// notification that its own background work ended. Claude Code writes each as a user record whose content is text;
// the results of its tools come as user records too, made of tool_result blocks.
func claudeTurnFacts(lines [][]byte) (int64, pendingCall) {
	var turnStart int64
	calls := map[string]pendingCall{}
	last := ""
	for _, line := range lines {
		rec, ok := claudeTailRecord(line)
		if !ok {
			continue
		}
		at := recordStampMs(line)
		content := bytes.TrimSpace(rec.Message.Content)
		if len(content) > 0 && content[0] == '"' {
			if rec.Type == "user" && at > 0 {
				turnStart = at
			}
			continue
		}
		var blocks []turnBlock
		if len(content) == 0 || json.Unmarshal(content, &blocks) != nil {
			continue
		}
		text, results := false, false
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
				calls[b.Id] = pendingCall{foreground: b.Name == "Bash" && !b.Input.Background, at: at, timeoutMs: b.Input.Timeout}
				last = b.Id
			}
		}
		if rec.Type == "user" && text && !results && at > 0 {
			turnStart = at
		}
	}
	return turnStart, calls[last]
}

// evidenceState is a Claude Code sub-agent's state on evidence alone (#2783), with its jobs: finished, and done unless
// background work of its own is alive; else at work while its turn writes, runs a command or has live background work,
// and quiet without any of those.
func evidenceState(id *SubagentIdentity, facts tailFacts, tasks []backgroundTask, e *workEvidence) {
	id.Evidence = true
	taskIds := make([]string, 0, len(tasks))
	var jobs []molten.BackgroundJob
	for _, t := range tasks {
		taskIds = append(taskIds, t.id)
		if len(jobs) < maxBackgroundJobs {
			jobs = append(jobs, t.job)
		}
	}
	workAlive := len(tasks) > 0 && (e.tasksAlive(taskIds) || e.folderAlive(id.Worktree))
	id.Jobs, id.Waiting = nil, false
	if workAlive {
		id.Jobs = jobs
	}
	if id.Finished {
		if !workAlive {
			id.EvidenceState = SubagentDone
			return
		}
		id.Finished, id.Ended, id.Waiting = false, 0, true
		id.EvidenceState = SubagentRunning
		return
	}
	turnWrites := id.LastWrite > 0 && e.now-id.LastWrite <= SubagentTurnSilence.Milliseconds()
	if turnWrites || facts.pending.callRunning(e.now) || e.folderAlive(id.Worktree) {
		id.EvidenceState = SubagentRunning
		return
	}
	if workAlive {
		id.Waiting = true
		id.EvidenceState = SubagentRunning
		return
	}
	id.EvidenceState = SubagentQuiet
}
