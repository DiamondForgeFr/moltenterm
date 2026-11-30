// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func guideFile(folder string) string {
	return filepath.Join(folder, "skills", molten.AgentGuideName, "SKILL.md")
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// The molten guides go into every Claude Code account's skills folder, under the guides' approval, and none of them into
// a folder the account does not own (FR-ACCT-008).
func TestSyncAccountGuidesWritesTheAccountsFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	perso, pro := f.twoClaudeAccounts()
	f.svc.SyncAccountGuides(pro, "1.0.0")
	data, err := os.ReadFile(guideFile(pro.Folder))
	if err != nil || !strings.Contains(string(data), "installed by molten agent install") {
		t.Fatalf("the guide is not in the account's folder: %v", err)
	}
	if exists(guideFile(f.folder(".claude"))) {
		t.Error("the default folder got the guide while syncing an account")
	}
	f.svc.SyncAccountGuides(perso, "1.0.0")
	if exists(guideFile(f.folder(".claude"))) {
		t.Error("the default folder's account is the app's own sync, never an account's folder")
	}
	codex := f.account("codex", "cpro", "Pro", f.folder(".codex-pro"))
	f.svc.SyncAccountGuides(codex, "1.0.0")
	if exists(filepath.Join(codex.Folder, "skills")) {
		t.Error("Codex reads ~/.agents/skills, which every home shares: nothing goes in its home")
	}
	kimi := f.account("kimi", "kpro", "Pro", f.folder(".kimi-pro"))
	f.svc.SyncAccountGuides(kimi, "1.0.0")
	if !exists(guideFile(kimi.Folder)) {
		t.Error("Kimi Code keeps the guides in its own folder")
	}
}

func TestSyncAccountGuidesHonoursTheDeclinedAgent(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	if err := molten.SetAgentDeclined(f.dataDir, "claude-code", true); err != nil {
		t.Fatal(err)
	}
	f.svc.SyncAccountGuides(pro, "1.0.0")
	if exists(guideFile(pro.Folder)) {
		t.Error("declined, yet the guide was written")
	}
	if err := molten.SetAgentDeclined(f.dataDir, "claude-code", false); err != nil {
		t.Fatal(err)
	}
	f.svc.SyncAccountGuides(pro, "1.0.0")
	if !exists(guideFile(pro.Folder)) {
		t.Error("not declined, yet no guide")
	}
}

func TestGuideEnvsListsEachAccountsFolderOnce(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	f.account("claude", "second", "Second", f.folder(".claude-second"))
	f.account("codex", "cpro", "Pro", f.folder(".codex-pro"))
	f.account("kimi", "kpro", "Pro", f.folder(".kimi-pro"))
	base := molten.AgentEnv{Home: f.home, DataDir: f.dataDir, Getenv: func(name string) string {
		if name == "CLAUDE_CONFIG_DIR" {
			return "/wavesrv/own"
		}
		return ""
	}}
	envs := f.svc.GuideEnvs(base)
	var claude, kimi []string
	for _, env := range envs {
		if v := env.Getenv("CLAUDE_CONFIG_DIR"); v != "/wavesrv/own" {
			claude = append(claude, v)
		}
		if v := env.Getenv("KIMI_CODE_HOME"); v != "" {
			kimi = append(kimi, v)
		}
		if env.Getenv("CODEX_HOME") != "" {
			t.Errorf("an environment for Codex's home: the guides are shared")
		}
	}
	if len(claude) != 2 || claude[0] != pro.Folder || len(kimi) != 1 {
		t.Errorf("claude %v kimi %v", claude, kimi)
	}
	// The guides of each folder are written by the guides' own rules.
	profile, _ := molten.FindAgent("claude-code")
	for _, env := range envs {
		if env.Getenv("CLAUDE_CONFIG_DIR") == pro.Folder {
			if _, err := profile.Install(env, "1.0.0"); err != nil {
				t.Fatal(err)
			}
		}
	}
	if !exists(guideFile(pro.Folder)) || exists(guideFile("/wavesrv/own")) {
		t.Error("the guide went to the wrong folder")
	}
}

// `molten agent remove` removes the guides from every account's folder, not just the pane's.
func TestRemoveGuidesCleansEveryAccountFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	second := f.account("claude", "second", "Second", f.folder(".claude-second"))
	f.svc.SyncAccountGuides(pro, "1.0.0")
	f.svc.SyncAccountGuides(second, "1.0.0")
	if !exists(guideFile(pro.Folder)) || !exists(guideFile(second.Folder)) {
		t.Fatal("the guides were not written")
	}
	f.svc.RemoveGuides(molten.AgentEnv{Home: f.home, DataDir: f.dataDir, Getenv: func(string) string { return "" }}, "claude-code")
	if exists(guideFile(pro.Folder)) || exists(guideFile(second.Folder)) {
		t.Error("a guide stayed in an account's folder")
	}
}

// The hook setup offer reads and writes the account of the pane (#221, FR-ACCT-008): never ~/.claude's for a pane on Pro.
func TestTheHookOfferTargetsThePaneAccountsSettings(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	kimi := f.account("kimi", "kpro", "Pro", f.folder(".kimi-pro"))
	f.account("kimi", "kperso", "Perso", "")
	f.addBlock("on-pro", map[string]any{StartMetaKey: map[string]any{"claude": "pro", "kimi": "kpro"}})
	f.addBlock("plain", nil)
	ctx := t.Context()
	proEnv, err := f.svc.EnvForBlock(ctx, "on-pro")
	if err != nil {
		t.Fatal(err)
	}
	plainEnv, _ := f.svc.EnvForBlock(ctx, "plain")
	for _, tt := range []struct {
		agent string
		env   molten.AgentEnv
		want  string
	}{
		{molten.AgentIdClaude, proEnv, filepath.Join(pro.Folder, "settings.json")},
		{molten.AgentIdClaude, plainEnv, filepath.Join(f.home, ".claude", "settings.json")},
		{molten.AgentIdKimi, proEnv, filepath.Join(kimi.Folder, "config.toml")},
		{molten.AgentIdKimi, plainEnv, filepath.Join(f.home, ".kimi-code", "config.toml")},
	} {
		offer := molten.MakeAgentHookOfferDetected(tt.env, tt.agent, f.home, false, molten.AgentHookDetection{Version: "2.7.2"})
		if want := strings.Replace(tt.want, f.home, "~", 1); offerPaths(offer) != want {
			t.Errorf("%s: the offer names %q, want %s", tt.agent, offerPaths(offer), want)
		}
	}
}

func offerPaths(offer molten.AgentHookOffer) string {
	return offer.File
}
