// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
)

// #2772: the PreToolUse hook runs a recognised heavy command through a slot, for a lead and for a sub-agent, in Claude
// Code and in Codex, and changes nothing else of the call.

// slotTestEnv is a hook run that finds molten on its PATH, with the environment given.
func slotTestEnv(vars map[string]string) Env {
	return Env{
		Getenv:   func(key string) string { return vars[key] },
		LookPath: func(string) (string, error) { return "/opt/molten/bin/molten", nil },
	}
}

func slotTestEnvWithoutMolten() Env {
	env := slotTestEnv(nil)
	env.LookPath = func(string) (string, error) { return "", errors.New("not found") }
	return env
}

type preToolUseAnswer struct {
	HookSpecificOutput struct {
		HookEventName      string         `json:"hookEventName"`
		PermissionDecision string         `json:"permissionDecision"`
		UpdatedInput       map[string]any `json:"updatedInput"`
		AdditionalContext  string         `json:"additionalContext"`
	} `json:"hookSpecificOutput"`
}

func answerOf(t *testing.T, out []byte) preToolUseAnswer {
	t.Helper()
	var parsed preToolUseAnswer
	if err := json.Unmarshal(out, &parsed); err != nil {
		t.Fatalf("output %s: %v", out, err)
	}
	return parsed
}

func claudeAnswer(t *testing.T, agentId string, command string, env Env) (preToolUseAnswer, bool) {
	t.Helper()
	out, ok := ClaudePreToolUseOutput(ReadHookInput(strings.NewReader(preToolUseInput(agentId, command))), env)
	if !ok {
		return preToolUseAnswer{}, false
	}
	return answerOf(t, out), true
}

func TestHeavyCommandWrapsEachFormOnceWithItsKind(t *testing.T) {
	t.Parallel()
	cases := []struct{ command, kind string }{
		{"go test ./...", "tests"},
		{"vitest run", "tests"},
		{"npx vitest run frontend/a.test.ts", "tests"},
		{"npm test", "tests"},
		{"pnpm test:unit", "tests"},
		{"yarn test", "tests"},
		{"bun test", "tests"},
		{"npm run test:pre-push", "tests"},
		{"npx playwright test", "e2e"},
		{"playwright test --project=chromium", "e2e"},
		{"pnpm test:e2e", "e2e"},
		{"task test:go", "tests"},
		{"task build:server", "build"},
		{"task package", "build"},
		{"task perf:bundle", "build"},
	}
	for _, c := range cases {
		lead, kind, ok := HeavyCommand(c.command, "")
		if !ok || kind != c.kind || lead != "molten slot run --kind "+c.kind+" -- "+c.command {
			t.Errorf("lead %q: %q, kind %q, ok %v", c.command, lead, kind, ok)
		}
		sub, _, ok := HeavyCommand(c.command, "a4e95569a24e07cb3")
		if !ok || sub != "molten slot run --kind "+c.kind+" --subagent a4e95569a24e07cb3 -- "+c.command {
			t.Errorf("sub-agent %q: %q", c.command, sub)
		}
		if again, _, changed := HeavyCommand(lead, ""); changed || again != lead {
			t.Errorf("%q is wrapped again: %q", lead, again)
		}
	}
}

// An id that is not safe to write into a shell line is not written: the command is still run through the slot.
func TestHeavyCommandNeverWritesAnUnsafeSubagentId(t *testing.T) {
	t.Parallel()
	for _, id := range []string{"a b", "a;rm -rf x", "$(id)", "a`b`", "a'b", strings.Repeat("a", maxSubagentId+1)} {
		got, _, ok := HeavyCommand("go test ./...", id)
		if !ok || got != "molten slot run --kind tests -- go test ./..." {
			t.Errorf("id %q: %q", id, got)
		}
	}
}

