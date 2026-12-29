// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// The pictures of `molten browser` are files outside the project, read with the agent's own file tool, and Claude Code
// asks before it reads outside its folders (#3044). The run's --settings allows Read of that one folder: a permission
// rule, which gives no write access, never --add-dir, which does.

type generatedPermissions struct {
	Permissions struct {
		Allow                 []string `json:"allow"`
		Deny                  []string `json:"deny"`
		Ask                   []string `json:"ask"`
		DefaultMode           string   `json:"defaultMode"`
		AdditionalDirectories []string `json:"additionalDirectories"`
	} `json:"permissions"`
}

func picturesRuleOf(t *testing.T, dataDir string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the rule of a Windows path is tested on its own (TestClaudeAbsolutePattern)")
	}
	return "Read(/" + filepath.ToSlash(filepath.Join(dataDir, "molten", mcpbrowser.CaptureDirName)) + "/**)"
}

func permissionsOf(t *testing.T, plan LaunchPlan) generatedPermissions {
	t.Helper()
	var rtn generatedPermissions
	file := fileOf(plan, FileSettings)
	if file == nil {
		t.Fatalf("no generated settings: %+v", plan.Files)
	}
	if err := json.Unmarshal(file.Data, &rtn); err != nil {
		t.Fatalf("settings %s: %v", file.Data, err)
	}
	return rtn
}

func TestClaudePlanAllowsReadingThePicturesFolderAndNothingMore(t *testing.T) {
	tree := makeFakeTree(t)
	ctx := tree.browserCtx("fix it")
	plan, _, _ := planOf(t, ctx)
	want := picturesRuleOf(t, ctx.Env.DataDir)
	got := permissionsOf(t, plan)
	if !slices.Equal(got.Permissions.Allow, []string{want}) {
		t.Fatalf("allow %q, want only %q", got.Permissions.Allow, want)
	}
	if !strings.HasPrefix(want, "Read(//") || !strings.HasSuffix(want, "/molten/"+mcpbrowser.CaptureDirName+"/**)") {
		t.Fatalf("the rule reads the pictures' folder only, from the root of the filesystem: %q", want)
	}
	if len(got.Permissions.Deny)+len(got.Permissions.Ask) != 0 || got.Permissions.DefaultMode != "" || len(got.Permissions.AdditionalDirectories) != 0 {
		t.Fatalf("nothing else is set: %+v", got.Permissions)
	}
	args := plan.MakeArgs(fakePaths(plan))
	if slices.Contains(args, addDirFlag) || slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, addDirFlag+"=") }) {
		t.Fatalf("--add-dir also grants write access: %q", args)
	}
	item := itemOf(plan.Added, molten.IntegrationBrowserPictures)
	if item == nil || item.NameText == nil || item.NameText.Code == "" {
		t.Fatalf("the report says what was added, with its code for the companion: %+v", plan.Added)
	}
}

func TestClaudePicturesRuleJoinsTheUsersPermissionsOnceAndKeepsTheirs(t *testing.T) {
	tree := makeFakeTree(t)
	rule := picturesRuleOf(t, filepath.Join(tree.home, "data"))
	tree.write(t, filepath.Join(tree.project, "mine.json"),
		`{"permissions":{"allow":["Bash(ls:*)"],"deny":["Read(./.env)"],"ask":["Bash(git push:*)"],"defaultMode":"acceptEdits"},"model":"x"}`)
	plan, _, raw := planOf(t, tree.browserCtx("--settings", "mine.json", "-p", "hi"))
	got := permissionsOf(t, plan)
	if !slices.Equal(got.Permissions.Allow, []string{"Bash(ls:*)", rule}) {
		t.Fatalf("allow %q: theirs first, then the rule", got.Permissions.Allow)
	}
	if !slices.Equal(got.Permissions.Deny, []string{"Read(./.env)"}) || !slices.Equal(got.Permissions.Ask, []string{"Bash(git push:*)"}) || got.Permissions.DefaultMode != "acceptEdits" {
		t.Fatalf("their other rules and mode are kept: %+v", got.Permissions)
	}
	if string(raw["model"]) != `"x"` {
		t.Fatalf("their other keys are kept: %s", raw["model"])
	}

	tree.write(t, filepath.Join(tree.project, "already.json"), `{"permissions":{"allow":["`+rule+`"]}}`)
	plan, _, _ = planOf(t, tree.browserCtx("--settings", "already.json", "-p", "hi"))
	if got := permissionsOf(t, plan); !slices.Equal(got.Permissions.Allow, []string{rule}) {
		t.Fatalf("a rule they already allow is not repeated: %q", got.Permissions.Allow)
	}

	tree.write(t, filepath.Join(tree.project, "broken.json"), `{"permissions":"nope"}`)
	if _, err := (claudeAdapter{}).Plan(tree.browserCtx("--settings", "broken.json", "-p", "hi")); err == nil {
		t.Fatalf("permissions that cannot be read are an error, as hooks that cannot be read are")
	}
}

