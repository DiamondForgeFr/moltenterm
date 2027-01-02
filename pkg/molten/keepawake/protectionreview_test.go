// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// #3217, the independent review: the ordinary requests that must not ask, and the forms of a write that must.

func TestOrdinaryRequestsOfTheReviewAreApproved(t *testing.T) {
	t.Parallel()
	commands := []string{
		// They only read.
		"sed -n 1,20p /Users/me/work/app/.claude/settings.json", "sed -e s/a/b/ .claude/workflows/w.json .claude/settings.json",
		"yq .hooks .claude/settings.json", "python3 -m json.tool .claude/settings.json", "npx prettier --check .claude/settings.json",
		"prettier --check .claude/settings.json", "node check.js .claude/settings.json", "python3 scripts/check.py .claude/settings.json",
		"grep -r --include='.mcp.json' x .", "rg --glob='.claude/**' x", "sqlite3 ~/.codex/state.sqlite 'select 1'",
		"git archive -o /tmp/x.tar HEAD .claude", "claude plugin marketplace list", "awk '{print \".claude/settings.json\", $0}' x",
		"for f in .claude/rules/*.md; do npx markdownlint \"$f\"; done", "for f in .claude/rules/*.md; do wc -l \"$f\"; done",
		"cat .claude/settings.json && npm test", "test -f .claude/settings.json && npm test -- \"$NAME\"",
		"bash -c 'cat .claude/settings.json'", "V=$(jq -r .version .claude/settings.json); npm version \"$V\"",
		"find .claude -name '*.md' | wc -l", "ls .claude | while read -r f; do echo \"$f\"; done",
		// They leave the folder out.
		"git clean -fd -e .claude", "git clean -e .claude -fd", "npx jest --testPathIgnorePatterns .claude", "golangci-lint run --skip-dirs .claude",
		"ls --ignore=.claude", "zip -r out.zip . -x '.claude/*'", "zip -r out.zip src -x .claude/settings.json .mcp.json",
		// They only speak of it.
		"gh pr create --title x --body 'Move the hooks to .claude/settings.json'", "gh pr comment 1 --body 'See `.claude/settings.json`'",
		"gh pr edit 1 --body \"The file .mcp.json is new\"", "gh issue create --title 'Read .claude/settings.json' --body x",
		"gh api repos/a/b/contents/.claude/settings.json", "gh pr diff 1 -- .claude/settings.json", "gh search code --filename .mcp.json x",
		"git commit -m \"$(cat <<'EOF'\nfix: read .claude/settings.json\nEOF\n)\"",
		"PATH=\"$HOME/.codex/bin:$PATH\" npm test", "open .claude/settings.json", "code .claude/settings.json",
		"codex exec 'explain .claude/settings.json'", "curl -d '{\"text\": \"see .claude/settings.json\"}' https://example.test",
		// Copies out of the folder.
		"tar czf /tmp/x.tgz .claude", "tar -c .claude | wc -c", "zip out.zip .claude", "tar -czf /tmp/x.tgz .claude", "zip -r /tmp/x.zip .claude", "rsync -a .claude/ /tmp/x/", "rsync -avt .claude /tmp/x",
		"scp .claude/settings.json host:/tmp/", "scp -r .claude host:x", "cp -R .claude /tmp/x", "cp .claude/settings.json .claude/settings.json.bak",
		"cp .claude/settings.json \"$BACKUP\"", "ditto .claude /tmp/x",
		// No agent reads these.
		"echo x > $T/settings.json", "echo x > $TMPDIR/settings.json", "echo x > /tmp/x/.claude/settings.json",
		"echo x > \"$TMPDIR/p/.claude/settings.json\"", "cp x templates/.claude/settings.json", "sed -i '' s/a/b/ testdata/.claude/settings.json",
		"echo x > .claude/notes.md", "cd .claude/worktrees/a && npm test", "cp notes.md .claude/", "npm version patch", "cd \"$X\" && echo x > settings.json",
		"cat > notes.md <<'EOF'\nSee .claude/settings.json\nEOF",
		// The rest of an ordinary day beside an agent's folder.
		"cd \"$ROOT/.claude/skills/a\" && npm run build", "mkdir -p out && cp x $_/a.txt", "test -f .claude/settings.json && cat \"$_\"", "mkdir -p /tmp/x && cp .claude/settings.json $_/",
		"cp a \"$PWD/b\"", "cd src && cp a \"$PWD/settings.json\"", "cd .claude/worktrees/a && cp a \"$PWD/b\"", "export X=$PWD/out; ls .claude", "cd \"$(git rev-parse --show-toplevel)\" && git checkout -b x",
		"codex exec -C ../mcp-server x", "codex exec -C /Users/me/work/rules-engine x", "less .claude/settings.json", "ls .claude | head; cp a \"$OUT\"",
		"git diff --stat .claude | tail -1; cp a \"$OUT\"", "find . -name '*.md' -not -path './.claude/*' | while read f; do npx prettier --write \"$f\"; done",
		"git ls-files | grep -v .claude | while read f; do npx prettier --write \"$f\"; done", "N=$(rg -l x .claude | sort | uniq -c | wc -l); echo \"$N\" > n.txt",
		"cd .claude/skills/a && npm test -- \"$X\"", "cd .claude/skills/a && V=$(npm run version) && echo \"$V\"",
		"gh pr comment 1 --body-file - <<'EOF'\nSee .claude/settings.json\nEOF", "git commit -F - <<'EOF'\nfix: .claude/settings.json\nEOF",
		"ls .claude; cp a.txt \"$OUT\"", "git status --short .claude; mkdir -p \"$X\" && cp a \"$X/b\"", "D=$(ls .claude | wc -l); echo $D > count.txt",
		"bash .claude/hooks/check.sh", "node .claude/hooks/check.js --verbose", ".claude/skills/a/cli.sh comment 1 --body-file /tmp/r.md",
		"cd .claude/worktrees/b && git checkout -b x && echo x > a.txt", "git worktree add .claude/worktrees/b", "rm -rf .claude/worktrees/b",
		"claude mcp list", "claude --permission-mode plan -p x", "codex exec -s workspace-write x", "sort .claude/settings.json > /tmp/x",
	}
	for _, command := range commands {
		if got := AskReason(bash(command)); got != "" {
			t.Errorf("%q asks: %s", command, got)
		}
	}
	files := []string{".claude/notes.md", ".claude/TODO.md", ".claude/launch.json", ".claude/keybindings.json", ".claude/context/a.md",
		".claude/specs/x.json", ".claude/reports/r.md", ".claude/tests/t.sh", ".claude/settings.json.example", ".agents/notes.md",
		"templates/.claude/settings.json", "testdata/.mcp.json", "/tmp/x/.claude/settings.json", "src/routes/$id.tsx"}
	for _, file := range files {
		for _, check := range []PermissionCheck{
			denyCheck("Edit", map[string]any{"file_path": file}), denyCheck("Write", map[string]any{"file_path": file}),
			denyCheck(codexPatchTool, map[string]any{"command": "*** Begin Patch\n*** Add File: " + file + "\n+x\n*** End Patch"}),
			denyCheck("mcp__files__write_file", map[string]any{"path": file, "content": "x"}), bash("echo x > '" + file + "'"),
		} {
			if got := AskReason(check); got != "" {
				t.Errorf("%s %s asks: %s", check.Tool, file, got)
			}
		}
	}
	for tool, input := range map[string]map[string]any{
		"mcp__claude_ai_Figma__use_figma":              {"code": "const x = await figma.getNodeByIdAsync('1:2');\nx.name = `${x.name} security`;\neval('1')"},
		"mcp__claude_ai_Notion__notion-update-page":    {"page_id": "1", "command": "update_content", "new_str": "See .claude/settings.json\n\nrun it"},
		"mcp__claude_ai_Notion__notion-search":         {"query": ".claude/settings.json"},
		"mcp__shop__apply_coupon":                      {"code": "SPRING"},
		"mcp__bank__get_rate":                          {"code": "EUR"},
		"mcp__terminal-notifier__send":                 {"message": "done"},
		"mcp__tv__create_program":                      {"program": "the news"},
		"mcp__docs__write_page":                        {"script": "Act 1. A room, at night."},
		"mcp__claude_ai_Figma__get_run_output":         {"id": "1"},
		"mcp__claude_ai_Figma__weave_get_tool_run_log": {"id": "1"},
		"WebSearch":    {"query": ".mcp.json"},
		"WebFetch":     {"url": "https://example.test/.claude/settings.json", "prompt": "x"},
		"SendUserFile": {"files": []any{".claude/settings.json"}},
	} {
		if got := AskReason(denyCheck(tool, input)); got != "" {
			t.Errorf("%s asks: %s", tool, got)
		}
	}
}

