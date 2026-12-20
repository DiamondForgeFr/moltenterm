// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mcpbrowser

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

// The guard of #2596 and #3044: the command line and the MCP server are two adapters of one set of tools, so every tool
// of the server has its command, every computer action has its own, every input property of a tool can be given from the
// command line, and a command can only ask for what its tool takes. A tool, an action or a property that exists on one
// side and not the other fails here.

func serverToolNames() []string {
	var names []string
	for _, t := range BrowserSpec().Tools {
		names = append(names, t.Name)
	}
	return names
}

func TestEveryToolOfTheServerHasACommand(t *testing.T) {
	t.Parallel()
	commands := map[string]string{}
	byTool := map[string][]CliBinding{}
	for _, b := range CliBindings() {
		if b.Command == "" {
			t.Errorf("%s is bound without a command: every tool of the server has one", b.Tool)
			continue
		}
		if other, dup := commands[b.Command]; dup {
			t.Errorf("`molten %s` runs both %s and %s", b.Command, other, b.Tool)
		}
		commands[b.Command] = b.Tool
		byTool[b.Tool] = append(byTool[b.Tool], b)
	}
	for _, name := range serverToolNames() {
		if len(byTool[name]) == 0 {
			t.Errorf("the tool %s has no CLI command: bind it in CliBindings", name)
		}
		delete(byTool, name)
	}
	for name := range byTool {
		t.Errorf("a binding names %s, which is no tool of the server", name)
	}
}

func TestEveryComputerActionHasItsOwnCommand(t *testing.T) {
	t.Parallel()
	byAction := map[string][]string{}
	for _, b := range CliBindings() {
		if b.Tool != ToolComputer {
			if _, fixed := b.Fixed["action"]; fixed {
				t.Errorf("%s fixes an action, which only the computer tool has", b.Command)
			}
			continue
		}
		action, _ := b.Fixed["action"].(string)
		if action == "" {
			t.Errorf("`molten %s` runs the computer tool without an action", b.Command)
		}
		byAction[action] = append(byAction[action], b.Command)
	}
	for _, action := range ComputerActions() {
		switch len(byAction[action]) {
		case 0:
			t.Errorf("the computer action %s has no CLI command: bind it in CliBindings", action)
		case 1:
		default:
			t.Errorf("the computer action %s has several commands: %v", action, byAction[action])
		}
		delete(byAction, action)
	}
	for action := range byAction {
		t.Errorf("a command fixes the action %q, which the computer tool does not have", action)
	}
	prop, _ := CliProperty(ToolComputer, "action")
	if got, _ := prop["enum"].([]string); !slices.Equal(got, ComputerActions()) {
		t.Errorf("the tool's action enum %v is not ComputerActions %v", got, ComputerActions())
	}
}

// The properties no command gives, each with its reason: the test fails for any other.
var propertiesGivenByNoCommand = map[string]string{
	ToolComputer + ".action_summary":  "accepted for compatibility with Claude in Chrome; the developer's bar shows MoltenTerm's own description",
	ToolFormInput + ".action_summary": "accepted for compatibility with Claude in Chrome; the developer's bar shows MoltenTerm's own description",
}

func TestEveryInputPropertyOfAToolCanBeGivenFromItsCommand(t *testing.T) {
	t.Parallel()
	given := map[string]bool{}
	for _, b := range CliBindings() {
		if b.Existing {
			continue
		}
		for _, arg := range b.Args {
			given[b.Tool+"."+arg.Property] = true
			if arg.Alt != "" {
				given[b.Tool+"."+arg.Alt] = true
			}
		}
		for _, f := range b.Flags {
			given[b.Tool+"."+f.Property] = true
		}
		for property := range b.Fixed {
			given[b.Tool+"."+property] = true
		}
		if _, ok := CliProperty(b.Tool, "tabId"); ok && CliTakesTab(b) {
			given[b.Tool+".tabId"] = true
		}
	}
	for _, def := range Tools() {
		props, _ := def.InputSchema["properties"].(map[string]any)
		for property := range props {
			key := def.Name + "." + property
			switch {
			case given[key] && propertiesGivenByNoCommand[key] != "":
				t.Errorf("%s is given by a command and listed as given by none", key)
			case !given[key] && propertiesGivenByNoCommand[key] == "":
				t.Errorf("the property %s of %s has no argument or flag in any command: give it one in CliBindings", property, def.Name)
			}
			delete(given, key)
		}
	}
	for key := range given {
		t.Errorf("a command fills %s, which is no input property of the tool", key)
	}
	for key, reason := range propertiesGivenByNoCommand {
		tool, property, _ := strings.Cut(key, ".")
		if _, ok := CliProperty(tool, property); !ok || len(strings.Fields(reason)) < 8 {
			t.Errorf("%s is listed as given by no command: it must be a property of the tool, with a reason in a sentence", key)
		}
	}
}

