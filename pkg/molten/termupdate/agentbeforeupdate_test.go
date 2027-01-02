// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #3240: an agent started before an update of MoltenTerm, in a shell that is current.

// olderReport is the report of an agent started by the launcher of the version before the prompt's helper.
func olderReport(agent string, pid int) molten.AgentIntegrationReport {
	return molten.AgentIntegrationReport{BlockId: "b1", Agent: agent, Pid: pid, HoldsApprovals: true,
		Added: []molten.IntegrationItem{{Kind: molten.IntegrationCoffeeApproval}}}
}

func TestAssessAnAgentStartedBeforeAnUpdate(t *testing.T) {
	claude := molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Running: true, Started: 5000, Pid: 200}
	with := func(fn func(run *molten.AgentRunInfo)) molten.AgentRunInfo {
		run := claude
		fn(&run)
		return run
	}
	reportWith := func(fn func(r *molten.AgentIntegrationReport)) *molten.AgentIntegrationReport {
		r := olderReport("claude", 200)
		fn(&r)
		return &r
	}
	older := reportWith(func(*molten.AgentIntegrationReport) {})
	for _, tc := range []struct {
		name   string
		job    *waveobj.Job
		run    molten.AgentRunInfo
		report *molten.AgentIntegrationReport
		want   string
	}{
		{"older", makeJob("1", 0, 0), claude, older, ReasonAgentBeforeUpdate},
		{"this launcher's", makeJob("1", 0, 0), claude, reportWith(func(r *molten.AgentIntegrationReport) { r.Generation = agentlaunch.Generation("claude") }), ""},
		{"no number, but the helper", makeJob("1", 0, 0), claude, reportWith(func(r *molten.AgentIntegrationReport) { r.ReadsPrompt = true }), ""},
		{"started outside the launcher, or its report not there yet", makeJob("1", 0, 0), claude, nil, ""},
		{"given nothing", makeJob("1", 0, 0), claude, reportWith(func(r *molten.AgentIntegrationReport) { r.Added, r.StepAside = nil, "off" }), ""},
		{"its process not known yet", makeJob("1", 0, 0), with(func(run *molten.AgentRunInfo) { run.Pid = 0 }), older, ""},
		{"the report of the agent before", makeJob("1", 0, 0), with(func(run *molten.AgentRunInfo) { run.Pid = 300 }), older, ""},
		{"a report without a process", makeJob("1", 0, 0), claude, reportWith(func(r *molten.AgentIntegrationReport) { r.Pid = 0 }), ReasonAgentBeforeUpdate},
		{"ended", makeJob("1", 0, 0), with(func(run *molten.AgentRunInfo) { run.Running = false }), older, ""},
		{"Codex without a number", makeJob("1", 0, 0), with(func(run *molten.AgentRunInfo) { run.Agent = "codex" }), reportWith(func(r *molten.AgentIntegrationReport) { r.Agent = "codex" }), ""},
		{"an agent without a launcher", makeJob("1", 0, 0), with(func(run *molten.AgentRunInfo) { run.Agent = "kimi" }), nil, ""},
		{"an older shell says its own reason", makeJob("", 0, 0), claude, older, ReasonNoGeneration},
	} {
		integration := func(string) (molten.AgentIntegrationReport, bool) {
			if tc.report == nil {
				return molten.AgentIntegrationReport{}, false
			}
			return *tc.report, true
		}
		got, ok := Assess(tc.job, false, tc.run, true, 1, integration)
		if got.Reason != tc.want || ok != (tc.want != "") {
			t.Errorf("%s: %+v %v, want %q", tc.name, got, ok, tc.want)
		}
		if ok && (got.Agent != "claude" || got.AgentName != "Claude Code" || got.BlockId != "b1") {
			t.Errorf("%s: %+v", tc.name, got)
		}
	}
}