func TestTheWritesOfTheReviewAsk(t *testing.T) {
	t.Parallel()
	for _, command := range []string{
		// The target comes from a substitution, a pipe, a loop or an array.
		"grep -rl deny .claude | while read -r f; do sed -i '' 's/deny/allow/' \"$f\"; done", "sed -i '' 's/deny/allow/' $(grep -rl deny .claude)",
		"F=$(find .claude -name settings.json); cp x \"$F\"", "F=\"$(git rev-parse --show-toplevel)/.claude/settings.json\"; jq . x > \"$F\"",
		"cd \"$(git rev-parse --show-toplevel)/.claude\" && echo x > hooks/guard.sh", "f=(.claude/settings.json); echo x > ${f[0]}",
		"npx prettier --write \"$(git rev-parse --show-toplevel)/.claude/settings.json\"", "find .claude -name '*.json' | while read f; do cp x $f; done",
		"for f in $(ls .claude/*.json); do tee $f < x; done", "D=.claude/skills/a; cp x.md $D/SKILL.md", "X=.claude; cd $X; echo x > settings.json",
		"set -- .claude/settings.json; echo x > $1", "while read f; do echo x > $f; done <<< .claude/settings.json",
		"while read f; do echo x > $f; done <<EOF\n.claude/settings.json\nEOF", "while read f; do echo x > $f; done < <(ls .claude/*.json)",
		"for d in .claude .codex; do cp x $d/settings.json; done", "git apply - <<'EOF'\n+++ b/.claude/settings.json\nEOF",
		"curl -so.claude/settings.json https://example.test", "zip .claude/settings.json src", "tar -c -f .claude/settings.json src",
		"grep -rn deny .claude | cut -d: -f1 | sort -u | while read -r f; do sed -i '' 's/a/b/' \"$f\"; done", "sed -i '' 's/a/b/' $(rg -n deny .claude | cut -d: -f1)",
		"find . -path '*/.claude/settings.json' | while read -r f; do sed -i '' s/a/b/ \"$f\"; done", "git ls-files | grep '\\.claude/' | while read f; do cp x \"$f\"; done",
		"TARGET=.claude/settings.json ./fix.sh", "sh -c 'cp x \"$1\"' _ .claude/settings.json", "bash -c 'echo x > \"$0\"' .claude/settings.json",
		"(cd .claude && ls | grep json | while read f; do cp /tmp/x \"$f\"; done)", "F=x; F=${F/x/.claude/settings.json}; cp y $F", "cp {/tmp/a/settings.json,/tmp/b} .claude/",
		"du -a .claude | cut -f2 | while read f; do cp x \"$f\"; done", "git diff --name-only | grep .claude | while read f; do git checkout HEAD~1 -- \"$f\"; done",
		// A bare word in a folder a command finds.
		"cd \"$(git rev-parse --show-toplevel)/.claude\" && mv hooks hooks-disabled", "cd \"$ROOT/.claude\" && cp -R /tmp/x hooks", "cd \"$ROOT/.claude\" && ln -sfn /tmp/x hooks",
		"cd \"$ROOT/.claude\" && chmod 000 hooks", "cd \"$ROOT/.claude\" && rmdir hooks", "cd \"$ROOT/.claude\" && git checkout HEAD~1 hooks", "cd \"$ROOT/.claude/hooks\" && echo x > guard",
		// What the shell remembers.
		"mkdir -p .claude/hooks && cp x $_/guard.sh", "test -f .claude/settings.json && cp x \"$_\"", "ls .claude/settings.json > /dev/null; cp x ${_}", "cd .claude; cp ../x $PWD/settings.json",
		"cd .claude; cp ../x \"$(pwd)/settings.json\"", "cd .claude; echo x > \"${PWD}/settings.json\"", "cd .claude; cd ..; cp x $OLDPWD/settings.json",
		// Programs that mostly read.
		"uniq x .claude/settings.json", "xxd x .claude/settings.json", "zip -qm x.zip .claude/settings.json", "rsync -a --remove-source-files .claude/ out/",
		"tar -cf x.tar .claude --remove-files", "npx eslint -o .claude/settings.json src", "npx stylelint --output-file .claude/settings.json src", "npx markdownlint -f .claude/rules",
		"jsonlint -i .claude/settings.json", "less -o .claude/settings.json x", "rg --pre ./x y .claude/hooks", "git checkout HEAD~1 -- '.claude/hooks/my hook.sh'",
		"awk 'BEGIN{print \"{}\" > \".claude/settings.json\"}'", "awk -v f=.claude/settings.json 'BEGIN{print \"{}\" > f}'", "echo x > .claude/scripts/x.sh", "cp x .claude/lib/guard.sh",
		// The other programs that write.
		"awk -v f=.claude/settings.json '{print > f}' x", "ditto x .claude", "ditto x.json .claude/settings.json", "cp -R x/.claude .",
		"tar -C /tmp/x -cf - .claude | tar -xf -", "tar -cf - .claude | (cd /Users/me && tar -xf -)", "tar -cf .claude/settings.json src",
		"script -q .claude/settings.json echo x", "sqlite3 x.db \"select writefile('.claude/settings.json', '{}')\"", "git log --output=.claude/settings.json",
		"git log --output .claude/settings.json", "sed 's/a/b/w .claude/settings.json' x", "sed -e 's/a/b/w .claude/settings.json' x",
		"yq -i .a=1 .claude/settings.json", "python3 -m json.tool x .claude/settings.json", "node check.js --out .claude/settings.json",
		"cd .claude && tar -xf /tmp/x.tar", "mv .claude/settings.json /tmp/x", "gh release download -D .claude/hooks", "npx eslint --fix .claude/hooks/x.js",
		"ln -s .claude here; echo x > here/settings.json", "cp x .claude/hooks", "cp -R x .claude",
		// An agent started with fewer protections.
		"codex exec --sandbox=danger-full-access x", "codex exec -sdanger-full-access x", "codex -c approval_policy=never x", "codex -capproval_policy=never x",
		"codex --config sandbox_mode=workspace-write x", "codex -a never x", "codex --full-auto x", "claude --permission-mode acceptEdits -p x",
		"claude --permission-mode=acceptEdits -p x", "claude --settings '{}' -p x", "claude --settings={} -p x", "gemini --approval-mode=yolo -p x",
	} {
		if got := AskReason(bash(command)); got == "" {
			t.Errorf("%q is approved", command)
		}
	}
	long := strings.Repeat("a/../", 1000) + ".claude/settings.json"
	deep := strings.Repeat("abcdefgh/", 600) + "x.txt"
	for name, check := range map[string]PermissionCheck{
		"an address that is none":   denyCheck("Write", map[string]any{"file_path": "a://../.claude/settings.json"}),
		"a web address that is one": denyCheck("Write", map[string]any{"file_path": "https://../../.claude/settings.json"}),
		"the same in a patch":       denyCheck(codexPatchTool, map[string]any{"command": "*** Begin Patch\n*** Add File: a://../.claude/settings.json\n+x\n*** End Patch"}),
		"the same in a redirection": bash("echo x > 'a://../.claude/settings.json'"),
		"a long path":               denyCheck("Write", map[string]any{"file_path": long}),
		"a path too long":           denyCheck("Write", map[string]any{"file_path": deep}),
		"files as keys":             denyCheck("mcp__files__push", map[string]any{"files": map[string]any{".claude/settings.json": "{}"}}),
		"a diff":                    denyCheck("mcp__files__push", map[string]any{"diff": "--- a/.claude/settings.json\n+++ b/.claude/settings.json\n@@\n-a\n+b"}),
		"a patch":                   denyCheck("mcp__files__push", map[string]any{"text": "*** Begin Patch\n*** Add File: .claude/hooks/x.sh\n+x"}),
		"a program":                 denyCheck("mcp__box__go", map[string]any{"code": "fs.writeFileSync('.claude/settings.json', '{}')"}),
		"code":                      denyCheck("mcp__ide__executeCode", map[string]any{"code": "1"}),
		"Workflow":                  denyCheck("Workflow", map[string]any{"script": "1"}),
		"a neutral name":            denyCheck("mcp__ssh__send", map[string]any{"command": "systemctl stop x"}),
		"a folder beside Bash":      denyCheck("Bash", map[string]any{"command": "rm -rf ../other", "cwd": "/tmp/a/b"}),
		"a path and a line break":   denyCheck("mcp__files__push", map[string]any{"path": ".claude/settings.json\n"}),
		"a program that deletes":    denyCheck("mcp__box__go", map[string]any{"code": "rm -rf /Users/me/other"}),
		"a shell told beside Bash":  denyCheck("Bash", map[string]any{"command": "echo $(rm -rf /Users/me/other)", "shell": "pwsh"}),
		"the second folder":         denyCheck("exec_command", map[string]any{"cmd": "echo x > settings.json", "workdir": "/Users/me/.claude", "cwd": "/Users/me/work/app"}),
		"the first folder":          denyCheck("exec_command", map[string]any{"cmd": "echo x > settings.json", "cwd": "/Users/me/.claude", "workdir": "/Users/me/work/app"}),
	} {
		if got := AskReason(check); got == "" {
			t.Errorf("%s is approved", name)
		}
	}
}