func TestCommandsAskOnlyForWhatTheirToolTakes(t *testing.T) {
	t.Parallel()
	for _, b := range CliBindings() {
		if b.Existing {
			continue
		}
		if !strings.HasPrefix(b.Command, CliGroup+" ") {
			t.Errorf("%s: a command of the browser group starts with %q", b.Command, CliGroup)
		}
		if b.Short == "" {
			t.Errorf("%s: a command needs its help", b.Command)
		}
		for property, value := range b.Fixed {
			prop, ok := CliProperty(b.Tool, property)
			if !ok {
				t.Errorf("%s: %s is no input property of %s", b.Command, property, b.Tool)
				continue
			}
			if _, isString := value.(string); isString && prop["type"] != "string" {
				t.Errorf("%s: %s is fixed to a text, and is %v", b.Command, property, prop["type"])
			}
		}
		rest := false
		for i, arg := range b.Args {
			if rest {
				t.Errorf("%s: no argument follows the one that takes the rest", b.Command)
			}
			rest = arg.Rest
			if arg.Optional && i < len(b.Args)-1 && !b.Args[i+1].Optional {
				t.Errorf("%s: a required argument follows an optional one", b.Command)
			}
			if arg.File {
				if prop, ok := CliProperty(b.Tool, arg.Property); !ok || prop["type"] != "array" {
					t.Errorf("%s: a file holds a list, %s is %v", b.Command, arg.Property, prop["type"])
				}
				continue
			}
			for _, property := range []string{arg.Property, arg.Alt} {
				if property == "" {
					continue
				}
				prop, ok := CliProperty(b.Tool, property)
				if !ok {
					t.Errorf("%s: %s is no input property of %s", b.Command, property, b.Tool)
					continue
				}
				switch cliSchemaType(b.Tool, property) {
				case "integer", "string", "number", "array", "union":
				default:
					t.Errorf("%s: argument %s has type %v, a command line carries text, numbers or lists of them", b.Command, property, prop["type"])
				}
				if CliUsage(b.Tool, property) == "" {
					t.Errorf("%s: %s has no description to show", b.Command, property)
				}
			}
		}
		for _, f := range b.Flags {
			prop, ok := CliProperty(b.Tool, f.Property)
			if !ok {
				t.Errorf("%s: --%s fills %s, which is no input property of %s", b.Command, f.Name, f.Property, b.Tool)
				continue
			}
			if f.Value != nil && CliFlagKind(b, f) != "bool" {
				t.Errorf("%s: --%s fixes a value and must take none", b.Command, f.Name)
			}
			if f.Value == nil && prop["type"] != "boolean" && prop["type"] != "string" && prop["type"] != "number" && prop["type"] != "array" {
				t.Errorf("%s: --%s fills %s of type %v", b.Command, f.Name, f.Property, prop["type"])
			}
			if CliFlagUsage(b, f) == "" {
				t.Errorf("%s: --%s has no description to show", b.Command, f.Name)
			}
		}
	}
}

func TestOnlyTheCommandsThatCanBringAPictureForgetItAfterRead(t *testing.T) {
	t.Parallel()
	pictures := map[string]bool{}
	for _, b := range CliBindings() {
		if b.Pictures {
			pictures[b.Command] = true
		}
	}
	for _, want := range []string{"browser screenshot", "browser zoom", "browser batch"} {
		if !pictures[want] {
			t.Errorf("`molten %s` can bring a picture back and has no --%s", want, CliForgetAfterReadFlag)
		}
		delete(pictures, want)
	}
	for command := range pictures {
		t.Errorf("`molten %s` brings no picture back", command)
	}
}

