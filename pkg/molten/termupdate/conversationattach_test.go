// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// FR-CONV-003 (#3070), AC-9 and the "/" list: the commands a session has, the files an @ can name. Nothing here is typed by
// the lists themselves; they only answer the window, and typeConversation reads the same list again before it types a command.

func sessionList(cmds ...SlashCommand) func(agent string, cwd string) []SlashCommand {
	return func(agent string, cwd string) []SlashCommand {
		if cwd != "/work/agent" {
			return nil
		}
		return cmds
	}
}

var ownCommands = []SlashCommand{
	{Name: "/deploy", Description: "Deploy the staging build", Source: SlashSourceCommand, Scope: "project"},
	{Name: "/standup", Source: SlashSourceCommand, Scope: "user"},
	{Name: "/design:critique", Description: "Critique a screen", Source: SlashSourceCommand, Scope: "plugin", Plugin: "design"},
	{Name: "/review-notes", Source: SlashSourceSkill, Scope: "project"},
	{Name: "/model", Description: "A command named like the agent's own", Source: SlashSourceCommand, Scope: "project"},
}

func TestACommandTheSessionHasIsTypedAsACommand(t *testing.T) {
	for _, tc := range []struct {
		text string
		kind string
	}{
		{"/deploy now", KindSlash},
		{"/deploy", KindMenu},
		{"/design:critique the login page", KindSlash},
		{"/review-notes", KindMenu},
	} {
		f := convTerm()
		out := convSend(convUpdater(f, func(env *Env) { env.SessionCommands = sessionList(ownCommands...) }), tc.text)
		if out.Result != InputSent || out.Kind != tc.kind || typedKeys(f) != tc.text+"|\r" {
			t.Errorf("%q: got %+v, typed %q", tc.text, out, typedKeys(f))
		}
	}
}

// A command in neither list stays refused: the one the session lacks, a prefix of one it has, another case, a command with
// a line feed, a command of another folder's session.
func TestACommandOfNeitherListIsStillRefused(t *testing.T) {
	for _, text := range []string{
		"/nope", "/depl", "/deployx now", "/Deploy now", "/DEPLOY", "/deploy\nand then rewrite it", "/standup/extra",
		"/design critique", "/sf-workflow status", "//deploy",
	} {
		f := convTerm()
		out := convSend(convUpdater(f, func(env *Env) { env.SessionCommands = sessionList(ownCommands...) }), text)
		if out.Result != InputRefused || out.Reason != InputReasonSlashStart || typedKeys(f) != "" {
			t.Errorf("%q: got %+v, typed %q", text, out, typedKeys(f))
		}
	}
	f := convTerm()
	out := convSend(convUpdater(f, func(env *Env) {
		env.SessionCommands = func(agent string, cwd string) []SlashCommand { return nil }
	}), "/deploy now")
	if out.Reason != InputReasonSlashStart || typedKeys(f) != "" {
		t.Fatalf("a session without commands: %+v", out)
	}
}

// The read follows the terminal's own folder, never one the window names.
func TestTheSessionsCommandsAreReadForTheAgentsOwnFolder(t *testing.T) {
	var asked []string
	f := convTerm()
	u := convUpdater(f, func(env *Env) {
		env.SessionCommands = func(agent string, cwd string) []SlashCommand {
			asked = append(asked, agent+"@"+cwd)
			return ownCommands
		}
	})
	convSend(u, "/deploy now")
	u.ConversationSlash(context.Background(), ConversationSlashRequest{BlockId: "b1"})
	for _, got := range asked {
		if got != "claude@/work/agent" {
			t.Errorf("read %q", got)
		}
	}
	if len(asked) != 2 {
		t.Fatalf("read %v", asked)
	}
}

func TestTheSlashListHoldsTheViewsCommandsThenTheSessions(t *testing.T) {
	f := convTerm()
	u := convUpdater(f, func(env *Env) { env.SessionCommands = sessionList(ownCommands...) })
	res := u.ConversationSlash(context.Background(), ConversationSlashRequest{BlockId: "b1"})
	if res.Result != AttachOk {
		t.Fatalf("got %+v", res)
	}
	byName := map[string]SlashCommand{}
	var order []string
	for _, c := range res.Commands {
		if _, dup := byName[strings.ToLower(c.Name)]; dup {
			t.Errorf("%s is listed twice", c.Name)
		}
		byName[strings.ToLower(c.Name)] = c
		order = append(order, c.Name)
	}
	if c := byName["/compact"]; c.Source != SlashSourceBuiltin || c.Opens != "" {
		t.Errorf("/compact: %+v", c)
	}
	if c := byName["/resume"]; c.Source != SlashSourceBuiltin || c.Opens != KindMenu {
		t.Errorf("/resume: %+v", c)
	}
	if c := byName["/deploy"]; c.Source != SlashSourceCommand || c.Description != "Deploy the staging build" || c.Scope != "project" {
		t.Errorf("/deploy: %+v", c)
	}
	if c := byName["/design:critique"]; c.Plugin != "design" {
		t.Errorf("/design:critique: %+v", c)
	}
	if c := byName["/model"]; c.Source != SlashSourceBuiltin {
		t.Errorf("a command named like the agent's own took its place: %+v", c)
	}
	if idx := func(name string) int {
		for i, n := range order {
			if n == name {
				return i
			}
		}
		return -1
	}; idx("/compact") > idx("/deploy") || idx("/deploy") < 0 {
		t.Errorf("order %v", order)
	}
}