func TestHeavyCommandLeavesEveryOtherByteOfTheLine(t *testing.T) {
	t.Parallel()
	cases := []struct{ command, want string }{
		{
			"cd frontend && npx vitest run 2>&1 | tail -20",
			"cd frontend && molten slot run --kind tests -- npx vitest run 2>&1 | tail -20",
		},
		{
			"CI=1 FORCE_COLOR=0 go test -run 'A|B' ./pkg/x",
			"CI=1 FORCE_COLOR=0 molten slot run --kind tests -- go test -run 'A|B' ./pkg/x",
		},
		{
			"go test ./... && npx vitest run; task build:server",
			"molten slot run --kind tests -- go test ./... && molten slot run --kind tests -- npx vitest run; molten slot run --kind build -- task build:server",
		},
		{
			"echo \"go test is slow\" && go test ./...\n# then npm test\n",
			"echo \"go test is slow\" && molten slot run --kind tests -- go test ./...\n# then npm test\n",
		},
		{
			"go test \"$(go list ./... | head -1)\" `echo -count=1` $'x' ",
			"go test \"$(go list ./... | head -1)\" `echo -count=1` $'x' ",
		},
	}
	for _, c := range cases {
		got, _, changed := HeavyCommand(c.command, "")
		if want := c.want; want == c.command {
			if changed || got != c.command {
				t.Errorf("%q changed to %q", c.command, got)
			}
			continue
		}
		if !changed || got != c.want {
			t.Errorf("%q\n got %q\nwant %q", c.command, got, c.want)
		}
	}
}

// Whatever the line, the hook only inserts: taking the inserted words out gives the agent's line back, and a line it cannot
// read is not touched. The seeds are the lines of the tests above and of the shells' awkward corners; the fuzzer of `go
// test -fuzz` goes on from them.
func FuzzHeavyCommandOnlyInsertsText(f *testing.F) {
	for _, seed := range []string{
		"go test ./...", "cd x && go test ./... | tee out", "FOO='a b' npm test -- --run", "echo 'go test' \"npm test\"",
		"go test \"it's\" 'say \"hi\"' $HOME ${X:-y} $(pwd) `pwd`", "go test <<EOF\nx\nEOF", "go test 'unbalanced", "go test $(x",
		"go test ./... &\ngo test ./... 2>&1 >/dev/null", "task build:server; \\\ntask test", "x\x00go test", "go\ttest\t./...",
		"go test ./...\r\nnpm test\r\n", "  go test  ", "if true; then go test; fi", "(go test)", "go test ${A:-$(echo \"a b\")}",
	} {
		f.Add(seed, "")
		f.Add(seed, "a4e95569a24e07cb3")
	}
	f.Fuzz(func(t *testing.T, command string, agentId string) {
		got, _, changed := HeavyCommand(command, agentId)
		if !changed {
			if got != command {
				t.Fatalf("%q reported unchanged but is %q", command, got)
			}
			return
		}
		calls := jobline.HeavyCalls(command)
		prefixes := 0
		rebuilt := got
		for i := len(calls) - 1; i >= 0; i-- {
			prefix := SlotPrefix(calls[i], agentId)
			at := calls[i].Offset
			for j := 0; j < i; j++ {
				at += len(SlotPrefix(calls[j], agentId))
			}
			if !strings.HasPrefix(rebuilt[at:], prefix) {
				t.Fatalf("%q: no prefix at %d of %q", command, at, got)
			}
			rebuilt = rebuilt[:at] + rebuilt[at+len(prefix):]
			prefixes++
		}
		if rebuilt != command || prefixes != len(calls) {
			t.Fatalf("%q came back as %q", command, rebuilt)
		}
		if again, _, changed := HeavyCommand(got, agentId); changed || again != got {
			t.Fatalf("%q is wrapped again: %q", got, again)
		}
	})
}

// Claude Code's `if` rule is one pattern; a trailing ` *` also matches the bare command, and each command of the line is
// matched on its own with its leading assignments dropped. The rules of the hook are of those two shapes only.
func bashRuleMatches(t *testing.T, rule string, command string) bool {
	t.Helper()
	inner, ok := strings.CutPrefix(rule, "Bash(")
	if !ok || !strings.HasSuffix(inner, "*)") {
		t.Fatalf("rule %q is not of a shape the test reads", rule)
	}
	inner = strings.TrimSuffix(inner, "*)")
	spaced := strings.HasSuffix(inner, " ")
	prefix := strings.TrimSuffix(inner, " ")
	for _, sub := range strings.FieldsFunc(command, func(r rune) bool { return r == '&' || r == '|' || r == ';' || r == '\n' }) {
		words := strings.Fields(sub)
		for len(words) > 0 && strings.Contains(words[0], "=") && !strings.ContainsAny(words[0], "/") {
			words = words[1:]
		}
		line := strings.Join(words, " ")
		switch {
		case spaced && (line == prefix || strings.HasPrefix(line, prefix+" ")):
			return true
		case !spaced && strings.HasPrefix(line, prefix):
			return true
		}
	}
	return false
}

