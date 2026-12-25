// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
)

// hookEvent plays one hook event of the pane's agent through the real handler (agenthook.RunHookEvent) into these states,
// as `molten agent hook` and wavesrv's route do; the companion's requests are left out.
func (h *agentHarness) hookEvent(t *testing.T, block string, agent string, input agenthook.HookInput) {
	t.Helper()
	err := agenthook.RunHookEvent(input, agent, block, func(command string, route string, data any) error {
		if command != agenthook.AgentStateSetCommand {
			return nil
		}
		raw, err := json.Marshal(data)
		if err != nil {
			return err
		}
		var req molten.AgentStateRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			return err
		}
		signal, kind, err := h.states.report(req)
		if signal != nil {
			h.states.notify(block, *signal, kind)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// claudeSession is a synthetic Claude Code transcript in a temporary home.
type claudeSession struct {
	t    *testing.T
	path string
}

func makeClaudeSession(t *testing.T) *claudeSession {
	t.Helper()
	dir := filepath.Join(t.TempDir(), ".claude", "projects", "-work-demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return &claudeSession{t: t, path: filepath.Join(dir, "c0000031-0000-0000-0000-000000003101.jsonl")}
}

func (s *claudeSession) write(lines ...string) {
	s.t.Helper()
	f, err := os.OpenFile(s.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		s.t.Fatal(err)
	}
	defer f.Close()
	for _, line := range lines {
		if _, err := f.WriteString(line + "\n"); err != nil {
			s.t.Fatal(err)
		}
	}
}

func stamp(at time.Time) string {
	return at.UTC().Format("2006-01-02T15:04:05.000Z")
}

func userText(at time.Time, text string) string {
	return fmt.Sprintf(`{"type":"user","message":{"role":"user","content":[{"type":"text","text":%q}]},"uuid":"u-%d","timestamp":%q}`, text, at.UnixNano(), stamp(at))
}

func userPrompt(at time.Time, text string) string {
	return fmt.Sprintf(`{"type":"user","message":{"role":"user","content":%q},"uuid":"p-%d","timestamp":%q}`, text, at.UnixNano(), stamp(at))
}

func rejectedCall(at time.Time) string {
	return fmt.Sprintf(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_demo","is_error":true,"content":"The user doesn't want to proceed with this tool use. The tool use was rejected."}]},"uuid":"r-%d","timestamp":%q}`, at.UnixNano(), stamp(at))
}

func bookKeeping(at time.Time) []string {
	return []string{
		`{"type":"ai-title","aiTitle":"Run the demo tests","sessionId":"c0000031-0000-0000-0000-000000003101"}`,
		`{"type":"last-prompt","lastPrompt":"Run the demo tests","sessionId":"c0000031-0000-0000-0000-000000003101"}`,
		fmt.Sprintf(`{"type":"mode","mode":"default","timestamp":%q}`, stamp(at)),
	}
}

const interruptedForTool = "[Request interrupted by user for tool use]"

// permissionReport plays the waiting report `molten agent permission` sends for a request left to the developer
// (cmd/wsh's permissionWaiting): the first report of the wait, built by the same agenthook.WaitOf. transcript "" plays
// the report of an earlier MoltenTerm, which named none.
func (h *agentHarness) permissionReport(t *testing.T, block string, agentId string, transcript string) {
	t.Helper()
	req := agenthook.AgentStateRequest{BlockId: block, State: agenthook.AgentStateWaiting, Agent: "claude"}
	if transcript != "" || agentId != "" {
		agenthook.WaitOf(&req, agentId, transcript)
		req.Opened = true
	}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	var mreq molten.AgentStateRequest
	if err := json.Unmarshal(raw, &mreq); err != nil {
		t.Fatal(err)
	}
	if _, _, err := h.states.report(mreq); err != nil {
		t.Fatal(err)
	}
}

// lateNotification plays Claude Code's Notification hook for a permission, which comes seconds after the request.
func (h *agentHarness) lateNotification(t *testing.T, s *claudeSession, agentId string) {
	t.Helper()
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
		Message: "Claude needs your permission to use Bash", SessionId: "s1", AgentId: agentId, TranscriptPath: s.path})
}

// claudeAsking: a hooked Claude Code pane whose turn asked for a permission, two seconds ago: `molten agent
// permission` reported the wait, Claude Code's Notification has not come yet, and the call is not in the transcript.
func claudeAsking(t *testing.T) (*agentHarness, *claudeSession) {
	t.Helper()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(5 * time.Second)
	s.write(userPrompt(h.clock, "Run the demo tests"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(3 * time.Second)
	h.permissionReport(t, "b1", "", s.path)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("the permission request waits, got %q", got)
	}
	h.clock = h.clock.Add(2 * time.Second)
	return h, s
}

// The real trial of #3101: Escape 3 s after the request, before Claude Code's Notification, which comes after the
// cancellation. The pane is at rest and stays so; the terminal's own late notification does not bring the wait back.
func TestCancelledInItsFirstSecondsStaysAtRest(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.clock = h.clock.Add(time.Second)
	h.states.input("b1", []byte("\x1b"))
	h.out("b1", interruptedLine)
	h.clock = h.clock.Add(50 * time.Millisecond)
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("cancelled 3 s after the request: at rest, got %q", got)
	}
	h.clock = h.clock.Add(3 * time.Second)
	s.write(bookKeeping(h.clock)...)
	h.lateNotification(t, s, "")
	h.out("b1", "\x1b]9;Claude needs your permission to use Bash\x07")
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the late notification of the cancelled request does not bring the wait back, got %q", got)
	}
	// A new turn and its own request wait as before.
	s.write(userPrompt(h.clock, "Use the short suite"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.permissionReport(t, "b1", "", s.path)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("the next turn's request waits, got %q", got)
	}
}

// A turn that starts by itself after the cancellation (a background job's end, with no UserPromptSubmit) and asks: its
// record in the transcript tells its request from the late one.
func TestARequestOfANewTurnAfterACancellationWaits(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("cancelled: at rest, got %q", got)
	}
	h.clock = h.clock.Add(10 * time.Second)
	s.write(userPrompt(h.clock, "<task-notification><task-id>bdemo1</task-id><status>completed</status></task-notification>"))
	h.lateNotification(t, s, "")
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a new turn's request waits, got %q", got)
	}
}

// An earlier MoltenTerm's permission report names no transcript: the key typed then is kept, and counts once the
// Notification names it, the record's date being the bound.
func TestAKeyBeforeTheTranscriptIsNamedCounts(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "resume", SessionId: "s1", TranscriptPath: s.path})
	s.write(userText(h.clock, interruptedForTool))
	h.clock = h.clock.Add(time.Minute)
	s.write(userPrompt(h.clock, "Run the demo tests"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(time.Second)
	h.permissionReport(t, "b1", "", "")
	h.clock = h.clock.Add(time.Second)
	h.states.input("b1", []byte("\x1b"))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("an earlier turn's interruption is not this request's end, got %q", got)
	}
	s.write(userText(h.clock, interruptedForTool))
	h.settle(2 * time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("with no transcript named the wait stands, got %q", got)
	}
	h.lateNotification(t, s, "")
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("once the transcript is named, the key typed before counts, got %q", got)
	}
}