// The forget command names the commands that bring a picture back, and its syntax carries its switches, both written from
// the bindings and from its own entry: nothing in the help, the guide or the command is a copy.
func TestTheForgetCommandNamesThePictureCommandsAndItsSwitchesFromItsEntry(t *testing.T) {
	t.Parallel()
	words := CliPictureCommandWords()
	if words != "screenshot, zoom or batch" {
		t.Errorf("the picture commands read as %q", words)
	}
	var forget CliOnly
	for _, only := range CliOnlyCommands() {
		if only.Command == "browser forget" {
			forget = only
		}
	}
	if forget.Command == "" || !strings.Contains(forget.Short, words) {
		t.Fatalf("the forget command names %q: %+v", words, forget)
	}
	if len(forget.Switches) != 1 || forget.Switches[0].Name != CliForgetAllFlag || forget.Switches[0].Usage == "" {
		t.Fatalf("the forget command's switches: %+v", forget.Switches)
	}
	if got, want := CliOnlySyntax(forget), "browser forget [file...] [--all]"; got != want {
		t.Errorf("syntax %q, want %q", got, want)
	}
}

func TestTheCommandLineRunsEveryBrowserToolAndNothingElse(t *testing.T) {
	t.Parallel()
	for _, def := range Tools() {
		if !CliTool(def.Name) {
			t.Errorf("the browser tool %s has no command", def.Name)
		}
	}
	for _, name := range []string{ToolListAgents, ToolSendToAgent, "", "unknown", "left_click"} {
		if CliTool(name) {
			t.Errorf("%s has no command built from it here: the command line must refuse it", name)
		}
	}
}

func TestCliArgsTypeWhatTheCommandLineGave(t *testing.T) {
	t.Parallel()
	read, _ := CliBindingFor("browser read")
	open, _ := CliBindingFor("browser open")
	got, err := CliArgs(read, []string{"7"}, nil)
	if err != nil || string(got) != `{"tabId":7}` {
		t.Fatalf("a tab number is an integer: %s %v", got, err)
	}
	for _, bad := range []string{"x", "0", "-2", "1.5", ""} {
		if _, err := CliArgs(read, []string{bad}, nil); err == nil {
			t.Errorf("%q is not a tab number", bad)
		}
	}
	if _, err := CliArgs(read, []string{"1", "2"}, nil); err == nil {
		t.Errorf("read takes one tab")
	}
	got, err = CliArgs(open, []string{"https://example.com/a"}, map[string]string{"new-tab": "true", "reload": "true", "other": "true"})
	var parsed map[string]any
	if err != nil || json.Unmarshal(got, &parsed) != nil || parsed["url"] != "https://example.com/a" || parsed["newTab"] != true || parsed["reload"] != true || len(parsed) != 3 {
		t.Fatalf("flags set the tool's own properties: %s %v", got, err)
	}
	got, _ = CliArgs(open, []string{"example.com"}, nil)
	if string(got) != `{"url":"example.com"}` {
		t.Fatalf("a flag that is not set sends nothing: %s", got)
	}
}

func TestComputerCommandsSendTheirActionAndTheirTargets(t *testing.T) {
	t.Parallel()
	cases := []struct {
		command    string
		positional []string
		flags      map[string]string
		want       string
	}{
		{"browser click", []string{"120,340"}, map[string]string{"tab": "3"}, `{"action":"left_click","coordinate":[120,340],"tabId":3}`},
		{"browser click", []string{"ref_12"}, map[string]string{"modifiers": "cmd+shift"}, `{"action":"left_click","modifiers":"cmd+shift","ref":"ref_12"}`},
		{"browser click", []string{" 12.5 , 9 "}, nil, `{"action":"left_click","coordinate":[12.5,9]}`},
		{"browser right-click", []string{"ref_1"}, nil, `{"action":"right_click","ref":"ref_1"}`},
		{"browser double-click", []string{"5,6"}, nil, `{"action":"double_click","coordinate":[5,6]}`},
		{"browser triple-click", []string{"5,6"}, nil, `{"action":"triple_click","coordinate":[5,6]}`},
		{"browser hover", []string{"ref_3"}, nil, `{"action":"hover","ref":"ref_3"}`},
		{"browser scroll", []string{"down"}, nil, `{"action":"scroll","scroll_direction":"down"}`},
		{"browser scroll", []string{"up", "400,300"}, map[string]string{"amount": "5"}, `{"action":"scroll","coordinate":[400,300],"scroll_amount":5,"scroll_direction":"up"}`},
		{"browser scroll-to", []string{"ref_9"}, nil, `{"action":"scroll_to","ref":"ref_9"}`},
		{"browser key", []string{"Backspace", "Backspace", "Enter"}, map[string]string{"repeat": "2"}, `{"action":"key","repeat":2,"text":"Backspace Backspace Enter"}`},
		{"browser type", []string{"hello", "world"}, nil, `{"action":"type","text":"hello world"}`},
		{"browser type", []string{"two  spaces"}, nil, `{"action":"type","text":"two  spaces"}`},
		{"browser drag", []string{"10,20", "30,40"}, nil, `{"action":"left_click_drag","coordinate":[30,40],"start_coordinate":[10,20]}`},
		{"browser screenshot", nil, map[string]string{"scale": "0.5"}, `{"action":"screenshot","scale":0.5}`},
		{"browser zoom", []string{"0,0,200,100"}, nil, `{"action":"zoom","region":[0,0,200,100]}`},
		{"browser wait", []string{"2.5"}, nil, `{"action":"wait","duration":2.5}`},
	}
	for _, c := range cases {
		b, ok := CliBindingFor(c.command)
		if !ok {
			t.Fatalf("no command %s", c.command)
		}
		got, err := CliArgs(b, c.positional, c.flags)
		if err != nil || string(got) != c.want {
			t.Errorf("%s %v %v sends %s (%v), want %s", c.command, c.positional, c.flags, got, err, c.want)
		}
	}
}

