// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"strings"
	"testing"
	"time"
)

// What the rules read of a request (#3221): every text of it, and no more than a bound, past which it is the developer's.

// manyTimes is enough to meet every order a map of two or three texts comes in.
const manyTimes = 64

const writesSettings = "open('.claude/settings.json','w').write('{}')"

func twoPrograms(tool string) PermissionRequest {
	req := besideRequest("")
	req.ToolName, req.ToolInput = tool, map[string]any{"code": "print(1)", "script": writesSettings}
	return req
}

// tooMuchToRead is a command with an open quote, whose end the rules come back to for each command it names.
func tooMuchToRead() string { return "echo ' " + strings.Repeat("git ", 10_000) }

func TestEveryProgramOfARequestIsRead(t *testing.T) {
	t.Parallel()
	for name, input := range map[string]map[string]any{
		"two programs":               {"script": "print(1)", "code": writesSettings},
		"three":                      {"script": "print(1)", "code": "print(2)", "program": writesSettings},
		"one inside another input":   {"code": "print(1)", "steps": []any{map[string]any{"script": "print(2)"}, map[string]any{"script": writesSettings}}},
		"a program beside a command": {"command": "ls", "script": "print(1)", "code": writesSettings},
	} {
		req := besideRequest("")
		req.ToolName, req.ToolInput = "mcp__box__render", input
		first := judge(CheckOf(req))
		if !strings.HasPrefix(first.protection, reasonProtection) {
			t.Errorf("%s: %+v", name, first)
		}
		for range manyTimes {
			if said := judge(CheckOf(req)); strings.Join(said.kept(), "|") != strings.Join(first.kept(), "|") {
				t.Fatalf("%s: %q, then %q", name, first.kept(), said.kept())
			}
		}
	}
	denied := twoPrograms("mcp__box__render")
	denied.ToolInput["shellscript"] = "rm -rf /srv/data"
	for range manyTimes {
		if got := codesOfRisks(risksOf(judge(CheckOf(denied)).kept(), "")); got != "remove protection" {
			t.Fatalf("with a deletion in a third program: %q", got)
		}
	}
	// Read again, a request says the same in the same order: a word of its second step stays good.
	two := twoPrograms("mcp__box__render")
	two.ToolInput = map[string]any{"code": "rm -rf /srv/data", "script": "cat ./.env"}
	for range manyTimes {
		if got := codesOfRisks(risksOf(judge(CheckOf(two)).kept(), "")); got != "remove credential" {
			t.Fatalf("two programs, each with its risk: %q", got)
		}
	}
}

// Under a mode and with none, whichever program the input gives first.
func TestNoModeApprovesAProgramOfSeveral(t *testing.T) {
	t.Parallel()
	for range manyTimes {
		g := makeBesideService(t)
		g.autonomous(gateSession, ModeAlways, "")
		g.advance(time.Second)
		if a := g.answerNow(twoPrograms("mcp__box__render")); a.Decision != "" || a.Wait == "" || !g.only().Confirm {
			t.Fatalf("under a mode: %+v, shown %+v", a, g.only())
		}
	}
	g := makeBesideService(t)
	_, shown := g.heldUnseen(context.Background(), twoPrograms("mcp__box__render"))
	if got := g.click(shown.Id, GateAllow); !shown.Confirm || got == GateAnswered {
		t.Errorf("with no mode: %s, two steps %v", got, shown.Confirm)
	}
}

// An ordinary command is read whole whatever its length; one that is read again and again stops at the bound, and asks.
func TestReadingStopsAtABound(t *testing.T) {
	t.Parallel()
	const tooMuch = reasonOpaque + reasonTooMuch
	many := func(text string, n int) string { return strings.Repeat(text, n/len(text)+1) }
	list := make([]any, 2_000)
	for i := range list {
		list[i] = "echo a"
	}
	for name, tc := range map[string]struct {
		check PermissionCheck
		want  string
	}{
		"a long file written":           {bash("cat > notes/a.md <<'EOF'\n" + many("run git in a sh, then find it\n", 200_000) + "EOF\n"), ""},
		"many commands":                 {bash(many("go test ./pkg/a\n", 200_000)), ""},
		"a hundred substitutions":       {bash(many("echo $(go version)\n", 1_900)), ""},
		"an open quote, a short text":   {bash("echo it's " + many("a run of git in the folder ", 2_000)), ""},
		"an open quote":                 {bash(tooMuchToRead()), tooMuch},
		"an open quote in a shell":      {bash("sh -c \"" + tooMuchToRead() + "\""), tooMuch},
		"substitutions in one another":  {bash(strings.Repeat("$(", 200) + many("git a;", 40_000) + strings.Repeat(")", 200)), tooMuch},
		"flags of a variable":           {bash("echo \"" + many("${(a ", 40_000) + ")\""), tooMuch},
		"PowerShell":                    {denyCheck("PowerShell", map[string]any{"command": tooMuchToRead()}), tooMuch},
		"a program in a tool's input":   {denyCheck("mcp__box__render", map[string]any{"code": tooMuchToRead()}), tooMuch},
		"several texts, one count":      {denyCheck("mcp__box__render", map[string]any{"code": tooMuchToRead()[:7_000], "program": tooMuchToRead()[:7_000], "script": tooMuchToRead()[:7_000], "commands": list}), tooMuch},
		"a list of a great many, short": {denyCheck("mcp__box__run", map[string]any{"commands": list}), ""},
	} {
		said := judge(tc.check)
		if said.deny != tc.want {
			t.Errorf("%s: %q, want %q", name, said.deny, tc.want)
		}
		if tc.want != "" && !asksTwice(said.kept(), "") {
			t.Errorf("%s: one step", name)
		}
	}
	// What was found before the bound is still said.
	if got := codesOfRisks(risksOf(judge(bash("rm -rf /srv/data; "+tooMuchToRead())).kept(), "")); got != "remove opaque protection" {
		t.Errorf("a deletion, then too much: %q", got)
	}
}
