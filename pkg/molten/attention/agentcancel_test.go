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

// hook plays one hook event of the pane's agent through the real handler (agenthook.RunHookEvent) into these states,
// as `molten agent hook` and wavesrv's route do; the companion's requests are left out.
func (h *agentHarness) hook(t *testing.T, block string, agent string, input agenthook.HookInput) {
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

// claudeAsking: a hooked Claude Code pane whose turn asked for a permission; the call is not in its transcript yet.
func claudeAsking(t *testing.T) (*agentHarness, *claudeSession) {
	t.Helper()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(5 * time.Second)
	s.write(userPrompt(h.clock, "Run the demo tests"))
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(3 * time.Second)
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
		Message: "Claude needs your permission to use Bash", SessionId: "s1", TranscriptPath: s.path})
	if got := h.runState("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("the permission request waits, got %q", got)
	}
	h.clock = h.clock.Add(2 * time.Second)
	return h, s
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
		h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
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
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "resume", SessionId: "s1", TranscriptPath: s.path})
	h.clock = h.clock.Add(time.Minute)
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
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
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventPostToolUse, SessionId: "s1", TranscriptPath: s.path})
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
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventNotification, NotificationType: "permission_prompt",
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
	c.hook(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s2", TranscriptPath: cs.path})
	c.hook(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s2", TranscriptPath: cs.path})
	c.hook(t, "b1", "codex", agenthook.HookInput{HookEventName: agenthook.HookEventPermissionRequest, SessionId: "s2", TranscriptPath: cs.path})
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
	long := `{"type":"user","message":{"role":"user","content":"` + strings.Repeat("x", 2*cancelLineMax) + ` [Request interrupted by user]"},"timestamp":"` + stamp(at) + `"}`
	if transcriptInterrupted(strings.NewReader(long+"\n"), at.UnixMilli()) {
		t.Fatal("a line longer than a record of the interruption is skipped")
	}
	if !transcriptInterrupted(strings.NewReader(long+"\n"+userText(at, "[Request interrupted by user]")), at.UnixMilli()) {
		t.Fatal("the record after a long line, without its newline yet, is read")
	}
	sidechain := strings.Replace(userText(at, interruptedForTool), `"type":"user"`, `"type":"user","isSidechain":true`, 1)
	if transcriptInterrupted(strings.NewReader(sidechain+"\n"), at.UnixMilli()) {
		t.Fatal("a sub-agent's own record is not the main turn's")
	}
	if transcriptInterrupted(strings.NewReader(userText(at, "Please write [Request interrupted by user] in the docs")+"\n"), at.UnixMilli()) {
		t.Fatal("words that only quote it are no interruption")
	}
}

// #3101: a Claude Code that just started draws its first screen for a few seconds before its SessionStart hook runs.
// That output was taken for work, and the start then kept the guess as if a hook had said it: working until the idle
// reminder a minute later. The guess keeps its own end now, and the agent at its empty prompt is at rest.
func TestLaunchOutputBeforeSessionStartSettlesAtPrompt(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude")+"Welcome to Claude Code")
	h.stream("b1", 100*time.Millisecond, 3*time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("the launch's output reads as work before any hook, got %q", got)
	}
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "startup", SessionId: "s1", TranscriptPath: s.path})
	// The last frames of its first screen, then nothing: it waits at its prompt.
	h.stream("b1", 100*time.Millisecond, time.Second)
	h.settle(activityQuiet - time.Second)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("output that just stopped is no rest yet, got %q", got)
	}
	h.settle(time.Second)
	if got := h.runState("b1"); got != molten.AgentStateIdle {
		t.Fatalf("an agent at its empty prompt is at rest, got %q", got)
	}

	// A turn that really starts is the hooks', and quiet output does not end it.
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a hook's working is not ended by quiet output, got %q", got)
	}
}

// A start that comes in the middle of a hook's turn (a resume racing the first prompt) still keeps it.
func TestStartKeepsAHookedTurn(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	s := makeClaudeSession(t)
	h.out("b1", cmdMark("claude"))
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.stream("b1", 100*time.Millisecond, 3*time.Second)
	h.hook(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventSessionStart, Source: "resume", SessionId: "s1", TranscriptPath: s.path})
	h.settle(time.Minute)
	if got := h.runState("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a start over a hook's turn keeps it, got %q", got)
	}
}