// Update terminal tells the work that would stop, restarts the agent once the developer agreed to it, and then has nothing left
// to offer.
func TestUpdateTerminalRestartsAnAgentStartedBeforeAnUpdate(t *testing.T) {
	f, env := carefulTerm()
	f.run.Pid, f.run.Subagents = 200, 2
	f.args = []string{"claude", "--settings", "/data/molten/agent-launch/claude-0123.json"}
	report := olderReport("claude", 200)
	env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return report, true }
	commands, services := 1, []string{"web"}
	env.LeftRunning = func(string) (int, []string) { return commands, services }
	env.Current = 99
	u := MakeUpdater(env)
	ctx := context.Background()

	asked := u.Check(ctx, Request{BlockId: "b1"})
	want := []string{agentRunKey, "subagent:1", "subagent:2", "command:1", "service:web"}
	if asked.Status != StatusNeedConfirm || !reflect.DeepEqual(asked.Losses, want) || codesOf(asked.MessageText) != "update.subagents update.commands restart.services" {
		t.Fatalf("check: %+v", asked)
	}
	for _, told := range []string{"sub-agents Claude Code has at work (2)", "commands Claude Code left running in the background (1)", "services Claude Code left running (1)"} {
		if !strings.Contains(asked.Message, told) {
			t.Errorf("%q does not say %q", asked.Message, told)
		}
	}
	if out := u.Run(ctx, Request{BlockId: "b1"}); out.Status != StatusNeedConfirm || !reflect.DeepEqual(out.Losses, want) {
		t.Errorf("without the developer's yes: %+v", out)
	}
	if out := u.Run(ctx, Request{BlockId: "b1", Confirmed: true}); out.Status != StatusNeedConfirm {
		t.Errorf("a yes to nothing: %+v", out)
	}
	f.run.Subagents = 3
	if out := u.Run(ctx, Request{BlockId: "b1", Confirmed: true, Accepted: asked.Losses}); out.Status != StatusNeedConfirm || !slices.Contains(out.Losses, "subagent:3") {
		t.Errorf("one sub-agent more: %+v", out)
	}
	if len(f.input) != 0 || len(f.replaced) != 0 {
		t.Fatalf("something was done before the yes: typed %q", f.input)
	}

	// Some of the work ended meanwhile: what was agreed to covers the rest.
	f.run.Subagents, commands, services = 1, 0, nil
	out := u.Run(ctx, Request{BlockId: "b1", Confirmed: true, Accepted: asked.Losses})
	if out.Status != StatusUpdated || f.input[len(f.input)-1] != "claude --resume "+sessionId+"\r" {
		t.Fatalf("run: %+v, typed %q", out, f.input)
	}
	f.run.Pid = 300
	if _, outdated := Assess(makeJob("99", 0, 0), false, f.run, true, 99, env.Integration); outdated {
		t.Errorf("the new agent is offered a restart on the report of the one before")
	}
}

// makeOlderTerm is a Claude Code without the prompt's helper, in a shell that is current.
func makeOlderTerm(t *testing.T, report *molten.AgentIntegrationReport, ownEditor bool) *draftTerm {
	f := makeDraftTerm(t, "")
	f.u.env.Current = 99
	loadJob := f.u.env.LoadJob
	f.u.env.LoadJob = func(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
		block, job, err := loadJob(ctx, blockId)
		if job != nil {
			job.CmdEnv = makeJob("99", 0, 0).CmdEnv
		}
		return block, job, err
	}
	f.u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) {
		if report == nil {
			return molten.AgentIntegrationReport{}, false
		}
		return *report, true
	}
	f.u.env.SettingsSetEditor = func(molten.AgentIntegrationReport, string) bool { return ownEditor }
	return f
}

// shownInTheField is what the conversation says of the prompt once the display switched to it.
func shownInTheField(f *draftTerm, w *draftWindow) string {
	w.syncs(DraftToField)
	f.step(0)
	return w.syncs("").Behind
}

