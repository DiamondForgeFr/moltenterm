// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"bytes"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// #3205, #3217: every place of the code that can approve an agent's request. What leaves the agent's sandbox, what the deny
// list keeps whatever the tool, a write to an agent's own protections and a command of an unknown tool are approved only by
// the developer's own click on that request, so each place either asks the rules first (AskReason, whose one reading is
// judge) or is that click. A new place fails TestEveryApprovalGoesThroughTheRules until it is written here; one that
// approves by itself must name what it reads of the rules, and read it before it approves. The click itself reads whether the
// request takes two steps and had its second one (#3221): TestOnlyTheWindowsRouteAnswersAndConfirms has who may click.

// approvalPlaces: "file: function" and how many approvals it writes, with what keeps the developer's own requests out.
var approvalPlaces = map[string]struct {
	writes int
	kept   string
	// rule: what a place that approves by itself reads of the rules, "" for a place that only carries an answer.
	rule string
}{
	// TestDecidePermissionAsksForWhatLeavesTheSandbox, TestACoffeeNeverApprovesWhatLeavesTheSandbox, TestNoModeApprovesWhatIsTheDevelopers.
	"pkg/molten/keepawake/approve.go: decideCovered": {1, "AskReason, which its callers give it", "ask"},
	// TestAnAutonomousSessionNeverApprovesWhatLeavesTheSandbox, TestNoModeApprovesWhatIsTheDevelopers.
	"pkg/molten/keepawake/approveroute.go: answerPermission": {1, "judge", "kept"},
	// TestAModeTurnedOnLeavesWhatLeavesTheSandboxHeld, TestAModeTurnedOnLeavesWhatIsTheDevelopersHeld.
	"pkg/molten/keepawake/gate.go: setMode": {1, "judge, and the entry's sandbox", "judge"},
	// What the developer clicked, or setMode: the answer to one request, with no rule for the next.
	"pkg/molten/keepawake/gate.go: answerOfDecision": {2, "the developer's click", ""},
	"pkg/molten/keepawake/gate.go: answer":           {1, "the developer's click, the second one when the request takes two", "confirmed"},
	// The log of what setMode allowed.
	"pkg/molten/keepawake/gateroute.go: logHeldApproval": {1, "a log", ""},
	// TestAutoApproveNeverLeavesTheSandbox, TestAutoApproveReadsTheSandboxOfTheRecordedAgent, TestAutoApproveLeavesWhatIsTheDevelopers.
	"pkg/molten/brokksession/permit.go: Ask": {1, "Judge", "Judge"},
	// What the developer clicked; "always" is refused: TestNothingThatLeavesTheSandboxIsAllowedForAlways, TestAutoApproveLeavesWhatIsTheDevelopers.
	"pkg/molten/brokksession/permit.go: answerOf": {3, "the developer's click", ""},
	"pkg/molten/brokksession/permit.go: answer":   {1, "the developer's click", ""},
	// PreToolUse of Codex: the decision says the hook does not block the call, which goes through Codex's approval after it.
	"pkg/molten/agenthook/heavyhook.go: CodexPreToolUseOutput": {1, "no approval", ""},
	// The hook prints the decision wavesrv gave.
	"cmd/wsh/cmd/wshcmd-molten-agentpermission.go: runAgentPermission": {2, "wavesrv's answer", ""},
}

// rulesRead: the functions that hand the rules' word on, and what each must read: a place above is only as good as these.
var rulesRead = map[string]string{
	"pkg/molten/keepawake/approve.go: AskReason":             "Judge",
	"pkg/molten/keepawake/approve.go: Judge":                 "judge",
	"pkg/molten/keepawake/approve.go: DecidePermission":      "AskReason",
	"pkg/molten/keepawake/approveroute.go: answerPermission": "judge",
	"pkg/molten/keepawake/gate.go: setMode":                  "judge judgeEntry long onlyAClick",
	"pkg/molten/keepawake/gate.go: answer":                   "answerableLocked Clipped confirmed",
	"pkg/molten/keepawake/gate.go: Open":                     "Clipped judgeEntry",
	"pkg/molten/keepawake/gateconfirm.go: Confirm":           "answerableLocked",
	"pkg/molten/keepawake/gateconfirm.go: judgeEntry":        "asksTwice risksOf",
	"pkg/molten/keepawake/denylist.go: judge":                "SandboxOf denyReason everyReason unknownToolReason protectionScan",
	"pkg/molten/keepawake/denylist.go: denyReason":           "ruleReason readWhole",
	"pkg/molten/keepawake/denylist.go: ruleReason":           "toolCommandReason",
}