// A sub-agent's question is a second dialog the main session's interruption may leave open: the pane keeps waiting,
// whether its report comes before the key, or between the transcript's read and its result.
func TestASubagentsDialogKeepsThePaneWaiting(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.lateNotification(t, s, "sub-7")
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a sub-agent's dialog keeps the pane waiting, got %q", got)
	}

	h, s = claudeAsking(t)
	h.permissionReport(t, "b1", "sub-7", s.path)
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a sub-agent's permission keeps the pane waiting, got %q", got)
	}

	h, s = claudeAsking(t)
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	checks := h.states.cancelChecks()
	if len(checks) != 1 {
		t.Fatalf("one check, got %v", checks)
	}
	h.lateNotification(t, s, "sub-7")
	found, end, at := claudeInterruptedAfter(checks[0].path, checks[0].offset, checks[0].since)
	if !found {
		t.Fatal("the record is there")
	}
	h.states.cancelled(checks[0], end, at)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a sub-agent's report between the read and its result keeps the pane waiting, got %q", got)
	}
}

// A hook's report between the read and its result wins, even when it brings the pane back to waiting: the read was
// for the earlier wait.
func TestAReportBetweenTheReadAndItsResultWins(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	checks := h.states.cancelChecks()
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventPostToolUse, SessionId: "s1", TranscriptPath: s.path})
	h.permissionReport(t, "b1", "", s.path)
	found, end, at := claudeInterruptedAfter(checks[0].path, checks[0].offset, checks[0].since)
	if !found {
		t.Fatal("the record is there")
	}
	h.states.cancelled(checks[0], end, at)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("the new wait stands, got %q", got)
	}
}