func matchesAnyRule(t *testing.T, command string) bool {
	t.Helper()
	for _, rule := range HeavyHookIfs() {
		if bashRuleMatches(t, rule, command) {
			return true
		}
	}
	return false
}

// The hook's `if` rules match every form it wraps, and no ordinary command.
func TestHeavyHookIfsMatchEveryRecognisedFormAndNothingElse(t *testing.T) {
	t.Parallel()
	forms := []string{
		"go test", "go test ./...", "vitest", "vitest run", "npx vitest run", "playwright test", "npx playwright test --headed",
		"npm test", "npm test -- --run", "npm run test", "npm run test:pre-push", "pnpm test:unit", "pnpm run test:e2e", "yarn test", "yarn run test",
		"bun test", "bun run test", "task test", "task test:go", "task build:server", "task build", "task package", "task perf:bundle",
	}
	for _, form := range forms {
		for _, command := range []string{form, "cd frontend && " + form, "CI=1 " + form + " 2>&1 | tail -20", form + "; echo done"} {
			if !matchesAnyRule(t, command) {
				t.Errorf("no rule runs the hook for %q", command)
			}
			if calls := jobline.HeavyCalls(command); len(calls) == 0 {
				t.Errorf("the hook does not wrap %q", command)
			}
		}
	}
	ordinary := []string{
		"ls -la", "git status", "git commit -m 'go test'", "echo vitest", "grep -r vitest .", "cat package.json", "npm install", "npm run build",
		"npm run lint", "go build ./...", "go vet ./...", "go mod tidy", "task dev", "task init", "task check:ts", "npx vite build",
		"npx playwright install", "molten ci run", "molten slot run -- go test ./...", "gh pr view 12", "make test", "cargo test",
		"pytest", "yarn install", "bun install", "python3 -m unittest", "node scripts/moltenterm-affected.mjs --run",
	}
	for _, command := range ordinary {
		if matchesAnyRule(t, command) {
			t.Errorf("a rule runs the hook for %q", command)
		}
	}
}

// Every command the hook wraps is one a rule matches: the hook starts no process for a call it would then leave alone, and
// a call it would wrap never goes without it.
func TestEveryHeavyCallIsMatchedByARule(t *testing.T) {
	t.Parallel()
	lines := []string{
		"go test ./... && npx vitest run", "cd a && cd b && task test:go", "FOO=1 BAR=2 npm run test:e2e", "echo x | go test",
		"x=1; go test ./a; y=2 go test ./b",
	}
	for _, line := range lines {
		if len(jobline.HeavyCalls(line)) == 0 {
			t.Errorf("nothing to wrap in %q", line)
		}
		if !matchesAnyRule(t, line) {
			t.Errorf("no rule matches %q", line)
		}
	}
}

// Claude Code runs every matching handler, and keeps the input of the one that ends last: each handler answers with all the
// changes, so they say the same thing whichever ends last.
func TestClaudeAnswersAreTheSameForEveryHandler(t *testing.T) {
	t.Parallel()
	command := `molten agent plan done 2 && go test ./... | tail -5`
	input := ReadHookInput(strings.NewReader(preToolUseInput("a4e9", command)))
	first, ok := ClaudePreToolUseOutput(input, slotTestEnv(nil))
	if !ok {
		t.Fatal("nothing changed")
	}
	if second, _ := ClaudePreToolUseOutput(input, slotTestEnv(nil)); string(second) != string(first) {
		t.Fatalf("two answers: %s and %s", first, second)
	}
	got := answerOf(t, first).HookSpecificOutput
	want := `molten agent plan done --subagent a4e9 2 && molten slot run --kind tests --subagent a4e9 -- go test ./... | tail -5`
	if got.UpdatedInput["command"] != want || got.PermissionDecision != "" {
		t.Fatalf("answer %s", first)
	}
	if got.UpdatedInput["description"] != "Publish the plan" || got.UpdatedInput["timeout"] != float64(120000) {
		t.Fatalf("the other fields were lost: %v", got.UpdatedInput)
	}
}