func TestClaudePicturesRuleIsNotAddedWithoutAReason(t *testing.T) {
	tree := makeFakeTree(t)
	hasRule := func(plan LaunchPlan) bool {
		file := fileOf(plan, FileSettings)
		return file != nil && strings.Contains(string(file.Data), `"permissions"`)
	}

	plan, _, _ := planOf(t, tree.ctx("fix it"))
	if hasRule(plan) || itemOf(plan.Added, molten.IntegrationBrowserPictures) != nil || itemOf(plan.Skipped, molten.IntegrationBrowserPictures) != nil {
		t.Fatalf("without MoltenTerm's molten there is no browser command and no rule: %+v", plan)
	}

	review := reviewCtx(tree.browserCtx("--permission-mode", "default"))
	plan, _, _ = planOf(t, review)
	if hasRule(plan) || itemOf(plan.Added, molten.IntegrationBrowserPictures) != nil {
		t.Fatalf("a review session browses nothing: %+v", plan)
	}

	noData := tree.browserCtx("fix it")
	noData.Env.DataDir = ""
	plan, _, _ = planOf(t, noData)
	if hasRule(plan) {
		t.Fatalf("no data folder, no folder to name: %+v", plan)
	}

	tree.write(t, tree.managed, `{"allowManagedPermissionRulesOnly":true}`)
	plan, _, _ = planOf(t, tree.browserCtx("fix it"))
	skipped := itemOf(plan.Skipped, molten.IntegrationBrowserPictures)
	if hasRule(plan) || skipped == nil || skipped.Reason == "" || skipped.ReasonText == nil || itemOf(plan.Added, molten.IntegrationBrowserPictures) != nil {
		t.Fatalf("an organization that allows only its own rules is told, and nothing is added: %+v", plan)
	}
}

func TestClaudePicturesRuleNeverNamesAFolderThatHoldsAPatternCharacter(t *testing.T) {
	for _, dir := range []string{"/data/[dev]", "/data/a*b", "/data/what?", "/data/{x}", "/data/!x", "/data/Finance (2024)", "/data/a)b", "/data/(a"} {
		if rule := claudePicturesRule(dir); rule != "" {
			t.Errorf("%q: the rule %q would match more than the folder, or none", dir, rule)
		}
	}
	for _, c := range RulePathSyntax {
		if c == '\\' && runtime.GOOS == "windows" {
			continue
		}
		if rule := claudePicturesRule("/data/a" + string(c) + "b"); rule != "" {
			t.Errorf("%q alone is syntax: %q", c, rule)
		}
	}
	if runtime.GOOS != "windows" {
		for _, dir := range []string{`/data/a\b`, `/data/a\ b`} {
			if rule := claudePicturesRule(dir); rule != "" {
				t.Errorf("%q: a backslash escapes in a rule, and the rule %q would name another folder", dir, rule)
			}
		}
	}
	tree := makeFakeTree(t)
	ctx := tree.browserCtx("fix it")
	ctx.Env.DataDir = "/data/[dev]"
	plan, _, _ := planOf(t, ctx)
	skipped := itemOf(plan.Skipped, molten.IntegrationBrowserPictures)
	if skipped == nil || itemOf(plan.Added, molten.IntegrationBrowserPictures) != nil || strings.Contains(string(fileOf(plan, FileSettings).Data), `"permissions"`) {
		t.Fatalf("the report says why: %+v", plan)
	}
}

// The real data folder is under "Application Support". Claude Code reads the path of a rule as a gitignore pattern, which
// keeps a space inside a pattern as it is (it drops only a trailing one), so the rule carries the space unescaped and
// unquoted. Checked against Claude Code 2.1.353 itself, in print mode with the manual permission mode and nobody to answer
// a prompt: a run with this rule in its --settings read a file under such a folder, and the same run without the rule was
// refused (its permission_denials named the Read).
func TestClaudePicturesRuleKeepsASpaceOfTheDataFolderAsItIs(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a Windows data folder is written with the drive's lower-case letter (TestClaudeAbsolutePattern)")
	}
	got := claudePicturesRule("/Users/ada/Library/Application Support/MoltenTerm")
	want := "Read(//Users/ada/Library/Application Support/MoltenTerm/molten/browser-captures/**)"
	if got != want {
		t.Fatalf("rule %q, want %q", got, want)
	}

	tree := makeFakeTree(t)
	ctx := tree.browserCtx("fix it")
	ctx.Env.DataDir = filepath.Join(tree.home, "Library", "Application Support", "MoltenTerm")
	plan, _, _ := planOf(t, ctx)
	allow := permissionsOf(t, plan).Permissions.Allow
	wantRule := picturesRuleOf(t, ctx.Env.DataDir)
	if !slices.Equal(allow, []string{wantRule}) || !strings.Contains(wantRule, "/Application Support/MoltenTerm/molten/") {
		t.Fatalf("allow %q, want only %q", allow, wantRule)
	}
	if itemOf(plan.Skipped, molten.IntegrationBrowserPictures) != nil || itemOf(plan.Added, molten.IntegrationBrowserPictures) == nil {
		t.Fatalf("a space is not a reason to leave the rule out: %+v", plan)
	}
}

func TestClaudeAbsolutePattern(t *testing.T) {
	for path, want := range map[string]string{
		"/home/ada/data/molten":     "//home/ada/data/molten",
		"C:/Users/ada/data/molten":  "//c/Users/ada/data/molten",
		"/Users/ada/Library/App Su": "//Users/ada/Library/App Su",
	} {
		if runtime.GOOS == "windows" && strings.HasPrefix(path, "/") {
			continue
		}
		if got := claudeAbsolutePattern(path); got != want {
			t.Errorf("%q: %q, want %q", path, got, want)
		}
	}
}