// #3101: Escape, or "No" picked with its digit, at a permission request. Claude Code writes the interruption and
// runs no hook: the transcript's record ends the wait.
func TestCancelledPermissionRequestSettlesIdle(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"\x1b", "4", "\x03"} {
		h, s := claudeAsking(t)
		h.states.input("b1", []byte(key))
		h.out("b1", interruptedLine)
		h.settle(time.Second)
		if got := h.runState("b1"); got != molten.AgentStateWaiting {
			t.Fatalf("%q: before the transcript says anything the request stands, got %q", key, got)
		}
		h.clock = h.clock.Add(100 * time.Millisecond)
		s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
		h.settle(time.Second)
		if got := h.runState("b1"); got != molten.AgentStateIdle {
			t.Fatalf("%q: the interrupted request leaves the agent at its prompt, got %q", key, got)
		}
		h.settle(time.Minute)
		if got := h.runState("b1"); got != molten.AgentStateIdle {
			t.Fatalf("%q: it stays at rest, got %q", key, got)
		}
		// Its next turn is reported as before.
		h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
		if got := h.runState("b1"); got != molten.AgentStateWorking {
			t.Fatalf("%q: the next turn works, got %q", key, got)
		}
	}
}

// Escape that only leaves the dialog's text field, a digit typed as a word of it: no interruption is written, and
// what Claude Code writes at any time (book-keeping, the file's growth and date) proves nothing.
func TestKeysInAnOpenDialogKeepWaiting(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	for _, key := range []string{"\x1b", "4", "n", "\x1b[B"} {
		h.states.input("b1", []byte(key))
		h.clock = h.clock.Add(200 * time.Millisecond)
		s.write(bookKeeping(h.clock)...)
		h.settle(time.Second)
	}
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a dialog still open keeps waiting, got %q", got)
	}
	// Feedback typed and sent with Enter: Claude Code goes on with it, the answer path of input.
	h.states.input("b1", []byte("try the short suite\r"))
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("Enter answers the dialog as before, got %q", got)
	}
}

// Only a record written after the dialog, and dated after it, counts: an interruption of an earlier turn is already
// in the file, one with an older date was not written for this request.
func TestOnlyALaterInterruptionEndsTheWait(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	earlier := h.clock
	// The second one is dated later than the request (a clock put back since): it was written before, all the same.
	s.write(userPrompt(earlier, "First try"), userText(earlier.Add(time.Second), interruptedForTool), userText(earlier.Add(time.Hour), interruptedForTool))
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "resume", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(time.Minute)
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
		Message: "Claude needs your permission to use Bash", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(time.Second)
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(earlier.Add(2*time.Second), interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("an interruption dated before the request is not its end, got %q", got)
	}
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the request's own interruption ends it, got %q", got)
	}
}