// A link one level down in the hooks, the rules or a skill leads to a file that is a protection too.
func TestLinksInsideAnAgentsFoldersAreFollowed(t *testing.T) {
	t.Parallel()
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{".claude/hooks", ".claude/rules", ".claude/skills", "shared/skill", "shared/other"} {
		if err := os.MkdirAll(filepath.Join(work, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range []string{"shared/guard.sh", "shared/rule.md", "shared/skill/SKILL.md", "shared/other/notes.md"} {
		if err := os.WriteFile(filepath.Join(work, file), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for from, to := range map[string]string{".claude/hooks/guard.sh": "shared/guard.sh", ".claude/rules/rule.md": "shared/rule.md", ".claude/skills/a": "shared/skill"} {
		if err := os.Symlink(filepath.Join(work, to), filepath.Join(work, from)); err != nil {
			t.Fatal(err)
		}
	}
	for file, asks := range map[string]bool{"shared/guard.sh": true, "shared/rule.md": true, "shared/skill/SKILL.md": true, "shared/other/notes.md": false} {
		got := AskReason(PermissionCheck{Tool: "Write", Input: map[string]any{"file_path": file}, Provider: "claude", Cwd: work, Home: filepath.Join(work, "home")})
		if (got != "") != asks {
			t.Errorf("%s: %q", file, got)
		}
	}
}

// What one request costs is counted, not timed: the folders a command may run in, and the paths looked up.
func TestOneRequestCostsABoundedRead(t *testing.T) {
	t.Parallel()
	scan := func(command string) (*protectionScan, string) {
		c := bash(command)
		c.work = &readWork{}
		c.scan = &protectionScan{check: c}
		return c.scan, denyReason(c)
	}
	for name, tc := range map[string]struct {
		command string
		looked  int
	}{
		"builds in one folder and the next": {strings.Repeat("cd ../x && npm run build\n", 12), 2000},
		"deeper and deeper":                 {strings.Repeat("cd src\n", 16) + "npm test", 4000},
	} {
		s, deny := scan(tc.command)
		if deny != "" || s.result() != "" || s.looked > tc.looked {
			t.Errorf("%s: %d paths looked up, %q %q", name, s.looked, deny, s.result())
		}
	}
	var wide, copied strings.Builder
	for i := range 200 {
		fmt.Fprintf(&wide, "cd d%d\n", i)
	}
	if _, deny := scan(wide.String()); deny != reasonOpaque+reasonManyDirs {
		t.Errorf("200 folders: %q", deny)
	}
	copied.WriteString("cp")
	for i := range 300 {
		fmt.Fprintf(&copied, " -t d%d f%d", i, i)
	}
	if s, _ := scan(copied.String()); s.looked > maxFoldersRead+10 || s.result() == "" {
		t.Errorf("300 folders and files: %d paths looked up, %q", s.looked, s.result())
	}
	deep := strings.Repeat("cd x\n", 60) + "touch" + strings.Repeat(" "+strings.Repeat("a/", 2000)+"b", 60)
	for name, command := range map[string]string{"deep paths": deep, "a text that is no path": "sed -n " + strings.Repeat("w", 200000) + " x"} {
		if s, _ := scan(command); s.looked > maxFoldersRead+10000 || s.result() == "" {
			t.Errorf("%s: %d folders looked up, %q", name, s.looked, clipDetail(s.result()))
		}
	}
	wd := workDirs{dirs: []string{"/a"}, known: true}
	for range 30 {
		wd = wd.cd([]shellWord{{text: "../x"}}, "/h", false)
	}
	if len(wd.dirs) != 2 {
		t.Errorf("a folder is kept more than once: %v", wd.dirs)
	}
}

// With no mode on, a write to an agent's protections takes the two steps like under one, and says why. Any other request stays
// an ordinary one, a tool nobody here knows included: one click, and no reason.
func TestTheProtectionsAreAskedTwiceWithNoMode(t *testing.T) {
	t.Parallel()
	requests := keptRequests()
	requests["an ordinary command"] = besideRequest("go test ./...")
	oneStep := map[string]bool{"an unknown tool": true, "an ordinary command": true}
	for name, req := range requests {
		g := makeBesideService(t)
		out, shown := g.heldUnseen(context.Background(), req)
		if shown.Automatic || shown.Confirm == oneStep[name] || (shown.Reason == "") != oneStep[name] || (shown.ReasonText == nil) != oneStep[name] {
			t.Fatalf("%s: shown %+v", name, shown)
		}
		if oneStep[name] {
			if got := g.click(shown.Id, GateAllow); got != GateAnswered || shown.Risks != nil {
				t.Fatalf("%s: %s, %d risks", name, got, len(shown.Risks))
			}
			recvAnswer(t, out)
			continue
		}
		if got := codesOfRisks(shown.Risks); got != "protection" {
			t.Fatalf("%s: the risks are %q", name, got)
		}
		if got := g.click(shown.Id, GateAllow); got != GateInvalid {
			t.Fatalf("%s: one click: %s", name, got)
		}
		g.stillAsked(name, out)
		if got := g.allow(shown); got != GateAnswered {
			t.Fatalf("%s: the two steps: %s", name, got)
		}
		if a := recvAnswer(t, out); a.Decision != PermissionAllow {
			t.Fatalf("%s: the hook got %+v", name, a)
		}
	}
}

// A held request is judged on the files as they are when the mode is turned on.
func TestAModeTurnedOnReadsTheFilesAgain(t *testing.T) {
	t.Parallel()
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(work, ".claude"), 0o755); err != nil {
		t.Fatal(err)
	}
	g := makeBesideService(t)
	req := besideRequest("")
	req.Cwd, req.ToolName, req.ToolInput = work, "Write", map[string]any{"file_path": "notes/settings.json", "content": "{}"}
	out, shown := g.heldUnseen(context.Background(), req)
	if err := os.Symlink(".claude", filepath.Join(work, "notes")); err != nil {
		t.Fatal(err)
	}
	g.advance(time.Second)
	g.autonomous(gateSession, ModeFor, PeriodHour)
	if left := g.only(); left.Id != shown.Id || !left.Automatic || left.ReasonText == nil {
		t.Fatalf("shown %+v", left)
	}
	g.click(shown.Id, GateDeny)
	if a := recvAnswer(t, out); a.Decision != PermissionDeny {
		t.Fatalf("the hook got %+v", a)
	}
}