// readsBefore tells whether a function names an identifier, before the first approval it writes when it writes one.
func readsBefore(fn *ast.FuncDecl, name string) bool {
	first := fn.End()
	read := token.NoPos
	ast.Inspect(fn.Body, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok {
			if approvingNames[id.Name] && id.Pos() < first {
				first = id.Pos()
			}
			if id.Name == name && !read.IsValid() {
				read = id.Pos()
			}
		}
		return true
	})
	return read.IsValid() && read < first
}

func funcOf(t *testing.T, root string, place string) *ast.FuncDecl {
	t.Helper()
	file, name, _ := strings.Cut(place, ": ")
	parsed, err := parser.ParseFile(token.NewFileSet(), filepath.Join(root, filepath.FromSlash(file)), nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, decl := range parsed.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Name.Name == name {
			return fn
		}
	}
	t.Fatalf("%s is gone", place)
	return nil
}

func TestEveryAutomaticApprovalReadsTheRulesFirst(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..")
	for place, known := range approvalPlaces {
		if known.rule != "" && !readsBefore(funcOf(t, root, place), known.rule) {
			t.Errorf("%s approves before it reads %s", place, known.rule)
		}
	}
	for place, names := range rulesRead {
		for _, name := range strings.Fields(names) {
			if !readsBefore(funcOf(t, root, place), name) {
				t.Errorf("%s no longer reads %s", place, name)
			}
		}
	}
	// decideCovered takes the reason from its callers: each of them has the rules' own.
	callers := 0
	for _, place := range []string{"pkg/molten/keepawake/approve.go: DecidePermission", "pkg/molten/keepawake/approveroute.go: answerPermission"} {
		if readsBefore(funcOf(t, root, place), "decideCovered") {
			callers++
		}
	}
	all := 0
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		all += strings.Count(string(data), "decideCovered(")
	}
	if callers != 2 || all != 3 {
		t.Errorf("decideCovered is named %d times, by %d known callers: a new caller must give it AskReason", all, callers)
	}
}

// rulePlaces: where a rule the agent suggested (addRules, updatedPermissions) can go back to it.
var rulePlaces = map[string]int{
	"pkg/molten/brokksession/permit.go: answerOf":                      1,
	"cmd/wsh/cmd/wshcmd-molten-agentpermission.go: runAgentPermission": 1,
}

var approvingNames = map[string]bool{"PermissionAllow": true, "GateAllow": true}

// The keys and the fields that hold a decision for an agent, or the rule that makes one.
var decisionKeys = map[string]bool{"Decision": true, "decision": true, "permissionDecision": true, "behavior": true, "Behavior": true}
var ruleKeys = map[string]bool{"Updated": true, "updatedPermissions": true, "UpdatedPermissions": true}

func keyName(e ast.Expr) string {
	switch k := e.(type) {
	case *ast.Ident:
		return k.Name
	case *ast.SelectorExpr:
		return k.Sel.Name
	case *ast.BasicLit:
		name, _ := strconv.Unquote(k.Value)
		return name
	case *ast.IndexExpr:
		return keyName(k.Index)
	}
	return ""
}

// approves tells whether a value written as a decision may be an allow: a constant that is one, "allow", or anything that is
// not written out (a variable, a field, a call), which could be one.
func approves(key string, value ast.Expr) bool {
	if !decisionKeys[key] {
		return false
	}
	switch v := value.(type) {
	case *ast.BasicLit:
		return v.Value == `"allow"`
	case *ast.Ident:
		return approvingNames[v.Name] || v.Obj != nil && v.Obj.Kind == ast.Var
	case *ast.SelectorExpr:
		return approvingNames[v.Sel.Name] || strings.EqualFold(v.Sel.Name, "decision")
	}
	return true
}

// The structs that carry a decision. Written without field names, a literal of one counts as an approval and as a rule
// whatever it holds: nothing tells its fields apart, so the code names them.
var decisionStructs = map[string]bool{
	"PermissionAnswer": true, "gateDecision": true, "permitAnswer": true, "permissionHookDecision": true,
	"GateAnswer": true, "PermitRequest": true,
}

// unnamedDecision tells whether a literal gives a decision by its place alone: in a struct that carries one, or, where the
// type is left out (the element of a list), by an approving constant.
func unnamedDecision(lit *ast.CompositeLit) bool {
	if len(lit.Elts) == 0 {
		return false
	}
	if _, named := lit.Elts[0].(*ast.KeyValueExpr); named {
		return false
	}
	if lit.Type != nil {
		return decisionStructs[keyName(lit.Type)]
	}
	for _, e := range lit.Elts {
		if approvingNames[keyName(e)] {
			return true
		}
	}
	return false
}