// The transcript is read for a wait only after a key typed in the pane, for a bounded time; a hook that reports in
// between says more than the transcript.
func TestCancelReadsFollowTheKeys(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("nothing is read before a key is typed, got %q", got)
	}

	h, s = claudeAsking(t)
	h.states.input("b1", []byte("\x1b"))
	h.settle(cancelReadWindow + time.Second)
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("the reads stop once the window passed, got %q", got)
	}
	h.states.input("b1", []byte("\x1b"))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("a new key reads it again, got %q", got)
	}

	// "1" allowed the call: its PostToolUse reports working, and the state is the hook's.
	h, s = claudeAsking(t)
	h.states.input("b1", []byte("1"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventPostToolUse, SessionId: "s1", TranscriptPath: s.path})
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a hook's working after the answer stands, got %q", got)
	}
}

// What has no transcript keeps its wait as before: a sub-agent's question (its hook names no main transcript), a
// terminal signal, and Codex, whose rollout is another format.
func TestCancelNeedsAClaudeTranscript(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
		Message: "Claude needs your permission to use Bash", SessionId: "s1", AgentId: "sub1", TranscriptPath: s.path})
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a sub-agent's question names no main transcript, got %q", got)
	}

	c := makeAgentHarness()
	cs := makeClaudeSession(t)
	cs.write(`{"timestamp":"` + stamp(c.clock) + `","type":"session_meta","payload":{"id":"s2"}}`)
	c.out("b1", cmdMark("codex"))
	c.hookEvent(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s2", TranscriptPath: cs.path})
	c.hookEvent(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s2", TranscriptPath: cs.path})
	c.hookEvent(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventPermissionRequest, SessionId: "s2", TranscriptPath: cs.path})
	c.states.input("b1", []byte("\x1b"))
	cs.write(userText(c.clock, interruptedForTool))
	c.settle(time.Second)
	if got := c.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("Codex keeps its wait, got %q", got)
	}
}

func TestTranscriptInterruptedSkipsLongLines(t *testing.T) {
	t.Parallel()
	at := time.Unix(1_000_000, 0)
	interrupted := func(s string) bool {
		found, _, _ := transcriptInterrupted(strings.NewReader(s), at.UnixMilli())
		return found
	}
	long := `{"type":"user","message":{"role":"user","content":"` + strings.Repeat("x", 2*cancelLineMax) + ` [Request interrupted by user]"},"timestamp":"` + stamp(at) + `"}`
	if interrupted(long + "\n") {
		t.Fatal("a line longer than a record of the interruption is skipped")
	}
	if !interrupted(long + "\n" + userText(at, "[Request interrupted by user]")) {
		t.Fatal("the record after a long line, without its newline yet, is read")
	}
	sidechain := strings.Replace(userText(at, interruptedForTool), `"type":"user"`, `"type":"user","isSidechain":true`, 1)
	if interrupted(sidechain + "\n") {
		t.Fatal("a sub-agent's own record is not the main turn's")
	}
	if interrupted(userText(at, "Please write [Request interrupted by user] in the docs") + "\n") {
		t.Fatal("words that only quote it are no interruption")
	}
	// Where the record ends is where a late report's turn is looked for from.
	first := userPrompt(at, "Run it") + "\n"
	record := userText(at, interruptedForTool) + "\n"
	if found, end, _ := transcriptInterrupted(strings.NewReader(first+record+userPrompt(at, "Next")+"\n"), at.UnixMilli()); !found || end != int64(len(first+record)) {
		t.Fatalf("found %v, ends at %d, want %d", found, end, len(first+record))
	}
}

