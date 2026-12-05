// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mcpbrowser

import (
	"regexp"
	"sort"
	"strings"
	"testing"
)

// A page behind HTTP authentication asks the developer for a user name and a password in a dialog of the window (#2726).
// An agent that drives the tab only learns that it waits (SignInWaitingText): no tool of the server, and no command that is
// built from them, takes a credential for it, so an agent can neither answer the dialog nor bring a password into one.
var credentialName = regexp.MustCompile(`(?i)(pass(word|wd|phrase|code)?$|^pass|user(name)?$|^user|login|credential|secret|signin|sign_in|^auth|basic)`)

// propertyNames walks a JSON schema and returns the name of every property, however deep.
func propertyNames(node any, out *[]string) {
	switch v := node.(type) {
	case map[string]any:
		if props, ok := v["properties"].(map[string]any); ok {
			for name := range props {
				*out = append(*out, name)
			}
		}
		for _, child := range v {
			propertyNames(child, out)
		}
	case []any:
		for _, child := range v {
			propertyNames(child, out)
		}
	case []map[string]any:
		for _, child := range v {
			propertyNames(child, out)
		}
	}
}

// The guards below are only as good as the walk: it must find a credential property nested in a list of objects, and must
// leave the names the tools really use alone.
func TestTheCredentialWalkFindsAPropertyHoweverDeepItIs(t *testing.T) {
	schema := objectSchema(map[string]any{
		"tabId": tabIdProperty("to act on"),
		"actions": map[string]any{
			"type": "array",
			"items": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name":     map[string]any{"type": "string"},
					"Password": map[string]any{"type": "string"},
				},
			},
		},
	}, nil)
	var names []string
	propertyNames(schema, &names)
	sort.Strings(names)
	found := []string{}
	for _, name := range names {
		if credentialName.MatchString(name) {
			found = append(found, name)
		}
	}
	if strings.Join(found, ",") != "Password" {
		t.Fatalf("found %v among %v", found, names)
	}
	for _, name := range []string{"username", "user_name", "passwd", "login", "credentials", "secret", "auth_token", "basic_auth"} {
		if !credentialName.MatchString(name) {
			t.Errorf("%q must count as a credential", name)
		}
	}
	for _, name := range []string{"tabId", "text", "value", "ref", "query", "url", "message", "agent"} {
		if credentialName.MatchString(name) {
			t.Errorf("%q is an ordinary property", name)
		}
	}
}

func TestNoToolOfTheServerTakesACredential(t *testing.T) {
	tools := append(Tools(), AgentTools()...)
	if len(tools) < 10 {
		t.Fatalf("the walk covers every tool of the server, not %d", len(tools))
	}
	for _, tool := range tools {
		var names []string
		propertyNames(tool.InputSchema, &names)
		sort.Strings(names)
		for _, name := range names {
			if credentialName.MatchString(name) {
				t.Errorf("%s has a property %q that could carry a credential: an agent never gives one to a page's sign-in", tool.Name, name)
			}
		}
	}
}

func TestNoCommandOfTheBrowserTakesACredential(t *testing.T) {
	bindings := CliBindings()
	if len(bindings) == 0 {
		t.Fatalf("no bindings to walk")
	}
	for _, binding := range bindings {
		for _, arg := range binding.Args {
			if credentialName.MatchString(arg.Property) || credentialName.MatchString(arg.Name) {
				t.Errorf("%s: the argument %q could carry a credential", binding.Command, arg.Name)
			}
		}
		for _, flag := range binding.Flags {
			if credentialName.MatchString(flag.Property) || credentialName.MatchString(flag.Name) {
				t.Errorf("%s: the flag %q could carry a credential", binding.Command, flag.Name)
			}
		}
	}
}

func TestTheWaitingSentenceOffersNoWayToGiveACredential(t *testing.T) {
	text := strings.ToLower(SignInWaitingText)
	for _, want := range []string{"only the user can answer", "never gives credentials to an agent"} {
		if !strings.Contains(text, want) {
			t.Fatalf("the sentence must say %q: %s", want, SignInWaitingText)
		}
	}
	if ReuseWaitingStatus != "waiting for the developer" {
		t.Fatalf("the status the agent reads is the one tabs_create already uses: %q", ReuseWaitingStatus)
	}
}