func TestClaudeWrapsALeadsHeavyCommandAndNamesNoSubagent(t *testing.T) {
	t.Parallel()
	got, ok := claudeAnswer(t, "", "cd frontend && npx vitest run", slotTestEnv(nil))
	if !ok {
		t.Fatal("the lead's heavy command was not changed")
	}
	h := got.HookSpecificOutput
	if h.HookEventName != "PreToolUse" || h.PermissionDecision != "" || h.AdditionalContext != "" {
		t.Fatalf("answer %+v", h)
	}
	if h.UpdatedInput["command"] != "cd frontend && molten slot run --kind tests -- npx vitest run" {
		t.Fatalf("command %v", h.UpdatedInput["command"])
	}
}

func TestClaudeLeavesWhatItShouldNotWrap(t *testing.T) {
	t.Parallel()
	lines := []string{
		"git status", "go build ./...", "echo 'go test'", "molten slot run -- go test ./...", "molten ci run", "npm run test:watch",
		"vitest --watch", "task dev", "(go test ./...)", "go test 'unbalanced",
	}
	for _, line := range lines {
		if got, ok := claudeAnswer(t, "", line, slotTestEnv(nil)); ok {
			t.Errorf("%q: %+v", line, got)
		}
	}
}

func TestHeavyHookDoesNothingInsideASlotOrWithoutMolten(t *testing.T) {
	t.Parallel()
	inputs := map[string]Env{
		"MOLTEN_SLOT is set":     slotTestEnv(map[string]string{"MOLTEN_SLOT": "s7"}),
		"molten is not found":    slotTestEnvWithoutMolten(),
		"the developer said off": slotTestEnv(map[string]string{SlotHookEnvVar: SlotHookOff}),
	}
	for name, env := range inputs {
		if got, ok := claudeAnswer(t, "", "go test ./...", env); ok {
			t.Errorf("claude, %s: %+v", name, got)
		}
		out, ok := CodexPreToolUseOutput(ReadHookInput(strings.NewReader(preToolUseInput("", "go test ./..."))), env)
		if ok {
			t.Errorf("codex, %s: %s", name, out)
		}
	}
	// The plan rewrite does not depend on slots.
	got, ok := claudeAnswer(t, "a4e9", "molten agent plan done 1", slotTestEnv(map[string]string{"MOLTEN_SLOT": "s7"}))
	if !ok || got.HookSpecificOutput.UpdatedInput["command"] != "molten agent plan done --subagent a4e9 1" {
		t.Errorf("the plan call: %+v", got)
	}
}

// With the hook asked to leave the call alone, it adds a line for the model and changes nothing; it is the same for Claude
// Code and Codex.
func TestHeavyHookAsksInsteadOfChangingTheCall(t *testing.T) {
	t.Parallel()
	env := slotTestEnv(map[string]string{SlotHookEnvVar: SlotHookContext})
	got, ok := claudeAnswer(t, "", "cd x && go test ./...", env)
	if !ok || got.HookSpecificOutput.UpdatedInput != nil || got.HookSpecificOutput.PermissionDecision != "" ||
		!strings.Contains(got.HookSpecificOutput.AdditionalContext, "molten slot run --kind tests -- <command>") {
		t.Fatalf("claude: %+v", got)
	}
	out, ok := CodexPreToolUseOutput(ReadHookInput(strings.NewReader(preToolUseInput("", "cd x && npx playwright test"))), env)
	if !ok {
		t.Fatal("codex printed nothing")
	}
	h := answerOf(t, out).HookSpecificOutput
	if h.UpdatedInput != nil || h.PermissionDecision != "" || !strings.Contains(h.AdditionalContext, "--kind e2e") {
		t.Fatalf("codex: %s", out)
	}
	if _, ok := claudeAnswer(t, "", "git status", env); ok {
		t.Error("an ordinary command got a line")
	}
	// A plan call of a sub-agent is still named, whatever the slots do.
	plan, _ := claudeAnswer(t, "a4e9", "molten agent plan done 1 && go test", env)
	if plan.HookSpecificOutput.UpdatedInput["command"] != "molten agent plan done --subagent a4e9 1 && go test" || plan.HookSpecificOutput.AdditionalContext == "" {
		t.Errorf("plan: %+v", plan)
	}
}