// The reads are bounded and never stall: a file shorter than the size kept at the wait's start is another file, what
// lies past 4 MiB is not read, and a FIFO in a transcript's place is never opened.
func TestCancelReadsAreBounded(t *testing.T) {
	t.Parallel()
	s := makeClaudeSession(t)
	at := time.Unix(1_000_000, 0)
	s.write(userText(at, interruptedForTool))
	if found, _, _ := claudeInterruptedAfter(s.path, 1<<20, at.UnixMilli()); found {
		t.Fatal("a file shorter than the size kept at the wait's start is not read")
	}
	if found, _, _ := claudeInterruptedAfter(s.path, 0, at.UnixMilli()); !found {
		t.Fatal("the same file from its start holds the record")
	}
	// The file holds no turn record past its first line: only its being shorter than the end read can make it a turn.
	quiet := makeClaudeSession(t)
	quiet.write(bookKeeping(at)...)
	if claudeTurnAfter(quiet.path, 0) {
		t.Fatal("book-keeping records are no turn")
	}
	if !claudeTurnAfter(quiet.path, 1<<20) {
		t.Fatal("a file shorter than the cancellation's end is another file: a turn is taken to have started")
	}

	big := makeClaudeSession(t)
	filler := `{"type":"progress","data":"` + strings.Repeat("y", 1000) + `"}`
	lines := make([]string, cancelReadMax/len(filler)+2)
	for i := range lines {
		lines[i] = filler
	}
	big.write(lines...)
	big.write(userText(at, interruptedForTool))
	if found, _, _ := claudeInterruptedAfter(big.path, 0, at.UnixMilli()); found {
		t.Fatal("a record past 4 MiB of the wait's start is not read")
	}
	// Filler alone, past 4 MiB and with no turn record: only the bound can make it a turn.
	fill := makeClaudeSession(t)
	fill.write(lines...)
	line := int64(len(filler) + 1)
	within := (int64(len(lines)) - cancelReadMax/line) * line
	if claudeTurnAfter(fill.path, within) {
		t.Fatal("filler within 4 MiB of the end read is no turn")
	}
	if !claudeTurnAfter(fill.path, 0) {
		t.Fatal("past 4 MiB, a turn is taken to have started: a wait is never dropped on a doubt")
	}
}

// animate draws an animated welcome screen for dur: a frame every 100 ms, with the settle ticker running.
func (h *agentHarness) animate(t *testing.T, dur time.Duration, want string) {
	t.Helper()
	for elapsed := time.Duration(0); elapsed < dur; elapsed += 100 * time.Millisecond {
		h.out("b1", spinnerFrame)
		h.clock = h.clock.Add(100 * time.Millisecond)
		if elapsed%time.Second == 0 {
			h.states.settleActivity()
			h.states.settleCancelled()
		}
		if got := h.runState("b1"); got != want {
			t.Fatalf("after %v of the welcome screen: %q, want %q", elapsed, got, want)
		}
	}
}

// #3101: a Claude Code that just started draws its first screen before its SessionStart hook runs. That output was
// taken for work, and the start kept the guess as if a hook had said it: working until the idle reminder a minute
// later. The start shows idle at once now.
func TestLaunchOutputBeforeSessionStartSettlesAtPrompt(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude")+"Welcome to Claude Code")
	h.stream("b1", 100*time.Millisecond, 3*time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("the launch's output reads as work before any hook, got %q", got)
	}
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the start of a session with no turn yet is at rest at once, got %q", got)
	}
	h.animate(t, 2*time.Minute, molten.AgentStateIdle)

	// A turn that really starts is the hooks', and quiet output does not end it.
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a hook's working is not ended by quiet output, got %q", got)
	}
}

// The second real trial of #3101: the welcome screen is animated ("/snow to turn off") and never goes quiet. A
// session with no turn since its start is at rest all along; once a turn was reported, #2871 stands: a turn that a
// background job's end starts, with no UserPromptSubmit, shows working from its output.
func TestAnimatedWelcomeScreenIsNoTurn(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	h.animate(t, 2*time.Minute, molten.AgentStateIdle)

	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.animate(t, 10*time.Second, molten.AgentStateWorking)
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventStop, SessionId: "s1", TranscriptPath: s.path})
	if got := h.runState("b1"); got != molten.AgentStateDone {
		t.Fatalf("the turn's end is done, got %q", got)
	}
	h.settle(time.Minute)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain+time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a turn on a background job's end shows from its output once a turn was reported (#2871), got %q", got)
	}

	// /clear starts the session again: no turn since, the animation is no turn either.
	h.settle(time.Minute)
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "clear", SessionId: "s2", TranscriptPath: s.path})
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("after /clear: at rest, got %q", got)
	}
	h.animate(t, time.Minute, molten.AgentStateIdle)
}