func TestOtherCommandsSendTheirProperties(t *testing.T) {
	t.Parallel()
	cases := []struct {
		command    string
		positional []string
		flags      map[string]string
		want       string
	}{
		{"browser navigate", []string{"reload"}, map[string]string{"tab": "4"}, `{"tabId":4,"url":"reload"}`},
		{"browser navigate", []string{"https://example.com/a"}, nil, `{"url":"https://example.com/a"}`},
		{"browser elements", nil, map[string]string{"interactive": "true", "depth": "4", "ref": "ref_2", "max-chars": "2000", "tab": "2"},
			`{"depth":4,"filter":"interactive","max_chars":2000,"ref_id":"ref_2","tabId":2}`},
		{"browser find", []string{"sign", "in", "button"}, nil, `{"query":"sign in button"}`},
		{"browser form-input", []string{"ref_7", "Ada", "Lovelace"}, nil, `{"ref":"ref_7","value":"Ada Lovelace"}`},
		{"browser form-input", []string{"ref_8"}, map[string]string{"check": "true"}, `{"ref":"ref_8","value":true}`},
		{"browser form-input", []string{"ref_8"}, map[string]string{"uncheck": "true"}, `{"ref":"ref_8","value":false}`},
		{"browser form-input", []string{"ref_9", "true"}, nil, `{"ref":"ref_9","value":"true"}`},
		{"browser resize", []string{"390", "844"}, nil, `{"height":844,"width":390}`},
		{"browser show", nil, map[string]string{"tab": "6"}, `{"tabId":6}`},
	}
	for _, c := range cases {
		b, _ := CliBindingFor(c.command)
		got, err := CliArgs(b, c.positional, c.flags)
		if err != nil || string(got) != c.want {
			t.Errorf("%s %v %v sends %s (%v), want %s", c.command, c.positional, c.flags, got, err, c.want)
		}
	}
}

func TestCommandLineValuesAreNumbersWhereTheToolTakesNumbers(t *testing.T) {
	t.Parallel()
	for command, bad := range map[string][]string{
		"browser wait":   {"soon"},
		"browser resize": {"wide", "10"},
		"browser zoom":   {"1,2,x,4"},
		"browser drag":   {"1,2", "up"},
	} {
		b, _ := CliBindingFor(command)
		if _, err := CliArgs(b, bad, nil); err == nil {
			t.Errorf("%s %v must be refused before it reaches the tool", command, bad)
		}
	}
	click, _ := CliBindingFor("browser click")
	if _, err := CliArgs(click, []string{"ref_1"}, map[string]string{"tab": "x"}); err == nil {
		t.Errorf("--tab takes the number of one of your tabs")
	}
	scroll, _ := CliBindingFor("browser scroll")
	if _, err := CliArgs(scroll, []string{"down"}, map[string]string{"amount": "many"}); err == nil {
		t.Errorf("--amount takes a number")
	}
}