func TestCodexAnswerRewritesTheCommandWithAnAllow(t *testing.T) {
	t.Parallel()
	input := ReadHookInput(strings.NewReader(`{"session_id":"s","turn_id":"t","transcript_path":null,"cwd":"/work","hook_event_name":"PreToolUse","model":"gpt","permission_mode":"default","tool_name":"Bash","tool_input":{"command":"cd x && go test ./... | tail -3"},"tool_use_id":"call_1"}`))
	out, ok := CodexPreToolUseOutput(input, slotTestEnv(nil))
	if !ok {
		t.Fatal("nothing printed")
	}
	h := answerOf(t, out).HookSpecificOutput
	if h.HookEventName != "PreToolUse" || h.PermissionDecision != "allow" || h.AdditionalContext != "" ||
		h.UpdatedInput["command"] != "cd x && molten slot run --kind tests -- go test ./... | tail -3" || len(h.UpdatedInput) != 1 {
		t.Fatalf("answer %s", out)
	}
	sub := ReadHookInput(strings.NewReader(`{"hook_event_name":"PreToolUse","agent_id":"019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b","agent_type":"worker","tool_name":"Bash","tool_input":{"command":"npm test"},"tool_use_id":"call_2"}`))
	out, ok = CodexPreToolUseOutput(sub, slotTestEnv(nil))
	if !ok || answerOf(t, out).HookSpecificOutput.UpdatedInput["command"] != "molten slot run --kind tests --subagent 019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b -- npm test" {
		t.Fatalf("sub-agent answer %s", out)
	}
}

func TestCodexLeavesOtherCallsAlone(t *testing.T) {
	t.Parallel()
	inputs := map[string]string{
		"an ordinary command": preToolUseInput("", "git status"),
		"a plan call":         preToolUseInput("a4e9", "molten agent plan done 3"),
		"another tool":        strings.Replace(preToolUseInput("", "go test ./..."), `"tool_name":"Bash"`, `"tool_name":"apply_patch"`, 1),
		"another event":       strings.Replace(preToolUseInput("", "go test ./..."), `"PreToolUse"`, `"PostToolUse"`, 1),
		"no command":          `{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"cmd":"go test"}}`,
		"no input":            `{"hook_event_name":"PreToolUse","tool_name":"Bash"}`,
	}
	for name, raw := range inputs {
		if out, ok := CodexPreToolUseOutput(ReadHookInput(strings.NewReader(raw)), slotTestEnv(nil)); ok {
			t.Errorf("%s: printed %s", name, out)
		}
	}
}

// The agent decides the answer's shape: `molten agent hook --agent codex` answers Codex's way, every other one Claude Code's.
func TestRunHookAnswersEachAgentInItsOwnShape(t *testing.T) {
	t.Parallel()
	run := func(agent string, command string) string {
		var stdout, stderr strings.Builder
		env := slotTestEnv(map[string]string{"WAVETERM_JWT": "not-a-jwt", "WAVETERM_BLOCKID": "block-1"})
		env.Stdin, env.Stdout, env.Stderr = strings.NewReader(preToolUseInput("", command)), &stdout, &stderr
		handled, code := runHook(HookArgs{Agent: agent}, env)
		if !handled || code != 0 || stderr.Len() != 0 {
			t.Fatalf("%s: handled %v, code %d, stderr %q", agent, handled, code, stderr.String())
		}
		return stdout.String()
	}
	claude := answerOf(t, []byte(run("claude", "go test ./...")))
	codex := answerOf(t, []byte(run("codex", "go test ./...")))
	if claude.HookSpecificOutput.PermissionDecision != "" || codex.HookSpecificOutput.PermissionDecision != "allow" {
		t.Errorf("claude %+v, codex %+v", claude, codex)
	}
	for _, agent := range []string{"claude", "codex", ""} {
		if out := run(agent, "git status"); out != "" {
			t.Errorf("%s printed %q for an ordinary command", agent, out)
		}
	}
}

// Every heavy command wrapped by the hook stays one `molten slot run` the slot command reads: its words are flags it knows.
func TestSlotPrefixIsWhatSlotRunReads(t *testing.T) {
	t.Parallel()
	words := strings.Fields(SlotPrefix(jobline.HeavyCall{Kind: "tests", Expands: true}, "a4e9"))
	want := []string{"molten", "slot", "run", "--kind", "tests", "--queue", "--subagent", "a4e9", "--"}
	if !slices.Equal(words, want) {
		t.Fatalf("%q", words)
	}
	if kind, _ := jobline.Classify(strings.Join(words, " ") + " go test ./..."); kind != jobline.KindGoTest {
		t.Errorf("the wrapped command is named %q", kind)
	}
}
