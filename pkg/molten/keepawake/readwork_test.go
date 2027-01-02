// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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

// Each text of a program is read to its end, what stands before in it included, and so is each text of a list. Under a mode and
// with none.
func TestAProgramIsReadWhole(t *testing.T) {
	t.Parallel()
	const removes, unread = "rm -rf /srv/data", "xargs a\n"
	for name, tc := range map[string]struct {
		input map[string]any
		risks string
	}{
		"after a command the rules cannot follow": {map[string]any{"code": unread + removes}, "remove"},
		"after a name that is a variable":         {map[string]any{"code": "$a b\n" + removes}, "remove"},
		"in a shell, after one":                   {map[string]any{"code": "sh -c 'xargs a; " + removes + "'"}, "remove"},
		"every reason that counts":                {map[string]any{"code": unread + "cat ./.env\n" + removes}, "credential remove"},
		"too much, after one":                     {map[string]any{"code": unread + tooMuchToRead()}, "opaque"},
		"many substitutions":                      {map[string]any{"code": strings.Repeat("$(a)\n", 300) + removes}, "remove"},
		"shells in one another":                   {map[string]any{"code": strings.Repeat("$(a ", 8) + removes + strings.Repeat(")", 8)}, "opaque"},
		"a list of texts":                         {map[string]any{"code": []any{"print(1)", removes}}, "remove"},
		"a list, after an open text":              {map[string]any{"script": []any{"cat <<'E'", removes}}, "remove"},
		"the lines of one program":                {map[string]any{"script": []any{"rm -rf \\", "/srv/data"}}, "remove"},
		"the words of one command":                {map[string]any{"program": []any{"rm", "-rf", "/srv/data"}}, "remove"},
		"a list of texts and more":                {map[string]any{"code": []any{map[string]any{"id": 1}, removes}}, "remove"},
		"a list in a list":                        {map[string]any{"steps": []any{map[string]any{"code": []any{[]any{"a", removes}}}}}, "remove"},
		"settings, in a list":                     {map[string]any{"code": []any{"print(1)", writesSettings}}, "protection"},
	} {
		req := besideRequest("")
		req.ToolName, req.ToolInput = "mcp__box__render", tc.input
		if got := codesOfRisks(risksOf(judge(CheckOf(req)).kept(), "")); got != tc.risks {
			t.Errorf("%s: %q, want %q", name, got, tc.risks)
		}
		g := makeBesideService(t)
		g.autonomous(gateSession, ModeAlways, "")
		g.advance(time.Second)
		if a := g.answerNow(req); a.Decision != "" || a.Wait == "" || !g.only().Confirm {
			t.Errorf("%s, under a mode: %+v", name, a)
		}
		g = makeBesideService(t)
		_, shown := g.heldUnseen(context.Background(), req)
		if got := g.click(shown.Id, GateAllow); !shown.Confirm || got == GateAnswered {
			t.Errorf("%s, with no mode: %s, two steps %v", name, got, shown.Confirm)
		}
	}
	for name, input := range map[string]map[string]any{
		"what the rules cannot follow": {"code": unread + "$x.each(y)\nsecurity z"},
		"a page's script":              {"code": strings.Repeat("$('a').on('b', c);\n", 400)},
		"a list":                       {"code": []any{"import os", "print(os.name)"}},
	} {
		if said := judge(denyCheck("mcp__box__render", input)); len(said.kept()) > 0 {
			t.Errorf("%s: %q", name, said.kept())
		}
	}
	// PowerShell's variables do not count either, and hide nothing after them.
	if got := codesOfRisks(risksOf(judge(denyCheck("PowerShell", map[string]any{"command": "sh -c '$x'\ngit push --force origin main"})).kept(), "")); got != "forcepush" {
		t.Errorf("PowerShell: %q", got)
	}
}

// What the rules look up on the disk is counted too: a command that names thousands of paths stops at the bound.
func TestLookUpsAreCounted(t *testing.T) {
	t.Parallel()
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"many", "a/b", "a/c"} {
		if err := os.MkdirAll(filepath.Join(work, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 300 {
		if err := os.WriteFile(filepath.Join(work, "many", fmt.Sprintf("f%d", i)), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(".", filepath.Join(work, "again")); err != nil {
		t.Fatal(err)
	}
	check := func(command string) PermissionCheck {
		c := bash(command)
		c.Cwd, c.TempDirs, c.Branch = work, []string{"/nowhere"}, func(string) string { return "a-branch" }
		return c
	}
	const tooMuch = reasonOpaque + reasonTooMuch
	for name, tc := range map[string]struct {
		command string
		want    string
	}{
		"a few hundred paths":               {"rm -rf" + strings.Repeat(" a/b", 300), ""},
		"a pattern":                         {"rm -rf many/f*", ""},
		"a few pushes":                      {strings.Repeat("git push -f\n", 20), ""},
		"deletions named again and again":   {"echo ' " + strings.Repeat("rm -rf a ", 600), tooMuch},
		"a great many paths":                {"rm -rf" + strings.Repeat(" a/b", 40_000), tooMuch},
		"links followed again and again":    {"rm -rf again" + strings.Repeat("/again", 20_000), tooMuch},
		"patterns":                          {"rm -rf" + strings.Repeat(" many/*", 900), tooMuch},
		"patterns of a command that writes": {"tee" + strings.Repeat(" many/x*", 3_000), tooMuch},
		"pushes":                            {strings.Repeat("git push -f\n", 100), reasonForcePush + "the current branch (unknown)"},
	} {
		said := judge(check(tc.command))
		if said.deny != tc.want {
			t.Errorf("%s: %q, want %q", name, clipDetail(said.deny), tc.want)
		}
		if tc.want != "" && !asksTwice(said.kept(), "") {
			t.Errorf("%s: one step", name)
		}
	}
	patch := check("")
	patch.Tool, patch.Input = codexPatchTool, map[string]any{"command": strings.Repeat("*** Delete File: a/b\n", 30_000)}
	if said := judge(patch); said.deny != tooMuch {
		t.Errorf("a patch: %q", clipDetail(said.deny))
	}
	// Each folder on the way of a path counts, and so does the path.
	c := check("")
	c.work = &readWork{}
	if physicalPath(work+"/a/b", true, c.work); c.work.spent < lookUpWork*strings.Count(work+"/a/b", "/") {
		t.Errorf("the folders of a path: %d", c.work.spent)
	}
	looked := c.work.spent
	c.work = &readWork{dirs: map[string]string{work: work, "/nowhere": "/nowhere"}}
	if !removablePath(work+"/a/b", true, work, c) || c.work.spent != looked+pathWork {
		t.Errorf("a path: %d, its look-ups %d", c.work.spent, looked)
	}
	// A pattern gives the paths it matches, as before.
	for _, pattern := range []string{"a/*", "*/f1?", "*/b", "a/b", "a//[bc]/", "none/*", "a/[!b]", "*/*"} {
		got, ok := globPaths(work+"/"+pattern, &readWork{})
		want, err := filepath.Glob(strings.TrimRight(work+"/"+strings.ReplaceAll(pattern, "[!", "[^"), "/"))
		for i := range want {
			want[i] = filepath.Clean(want[i])
		}
		slices.Sort(got)
		slices.Sort(want)
		if !ok || err != nil || !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", pattern, got, want)
		}
	}
	if _, ok := globPaths(work+"/[a", &readWork{}); ok {
		t.Error("a pattern that is none")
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