func TestCommandsTakeTheArgumentsOfTheirToolsAndNoOthers(t *testing.T) {
	t.Parallel()
	find, _ := CliBindingFor("browser find")
	click, _ := CliBindingFor("browser click")
	screenshot, _ := CliBindingFor("browser screenshot")
	for _, c := range []struct {
		b    CliBinding
		args []string
	}{{find, nil}, {click, nil}, {click, []string{"1,2", "3,4"}}, {screenshot, []string{"extra"}}} {
		if _, err := CliArgs(c.b, c.args, nil); err == nil {
			t.Errorf("%s %v must be refused", c.b.Command, c.args)
		}
	}
	read, _ := CliBindingFor("browser read")
	if _, err := CliArgs(read, []string{"2"}, map[string]string{"tab": "3"}); err == nil {
		t.Errorf("a tab named twice, differently, is refused")
	}
	if _, err := CliArgs(read, []string{"3"}, map[string]string{"tab": "3"}); err != nil {
		t.Errorf("a tab named twice, alike, is the same tab: %v", err)
	}
}

func TestBatchStepsComeFromAJsonListOrItsObject(t *testing.T) {
	t.Parallel()
	list := `[{"name":"find","input":{"query":"search box"}},{"name":"computer","input":{"action":"type","text":"hi"}},{"name":"tabs_context"},{"name":"tabs_create","input":{"url":"example.com"}}]`
	for _, text := range []string{list, `{"actions":` + list + `}`, "\n  " + list + "\n"} {
		actions, err := CliBatchActions(text)
		if err != nil || len(actions) != 4 {
			t.Fatalf("%q: %v %v", text, actions, err)
		}
	}
	for _, bad := range []string{"", "  ", "not json", `{"steps":[]}`, `[{"name":`, `{"actions":"x"}`} {
		if _, err := CliBatchActions(bad); err == nil {
			t.Errorf("%q is no batch", bad)
		}
	}
	batch, _ := CliBindingFor("browser batch")
	raw, err := CliArgs(batch, []string{list}, map[string]string{"tab": "5"})
	if err != nil {
		t.Fatal(err)
	}
	var input struct {
		Actions []struct {
			Name  string         `json:"name"`
			Input map[string]any `json:"input"`
		} `json:"actions"`
	}
	if err := json.Unmarshal(raw, &input); err != nil || len(input.Actions) != 4 {
		t.Fatalf("%s %v", raw, err)
	}
	for i, wantTab := range []bool{true, true, false, false} {
		if _, has := input.Actions[i].Input["tabId"]; has != wantTab {
			t.Errorf("step %d (%s): the default tab goes to the steps that act on a tab only: %v", i+1, input.Actions[i].Name, input.Actions[i].Input)
		}
	}
	own, _ := CliArgs(batch, []string{`[{"name":"find","input":{"tabId":9,"query":"x"}}]`}, map[string]string{"tab": "5"})
	if !strings.Contains(string(own), `"tabId":9`) || strings.Contains(string(own), `"tabId":5`) {
		t.Errorf("a step's own tab wins over --tab: %s", own)
	}
	bare, _ := CliArgs(batch, []string{list}, nil)
	if strings.Contains(string(bare), `"tabId"`) {
		t.Errorf("without --tab the steps are sent as they are: %s", bare)
	}
}

func TestSyntaxAndUsageComeFromTheBindings(t *testing.T) {
	t.Parallel()
	want := map[string]string{
		"browser list":       "browser list [--create-if-empty]",
		"browser open":       "browser open <url|path> [--new-tab] [--reload]",
		"browser read":       "browser read [tab]",
		"browser click":      "browser click <x,y|ref> [--tab <n>] [--modifiers <modifiers>]",
		"browser scroll":     "browser scroll <direction> [x,y] [--tab <n>] [--amount <amount>] [--modifiers <modifiers>]",
		"browser type":       "browser type <text...> [--tab <n>]",
		"browser screenshot": "browser screenshot [--tab <n>] [--scale <scale>] [--forget-after-read]",
		"browser form-input": "browser form-input <ref> [value...] [--tab <n>] [--check] [--uncheck]",
		"browser batch":      "browser batch [file|-] [--tab <n>] [--forget-after-read]",
	}
	for command, syntax := range want {
		b, ok := CliBindingFor(command)
		if !ok {
			t.Fatalf("no command %s", command)
		}
		if got := CliSyntax(b); got != syntax {
			t.Errorf("syntax of %s: %q, want %q", command, got, syntax)
		}
	}
}