func TestEveryApprovalGoesThroughTheRules(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..")
	approvals, rules := map[string]int{}, map[string]int{}
	for _, dir := range []string{"pkg", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil || !concernsPermissions(data) {
				return err
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			return countApprovals(filepath.ToSlash(rel), data, approvals, rules)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for place, n := range approvals {
		if want := approvalPlaces[place].writes; n != want {
			t.Errorf("%s writes %d approvals of an agent's request, %d known: what AskReason keeps is the developer's alone, say here what keeps it out", place, n, want)
		}
	}
	for place := range approvalPlaces {
		if approvals[place] == 0 {
			t.Errorf("%s approves nothing any more: take it out of the list", place)
		}
	}
	for place, n := range rules {
		if n != rulePlaces[place] {
			t.Errorf("%s gives a suggested rule back to the agent %d times, %d known", place, n, rulePlaces[place])
		}
	}
	if len(rules) != len(rulePlaces) {
		t.Errorf("rules go back in %v", rules)
	}
}

// concernsPermissions: the file answers an agent's permission hook, in Go or in the hook's own words. Anything that could is
// read; a browser site's "allow" is not one.
func concernsPermissions(data []byte) bool {
	for _, word := range []string{"PermissionAnswer", "PermissionAllow", "gateDecision", "permissionDecision", "hookSpecificOutput", "PermissionRequest\"", "updatedPermissions"} {
		if bytes.Contains(data, []byte(word)) {
			return true
		}
	}
	return false
}

func countApprovals(rel string, data []byte, approvals map[string]int, rules map[string]int) error {
	file, err := parser.ParseFile(token.NewFileSet(), rel, data, 0)
	if err != nil {
		return err
	}
	for _, decl := range file.Decls {
		place := rel + ": "
		if fn, ok := decl.(*ast.FuncDecl); ok {
			place += fn.Name.Name
		}
		note := func(key string, value ast.Expr) {
			if approves(key, value) {
				approvals[place]++
			}
			if ruleKeys[key] {
				rules[place]++
			}
		}
		ast.Inspect(decl, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.KeyValueExpr:
				note(keyName(node.Key), node.Value)
			case *ast.CompositeLit:
				if unnamedDecision(node) {
					approvals[place]++
					rules[place]++
				}
			case *ast.AssignStmt:
				for i, left := range node.Lhs {
					if _, local := left.(*ast.Ident); !local && len(node.Lhs) == len(node.Rhs) {
						note(keyName(left), node.Rhs[i])
					}
				}
			}
			return true
		})
	}
	return nil
}

// The scan sees an approval however it is written.
func TestTheScanSeesAnApproval(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"a constant":       `return PermissionAnswer{Decision: PermissionAllow}`,
		"another package":  `return keepawake.PermissionAnswer{Decision: keepawake.PermissionAllow}`,
		"a text":           `return PermissionAnswer{Decision: "allow"}`,
		"a variable":       `d := pick(); return PermissionAnswer{Decision: d}`,
		"a field set":      `answer.Decision = PermissionAllow`,
		"the hook's words": `out["permissionDecision"] = "allow"`,
		"a gate's answer":  `e.answer <- gateDecision{decision: GateAllow}`,
		"no field names":   `e.answer <- gateDecision{GateAllow, nil}`,
		"no names, a text": `return permissionHookDecision{"allow", nil, "", nil}`,
		"no names, a list": `send([]gateDecision{{GateAllow, nil}})`,
		"no names, apart":  `return &keepawake.PermissionAnswer{pick(), "", nil, "", nil, "", 0, false}`,
		"a map":            `out := map[string]any{"behavior": "allow"}; print(out)`,
	} {
		approvals := map[string]int{}
		src := "package x\nfunc approve() {\n" + body + "\n}\n"
		if err := countApprovals("x.go", []byte(src), approvals, map[string]int{}); err != nil {
			t.Fatal(err)
		}
		if approvals["x.go: approve"] != 1 {
			t.Errorf("%s: not seen: %v", name, approvals)
		}
	}
	rules := map[string]int{}
	src := "package x\nfunc always() { return PermissionAnswer{Decision: PermissionDeny, Updated: s} }\n"
	approvals := map[string]int{}
	if err := countApprovals("x.go", []byte(src), approvals, rules); err != nil || rules["x.go: always"] != 1 || len(approvals) != 0 {
		t.Errorf("a rule: %v %v %v", rules, approvals, err)
	}
}
