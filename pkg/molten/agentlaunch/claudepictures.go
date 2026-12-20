// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Reading a picture of `molten browser` (#3044). A screenshot is a file MoltenTerm writes in <data>/molten/browser-captures,
// outside the project, and the agent reads it with its own file tool. Claude Code asks before it reads a file outside its
// folders, so without more the agent stops at every screenshot to wait for the developer. The run's --settings therefore
// allows Read of that one folder and nothing else: a permission rule, never --add-dir, which would also let the agent
// write there. It is the same rule form as any the user adds to their own settings (`Read(//absolute/path/**)`: `//`
// is the filesystem's root, https://code.claude.com/docs/en/permissions), and it merges with their rules.
//
// Codex needs no such rule: its sandbox modes read anywhere, and its approvals gate writes and commands, not reads.
// Kimi Code has no per-run injection to carry one.

var (
	browserPicturesPhrase   = say(uimsg.Make("integration.name.browserpictures"), "Read access to the pictures of the molten browser commands (their folder only)")
	managedPermissionsOnly  = say(uimsg.Make("integration.reason.managedpermissions"), "your organization's managed settings allow only their own permission rules")
	picturesFolderIsPattern = say(uimsg.Make("integration.reason.picturesfolderpattern"), "the data folder's path holds a character that a permission rule reads as a pattern")
)

// RulePathSyntax are the characters of a path that a rule would read as syntax instead of as the folder's name: the
// gitignore wildcards, classes and negation, the backslash that escapes, and the parentheses that close the rule. A space
// is not one of them: gitignore keeps a space inside a pattern as it is, and the folder's own name has some ("Application
// Support").
const RulePathSyntax = `*?[]{}!\()`

// claudePicturesRule is the permission rule that lets the agent read the pictures' folder, "" when no rule can name it
// safely: a path with a character of the rules' syntax would match more than the folder, or none.
func claudePicturesRule(dataDir string) string {
	dir := mcpbrowser.CaptureDir(dataDir)
	// On Windows the backslash is the separator, and the rule is written with slashes.
	if strings.ContainsAny(filepath.ToSlash(dir), RulePathSyntax) {
		return ""
	}
	return "Read(" + claudeAbsolutePattern(dir) + "/**)"
}

// claudeAbsolutePattern writes an absolute path the way Claude Code's rules read one from the filesystem's root: a second
// slash before the path, and a drive written as its lower-case letter on Windows (C:\data is //c/data).
func claudeAbsolutePattern(path string) string {
	p := filepath.ToSlash(filepath.Clean(path))
	if len(p) >= 2 && p[1] == ':' {
		p = "/" + strings.ToLower(p[:1]) + p[2:]
	}
	return "/" + p
}

// claudePermissionsWith is the `permissions` of the generated settings: the user's own from their --settings, whatever
// keys it holds (deny, ask, defaultMode...), with the rule added to the ones they allow, once.
func claudePermissionsWith(own json.RawMessage, rule string) (map[string]any, error) {
	permissions := map[string]any{}
	if len(own) > 0 {
		var theirs map[string]json.RawMessage
		if err := json.Unmarshal(own, &theirs); err != nil {
			return nil, errors.New("the permissions of your --settings could not be read")
		}
		for k, v := range theirs {
			permissions[k] = v
		}
	}
	var allow []any
	if raw, ok := permissions["allow"].(json.RawMessage); ok {
		var rules []json.RawMessage
		if err := json.Unmarshal(raw, &rules); err != nil {
			return nil, errors.New("the permissions of your --settings could not be read")
		}
		for _, r := range rules {
			var text string
			if json.Unmarshal(r, &text) == nil && text == rule {
				return permissions, nil
			}
			allow = append(allow, r)
		}
	}
	permissions["allow"] = append(allow, rule)
	return permissions, nil
}

// planClaudePictures returns the permission rule to add to the run's settings, or "" with the reason in Skipped. A run
// without MoltenTerm's molten command has no browser commands to bring a picture, and a review session is read-only and
// browses nothing: neither gets the rule.
func planClaudePictures(ctx LaunchContext, managed settingsSource, plan *LaunchPlan) string {
	if ctx.MoltenPath == "" || ctx.Env.DataDir == "" || isReviewSession(ctx) {
		return ""
	}
	skip := func(reason phrase) string {
		plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationBrowserPictures, browserPicturesPhrase, reason))
		return ""
	}
	if only, _ := managed.boolKey("allowManagedPermissionRulesOnly"); only {
		return skip(managedPermissionsOnly)
	}
	rule := claudePicturesRule(ctx.Env.DataDir)
	if rule == "" {
		return skip(picturesFolderIsPattern)
	}
	plan.Added = append(plan.Added, addedItem(molten.IntegrationBrowserPictures, browserPicturesPhrase))
	return rule
}