func TestTheSlashListOfAnUnreadableTerminalIsRefused(t *testing.T) {
	f := convTerm()
	f.closed = true
	res := convUpdater(f).ConversationSlash(context.Background(), ConversationSlashRequest{BlockId: "b1"})
	if res.Result != AttachRefused || res.Reason != AttachReasonNoAgent || res.MessageText == nil || len(res.Commands) != 0 {
		t.Fatalf("got %+v", res)
	}
}

func useSearch(t *testing.T, s FileSearcher) {
	t.Helper()
	UseFileSearch(s)
	t.Cleanup(func() { UseFileSearch(nil) })
}

func TestTheFileListIsTheAgentsFolderThroughThePanelsSearch(t *testing.T) {
	var gotFolder, gotPattern string
	var gotRecursive bool
	useSearch(t, func(folder string, pattern string, recursive bool) ([]FileMatch, bool, error) {
		gotFolder, gotPattern, gotRecursive = folder, pattern, recursive
		return []FileMatch{
			{Name: "src", IsDir: true},
			{Name: "README.md"},
			{Name: "src/app.ts"},
			{Name: "my notes.md"},
			{Name: "docs/Été.md"},
			{Name: "weird$name.txt"},
			{Name: "latest", Link: true},
			{Name: "-flag"},
			{Name: "src/with'quote.ts"},
		}, false, nil
	})
	f := convTerm()
	u := convUpdater(f)
	res := u.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Query: "  app "})
	if res.Result != AttachOk || gotFolder != "/work/agent" || gotPattern != "app" || !gotRecursive {
		t.Fatalf("got %+v; searched %q %q %v", res, gotFolder, gotPattern, gotRecursive)
	}
	want := map[string]string{
		"src/": "", "README.md": "", "src/app.ts": "", "my notes.md": MentionReasonName, "docs/Été.md": "",
		"weird$name.txt": MentionReasonName, "latest": MentionReasonLink, "-flag": MentionReasonName, "src/with'quote.ts": MentionReasonName,
	}
	got := map[string]string{}
	for _, file := range res.Files {
		got[file.Path] = file.Reason
	}
	for path, reason := range want {
		if r, ok := got[path]; !ok || r != reason {
			t.Errorf("%q: got reason %q (listed %v), want %q", path, r, ok, reason)
		}
	}
	if !res.Files[0].IsDir || res.Files[0].Path != "src/" {
		t.Errorf("a folder keeps its slash: %+v", res.Files[0])
	}
	u.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if gotPattern != "" || gotRecursive {
		t.Errorf("an empty query lists the folder's own entries: %q %v", gotPattern, gotRecursive)
	}
}

func TestTheFileListIsCut(t *testing.T) {
	many := make([]FileMatch, MaxMentionFiles+30)
	for i := range many {
		many[i] = FileMatch{Name: "f" + strings.Repeat("x", i%5) + string(rune('a'+i%26)) + ".txt"}
	}
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) { return many, false, nil })
	res := convUpdater(convTerm()).ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if len(res.Files) != MaxMentionFiles || !res.Truncated {
		t.Fatalf("%d files, truncated %v", len(res.Files), res.Truncated)
	}
}

func TestTheFileListStaysInsideTheProjectTheFilePanelKeeps(t *testing.T) {
	called := false
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) {
		called = true
		return []FileMatch{{Name: "a.txt"}}, false, nil
	})
	u := convUpdater(convTerm())
	inside := u.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Project: "/work"})
	if inside.Result != AttachOk || !called {
		t.Fatalf("got %+v", inside)
	}
	called = false
	outside := u.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Project: "/elsewhere/project"})
	if outside.Result != AttachRefused || outside.Reason != AttachReasonOutside || called || len(outside.Files) != 0 {
		t.Fatalf("a folder outside the project was listed: %+v", outside)
	}
	sibling := u.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Project: "/work/agent-other"})
	if sibling.Result != AttachRefused {
		t.Fatalf("a folder whose name only starts like the project's was taken for inside: %+v", sibling)
	}
}

