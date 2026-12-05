// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

// The hook's answer to Codex, checked against the hook schemas of the version MoltenTerm supports (codex-cli 0.163.0, from
// codex-rs/hooks/schema/generated of openai/codex at rust-v0.163.0, Apache-2.0; testdata/). Codex fails a PreToolUse hook
// whose output holds a field of its schema it does not support, and runs the call anyway: a wrong shape is a rewrite that
// silently does not happen.

func loadSchema(t *testing.T, name string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]any
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	return schema
}

// schemaErrors validates a decoded JSON value against the keywords the Codex schemas use: type, enum, const, properties,
// additionalProperties false, required, allOf and local $ref. A schema with none of them accepts any value.
func schemaErrors(root map[string]any, schema map[string]any, value any, at string) []string {
	if ref, ok := schema["$ref"].(string); ok {
		name, found := strings.CutPrefix(ref, "#/definitions/")
		defs, _ := root["definitions"].(map[string]any)
		target, _ := defs[name].(map[string]any)
		if !found || target == nil {
			return []string{at + ": unknown reference " + ref}
		}
		return schemaErrors(root, target, value, at)
	}
	var errs []string
	if parts, ok := schema["allOf"].([]any); ok {
		for _, part := range parts {
			sub, _ := part.(map[string]any)
			errs = append(errs, schemaErrors(root, sub, value, at)...)
		}
	}
	if want, ok := schema["type"]; ok && !hasJsonType(want, value) {
		errs = append(errs, fmt.Sprintf("%s: %v is not of type %v", at, value, want))
	}
	if enum, ok := schema["enum"].([]any); ok && !slices.Contains(enum, value) {
		errs = append(errs, fmt.Sprintf("%s: %v is not one of %v", at, value, enum))
	}
	if want, ok := schema["const"]; ok && want != value {
		errs = append(errs, fmt.Sprintf("%s: %v is not %v", at, value, want))
	}
	object, isObject := value.(map[string]any)
	if !isObject {
		return errs
	}
	props, _ := schema["properties"].(map[string]any)
	if required, ok := schema["required"].([]any); ok {
		for _, name := range required {
			if _, there := object[name.(string)]; !there {
				errs = append(errs, at+": "+name.(string)+" is required")
			}
		}
	}
	for name, v := range object {
		sub, known := props[name]
		if !known {
			if schema["additionalProperties"] == false {
				errs = append(errs, at+": "+name+" is not in the schema")
			}
			continue
		}
		switch s := sub.(type) {
		case map[string]any:
			errs = append(errs, schemaErrors(root, s, v, at+"."+name)...)
		case bool:
			if !s {
				errs = append(errs, at+"."+name+" is refused")
			}
		}
	}
	return errs
}

func hasJsonType(want any, value any) bool {
	var types []any
	switch w := want.(type) {
	case string:
		types = []any{w}
	case []any:
		types = w
	}
	for _, t := range types {
		switch t {
		case "string":
			if _, ok := value.(string); ok {
				return true
			}
		case "object":
			if _, ok := value.(map[string]any); ok {
				return true
			}
		case "boolean":
			if _, ok := value.(bool); ok {
				return true
			}
		case "null":
			if value == nil {
				return true
			}
		}
	}
	return false
}

func validatesAgainst(t *testing.T, schema map[string]any, out []byte) []string {
	t.Helper()
	var value any
	if err := json.Unmarshal(out, &value); err != nil {
		t.Fatalf("output %s: %v", out, err)
	}
	return schemaErrors(schema, schema, value, "$")
}

// codexPreToolUse is the input Codex 0.163.0 gives a PreToolUse hook for a shell call: every required field of its schema.
func codexPreToolUse(agentId string, command string) string {
	fields := map[string]any{
		"session_id": "0198f1a2-0000-7000-8000-000000000001", "turn_id": "turn-1", "transcript_path": nil, "cwd": "/work",
		"hook_event_name": "PreToolUse", "model": "gpt-5", "permission_mode": "default", "tool_name": "Bash",
		"tool_input": map[string]any{"command": command}, "tool_use_id": "call_1",
	}
	if agentId != "" {
		fields["agent_id"], fields["agent_type"] = agentId, "worker"
	}
	data, _ := json.Marshal(fields)
	return string(data)
}

func codexAnswer(t *testing.T, agentId string, command string, env Env) ([]byte, bool) {
	t.Helper()
	return CodexPreToolUseOutput(ReadHookInput(strings.NewReader(codexPreToolUse(agentId, command))), env)
}