// `claude "a prompt"` and `--continue`: the first prompt's UserPromptSubmit comes after the start, or before it.
// Both orders work.
func TestAFirstPromptInEitherOrderWorks(t *testing.T) {
	t.Parallel()
	for _, promptFirst := range []bool{false, true} {
		h := makeAgentHarness()
		s := makeClaudeSession(t)
		h.out("b1", cmdMark("claude")+"Welcome to Claude Code")
		h.stream("b1", 100*time.Millisecond, 3*time.Second)
		start := agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path}
		prompt := agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path}
		if promptFirst {
			h.hookEvent(t, "b1", "claude", prompt)
			h.hookEvent(t, "b1", "claude", start)
		} else {
			h.hookEvent(t, "b1", "claude", start)
			h.hookEvent(t, "b1", "claude", prompt)
		}
		h.settle(time.Minute)
		if got := h.runState("b1"); got != molten.AgentStateWorking {
			t.Fatalf("prompt first %v: the first turn works, got %q", promptFirst, got)
		}
	}
}

// A start that comes in the middle of a hook's turn (a resume racing the first prompt) still keeps it.
func TestStartKeepsAHookedTurn(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.stream("b1", 100*time.Millisecond, 3*time.Second)
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "resume", SessionId: "s1", TranscriptPath: s.path})
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a start over a hook's turn keeps it, got %q", got)
	}
}

// cancelAsked cancels the request claudeAsking left open: Escape, then Claude Code's interruption in the transcript.
func cancelAsked(t *testing.T, h *agentHarness, s *claudeSession) {
	t.Helper()
	h.states.input("b1", []byte("\x1b"))
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("cancelled: at rest, got %q", got)
	}
}

// The review of #3101: a turn that starts by itself after a cancellation (a background job's end) asks before any of
// its records reaches the transcript. The hook that opens its dialog is a new request, never the late one.
func TestANewRequestAfterACancellationIsNeverLate(t *testing.T) {
	t.Parallel()
	for _, viaHook := range []bool{false, true} {
		h, s := claudeAsking(t)
		cancelAsked(t, h, s)
		h.clock = h.clock.Add(2 * time.Second)
		if viaHook {
			h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventPermissionRequest, SessionId: "s1", TranscriptPath: s.path})
		} else {
			h.permissionReport(t, "b1", "", s.path)
		}
		if got := h.runState("b1"); got != molten.AgentStateWaiting {
			t.Fatalf("PermissionRequest hook %v: a new request waits, got %q", viaHook, got)
		}
	}
}

// A Notification, or the terminal's own signal, is the cancelled request's late one only soon after the cancellation:
// later, it is a wait of its own.
func TestALateReportCountsOnlySoonAfterTheCancellation(t *testing.T) {
	t.Parallel()
	for _, signal := range []bool{false, true} {
		h, s := claudeAsking(t)
		cancelAsked(t, h, s)
		h.clock = h.clock.Add(lateWaitWindow + time.Second)
		if signal {
			h.out("b1", "\x1b]9;Claude needs your permission to use Bash\x07")
		} else {
			h.lateNotification(t, s, "")
		}
		if got := h.runState("b1"); got != molten.AgentStateWaiting {
			t.Fatalf("terminal signal %v: past %s, a wait is a wait, got %q", signal, lateWaitWindow, got)
		}
	}
}