func TestWithoutAProjectTheFileListIsBoundByTheRepositoryOfTheAgentsFolder(t *testing.T) {
	called := false
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) {
		called = true
		return []FileMatch{{Name: "a.txt"}}, false, nil
	})
	var asked string
	in := convUpdater(convTerm(), func(env *Env) {
		env.Repository = func(folder string) string {
			asked = folder
			return "/work"
		}
	})
	res := in.ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if res.Result != AttachOk || !called || asked != "/work/agent" {
		t.Fatalf("a folder of a repository was not listed: %+v (repository asked about %q)", res, asked)
	}

	called = false
	out := convUpdater(convTerm(), func(env *Env) {
		env.Repository = func(string) string { return "/work/agent/deeper" }
	}).ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if out.Result != AttachRefused || out.Reason != AttachReasonOutside || called {
		t.Fatalf("a folder above the repository's root was listed: %+v", out)
	}
}

func TestWithoutAProjectNorARepositoryNoFileIsListedAndTheReasonIsSaid(t *testing.T) {
	called := false
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) {
		called = true
		return []FileMatch{{Name: "everything-in-the-home-folder"}}, false, nil
	})
	for name, repository := range map[string]func(string) string{
		"no repository there":    func(string) string { return "" },
		"no way to look for one": nil,
	} {
		res := convUpdater(convTerm(), func(env *Env) { env.Repository = repository }).
			ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Query: "x"})
		if res.Result != AttachRefused || res.Reason != AttachReasonNoProject || called || len(res.Files) != 0 {
			t.Fatalf("%s: got %+v (searched %v)", name, res, called)
		}
		if res.MessageText == nil || res.MessageText.Code != "termupdate.conversation.files.noproject" {
			t.Fatalf("%s: the refusal does not say why: %+v", name, res.MessageText)
		}
	}
}

func TestAProjectTheWindowNamesStillBoundsTheListWithoutLookingForARepository(t *testing.T) {
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) { return []FileMatch{{Name: "a.txt"}}, false, nil })
	asked := false
	res := convUpdater(convTerm(), func(env *Env) {
		env.Repository = func(string) string {
			asked = true
			return ""
		}
	}).ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1", Project: "/work"})
	if res.Result != AttachOk || asked {
		t.Fatalf("got %+v; the repository was looked for: %v", res, asked)
	}
}

func TestTheRepositoryOfAFolderIsTheClosestOneAndNeverTheHomeFolder(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(base, "repo")
	deep := filepath.Join(repo, "src", "deep")
	loose := filepath.Join(base, "loose")
	for _, dir := range []string{filepath.Join(repo, ".git"), deep, loose} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if got := projectRepository(deep); got != repo {
		t.Fatalf("got %q, want %q", got, repo)
	}
	if got := projectRepository(loose); got != "" {
		t.Fatalf("a folder with no repository found %q", got)
	}
	t.Setenv("HOME", repo)
	t.Setenv("USERPROFILE", repo)
	if got := projectRepository(deep); got != "" {
		t.Fatalf("a repository that is the home folder bound the list: %q", got)
	}
}

func TestTheFileListSaysWhenItCannotBeRead(t *testing.T) {
	useSearch(t, func(string, string, bool) ([]FileMatch, bool, error) {
		return nil, false, errors.New("the folder /work/agent cannot be read")
	})
	res := convUpdater(convTerm()).ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if res.Result != AttachRefused || res.Reason != AttachReasonSearch || strings.Contains(res.Message, "/work") {
		t.Fatalf("got %+v", res)
	}
	UseFileSearch(nil)
	res = convUpdater(convTerm()).ConversationFiles(context.Background(), ConversationFilesRequest{BlockId: "b1"})
	if res.Result != AttachRefused {
		t.Fatalf("got %+v", res)
	}
}

func TestAMentionIsTypedAsItsPlainRelativeFormOnly(t *testing.T) {
	for rel, ok := range map[string]bool{
		"src/app.ts": true, "a.txt": true, "a_b-c.d/e+f": true, "docs/Été.md": true,
		"": false, "dir/": false, "/abs/path": false, "../up": false, "a/../b": false, "a//b": false, "./a": false, "-a": false,
		"a b": false, "a\tb": false, "a\nb": false, "a'b": false, `a"b`: false, "a$b": false, "a;b": false, "a\\b": false,
		"a@b": false, "a#b": false, "a\x1bb": false, "a\u202eb": false,
	} {
		if got := typedMentionPath(rel); got != ok {
			t.Errorf("%q: got %v", rel, got)
		}
	}
}