func TestCodexInputsOfTheTestsAreInTheSchema(t *testing.T) {
	t.Parallel()
	input := loadSchema(t, "codex-0.163.0-pre-tool-use.command.input.schema.json")
	for _, agentId := range []string{"", "019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b"} {
		if errs := validatesAgainst(t, input, []byte(codexPreToolUse(agentId, "go test ./..."))); len(errs) != 0 {
			t.Errorf("the input the tests use is not Codex's: %v", errs)
		}
	}
}

// The output of a changed call is what Codex's schema says: permissionDecision allow with updatedInput, which Codex's
// parser takes only together. Nothing is denied and no other field of the schema is used.
func TestCodexRewriteMatchesTheHookSchema(t *testing.T) {
	t.Parallel()
	schema := loadSchema(t, "codex-0.163.0-pre-tool-use.command.output.schema.json")
	for _, agentId := range []string{"", "019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b"} {
		out, ok := codexAnswer(t, agentId, "cd x && go test ./... 2>&1 | tail -3", slotTestEnv(nil))
		if !ok {
			t.Fatalf("agent %q: nothing printed", agentId)
		}
		if errs := validatesAgainst(t, schema, out); len(errs) != 0 {
			t.Fatalf("%s\n%v", out, errs)
		}
		var parsed map[string]any
		if err := json.Unmarshal(out, &parsed); err != nil {
			t.Fatal(err)
		}
		if len(parsed) != 1 {
			t.Errorf("only hookSpecificOutput is set: %s", out)
		}
		h := parsed["hookSpecificOutput"].(map[string]any)
		if h["permissionDecision"] != "allow" || h["updatedInput"] == nil || h["permissionDecisionReason"] != nil {
			t.Errorf("a rewrite is allow with updatedInput, and nothing else: %s", out)
		}
		if _, ok := h["updatedInput"].(map[string]any)["command"].(string); !ok {
			t.Errorf("updatedInput must hold a string command: %s", out)
		}
	}
}

// Where the schema has no changed input, the hook adds a line for the model and changes nothing: the same hook, the same
// definition (Codex trusts a hook against it), never a refusal.
func TestCodexFallsBackToAContextLineWhereTheSchemaHasNoChangedInput(t *testing.T) {
	t.Parallel()
	current := loadSchema(t, "codex-0.163.0-pre-tool-use.command.output.schema.json")
	older := loadSchema(t, "codex-0.163.0-pre-tool-use.command.output.schema.json")
	defs := older["definitions"].(map[string]any)
	delete(defs["PreToolUseHookSpecificOutputWire"].(map[string]any)["properties"].(map[string]any), "updatedInput")

	rewrite, _ := codexAnswer(t, "", "go test ./...", slotTestEnv(nil))
	if errs := validatesAgainst(t, older, rewrite); len(errs) == 0 {
		t.Fatal("a schema without updatedInput accepts the rewrite: the test does not tell the two schemas apart")
	}
	ask, ok := codexAnswer(t, "", "go test ./...", slotTestEnv(map[string]string{SlotHookEnvVar: SlotHookContext}))
	if !ok {
		t.Fatal("nothing printed")
	}
	for name, schema := range map[string]map[string]any{"0.163.0": current, "without updatedInput": older} {
		if errs := validatesAgainst(t, schema, ask); len(errs) != 0 {
			t.Errorf("%s: %s\n%v", name, ask, errs)
		}
	}
	var parsed struct {
		HookSpecificOutput map[string]any `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(ask, &parsed); err != nil {
		t.Fatal(err)
	}
	h := parsed.HookSpecificOutput
	if h["permissionDecision"] != nil || h["updatedInput"] != nil || h["additionalContext"] == nil {
		t.Errorf("the line is context alone: %s", ask)
	}
}

// Whatever the call, nothing the hook prints is a denial or a block.
func TestCodexNeverDenies(t *testing.T) {
	t.Parallel()
	commands := []string{"go test ./...", "git status", "rm -rf /", "npx playwright test", "molten slot run -- go test", "go test 'x", ""}
	envs := []Env{slotTestEnv(nil), slotTestEnv(map[string]string{SlotHookEnvVar: SlotHookContext}), slotTestEnvWithoutMolten(), slotTestEnv(map[string]string{"MOLTEN_SLOT": "s1"})}
	for _, command := range commands {
		for _, env := range envs {
			out, ok := codexAnswer(t, "", command, env)
			if !ok {
				continue
			}
			text := string(out)
			for _, banned := range []string{`"deny"`, `"ask"`, `"block"`, `"decision"`, `"continue"`, `"stopReason"`, `"suppressOutput"`} {
				if strings.Contains(text, banned) {
					t.Errorf("%q printed %s", command, out)
				}
			}
		}
	}
}