// claudeWorking: a hooked Claude Code pane in a turn its UserPromptSubmit reported, where no PermissionRequest hook
// runs (a review session, hooks set by hand): a dialog opens 3 s later and nothing reports it yet.
func claudeWorking(t *testing.T) (*agentHarness, *claudeSession) {
	t.Helper()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(5 * time.Second)
	s.write(userPrompt(h.clock, "Run the demo tests"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(3 * time.Second)
	return h, s
}

// The review of #3101: Escape 2 s after the dialog opened, where `molten agent permission` does not run. The
// interruption is written, then the Notification starts the wait, after it: the wait reads from the turn's start.
func TestAQuickCancelWithoutThePermissionHookSettles(t *testing.T) {
	t.Parallel()
	h, s := claudeWorking(t)
	h.clock = h.clock.Add(2 * time.Second)
	h.states.input("b1", []byte("\x1b"))
	h.out("b1", interruptedLine)
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.clock = h.clock.Add(3 * time.Second)
	s.write(bookKeeping(h.clock)...)
	h.lateNotification(t, s, "")
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the request was cancelled before its first report: at rest, got %q", got)
	}
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("stays at rest, got %q", got)
	}
}

// The last review of #3101: once a cancellation read back is applied, a later wait entered by a Notification (a new
// dialog, before any record of its turn) never reads back to that interruption again.
func TestAnAppliedCancellationEndsNoLaterWait(t *testing.T) {
	t.Parallel()
	h, s := claudeWorking(t)
	h.clock = h.clock.Add(2 * time.Second)
	h.states.input("b1", []byte("\x1b"))
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.clock = h.clock.Add(3 * time.Second)
	h.lateNotification(t, s, "")
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("cancelled: at rest, got %q", got)
	}
	if h.states.records["b1"].interruptedAt == 0 {
		t.Fatal("the interruption record's own date is kept")
	}
	h.clock = h.clock.Add(lateWaitWindow + time.Second)
	h.lateNotification(t, s, "")
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a later dialog waits, got %q", got)
	}
}

// The same read back finds an interruption with a turn after it (one a background job's end started by itself): the
// Notification is that turn's request, and waits.
func TestAReadBackPastANewTurnWaits(t *testing.T) {
	t.Parallel()
	h, s := claudeWorking(t)
	h.clock = h.clock.Add(2 * time.Second)
	h.states.input("b1", []byte("\x1b"))
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.clock = h.clock.Add(time.Second)
	s.write(userPrompt(h.clock, "<task-notification><task-id>bdemo1</task-id><status>completed</status></task-notification>"))
	h.clock = h.clock.Add(time.Second)
	h.lateNotification(t, s, "")
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a turn followed the interruption: its request waits, got %q", got)
	}
}

// Without a key typed in the turn, a Notification is read only from its own start, as before.
func TestANotificationWithoutAKeyWaits(t *testing.T) {
	t.Parallel()
	h, s := claudeWorking(t)
	h.clock = h.clock.Add(2 * time.Second)
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.lateNotification(t, s, "")
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("no key was typed: the wait is not read back, got %q", got)
	}
}

// lateWait reads the transcript off the lock: a cancellation that came meanwhile has it read again, so the late
// report is judged against the cancellation the record holds when it is applied.
func TestALateReadAgainstAnotherCancellationIsReadAgain(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	cancelAsked(t, h, s)
	h.clock = h.clock.Add(time.Second)
	s.write(userPrompt(h.clock, "<task-notification><task-id>bdemo1</task-id><status>completed</status></task-notification>"))
	notification := molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateWaiting, Agent: "claude", Message: "Claude needs your permission to use Bash", Transcript: s.path}
	read := h.states.lateWait(notification)
	if read.late {
		t.Fatal("a turn followed the first cancellation: its report is not late")
	}
	// Meanwhile the new turn asks, and that request is cancelled too.
	h.clock = h.clock.Add(time.Second)
	h.permissionReport(t, "b1", "", s.path)
	h.clock = h.clock.Add(time.Second)
	cancelAsked(t, h, s)
	if _, _, stale, _ := h.states.reportLocked(notification, notification.Message, nil, -1, -1, read, true); !stale {
		t.Fatal("a read made against another cancellation is stale")
	}
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("a stale read applies nothing, got %q", got)
	}
	if _, _, err := h.states.report(notification); err != nil {
		t.Fatal(err)
	}
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("the late report of the second cancelled request leaves it at rest, got %q", got)
	}
}