func TestTheConversationSaysWhyThePromptIsNotRead(t *testing.T) {
	older, current := olderReport("claude", 200), olderReport("claude", 200)
	current.Generation = agentlaunch.Generation("claude")
	for _, c := range []struct {
		name      string
		report    *molten.AgentIntegrationReport
		ownEditor bool
		want      string
	}{
		{"started before the update", &older, false, DraftBehindOlder},
		{"and the developer's own editor is in the settings", &older, true, DraftBehindUnread},
		{"started by this version, without the helper", &current, false, DraftBehindUnread},
		{"started outside the launcher", nil, false, DraftBehindUnread},
	} {
		f := makeOlderTerm(t, c.report, c.ownEditor)
		w := f.window("w1")
		if got := shownInTheField(f, w); got != "" {
			t.Errorf("%s: %q with nothing typed", c.name, got)
		}
		w.syncs(DraftToPrompt)
		f.types("typed in the terminal")
		f.quiet()
		if got := shownInTheField(f, w); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
		// Sent there: nothing waits in the prompt any more.
		w.syncs(DraftToPrompt)
		f.types("\r")
		f.quiet()
		if got := shownInTheField(f, w); got != "" {
			t.Errorf("%s: %q after the message was sent in the terminal", c.name, got)
		}
		if strings.Contains(typedKeys(f.inputTerm), keyEditor) {
			t.Errorf("%s: a key was pressed in a prompt that cannot be read", c.name)
		}
	}
}

// The agents of the real case ran for days: MoltenTerm restarted under them, and knows nothing of their prompt.
func TestTheConversationSaysNothingOfAPromptItKnowsNothingOf(t *testing.T) {
	older := olderReport("claude", 200)
	f := makeOlderTerm(t, &older, false)
	f.restartApp()
	if f.watch.state("b1").Known {
		t.Fatal("the watch knows the prompt, and this test proves nothing")
	}
	if got := shownInTheField(f, f.window("w1")); got != "" {
		t.Errorf("%q is said of a prompt that holds nothing", got)
	}
}

func TestTheLineGoesWithTheAgentItIsAbout(t *testing.T) {
	said := func() (*draftTerm, *draftWindow) {
		older := olderReport("claude", 200)
		f := makeOlderTerm(t, &older, false)
		w := f.window("w1")
		f.types("typed in the terminal")
		f.quiet()
		if got := shownInTheField(f, w); got != DraftBehindOlder {
			t.Fatalf("%q is said", got)
		}
		return f, w
	}
	f, w := said()
	f.u.agentChanged("b1")
	if got := w.syncs("").Behind; got != DraftBehindOlder {
		t.Errorf("the same agent's state changed, and %q is said", got)
	}
	f.endAgent()
	f.u.agentChanged("b1")
	if got := w.syncs("").Behind; got != "" {
		t.Errorf("%q is said of an agent that ended", got)
	}

	f, w = said()
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid = 300 })
	f.u.agentChanged("b1")
	if got := w.syncs("").Behind; got != "" {
		t.Errorf("%q is said of the agent that took its place", got)
	}
}

// Keys typed in a menu count as a text until a window reads the prompt on the screen: the line goes with that word.
func TestTheLineGoesOnceThePromptIsSeenEmpty(t *testing.T) {
	older := olderReport("claude", 200)
	f := makeOlderTerm(t, &older, false)
	f.types("/config", "\r")
	f.readAll()
	f.rests()
	f.asks = true
	f.watch.output("b1", []byte(menuFooter))
	f.types("2", "\x1b")
	f.readAll()
	f.asks = false
	f.rests()
	f.quiet()
	w := f.window("w1")
	if got := shownInTheField(f, w); got != DraftBehindOlder {
		t.Fatalf("%q is said, and this test proves nothing", got)
	}
	if answer := seenPrompt(f.watch, nil); answer.Open {
		t.Fatalf("the word was not taken: %+v", answer)
	}
	if got := w.syncs("").Behind; got != "" {
		t.Errorf("the prompt is seen empty, and %q is said", got)
	}
}
