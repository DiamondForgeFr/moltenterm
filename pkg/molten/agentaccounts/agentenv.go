// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"os"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// wavesrv does not inherit a shell's environment: what it reads about a pane (the hook setup offer, the guides) it reads
// from its own, which holds the default account. EnvForBlock is an environment that says the account the pane's shell
// started on, so the reader opens the pane's own folder, never ~/.claude's for a pane on Pro.

// overlayEnv is base with the variables of overlay set; an empty value there is a variable removed.
func overlayEnv(base molten.AgentEnv, overlay map[string]string) molten.AgentEnv {
	if len(overlay) == 0 {
		return base
	}
	baseGet := base.Getenv
	if baseGet == nil {
		baseGet = os.Getenv
	}
	base.Getenv = func(name string) string {
		if value, ok := overlay[name]; ok {
			return value
		}
		return baseGet(name)
	}
	return base
}

// WithFolder is base with the agent's folder variable set to a folder: the environment of an account (an empty folder is
// the default folder, the variable removed).
func WithFolder(base molten.AgentEnv, agent Agent, folder string) molten.AgentEnv {
	return overlayEnv(base, map[string]string{agent.Var: folder})
}

// EnvForBlock is the environment of the pane's agent: wavesrv's own with the folder variable of every agent whose account
// the pane's shell started on (StartMetaKey). The default account is the variable removed.
func (s *Service) EnvForBlock(ctx context.Context, blockId string) (molten.AgentEnv, error) {
	home, err := s.Home()
	if err != nil {
		return molten.AgentEnv{}, err
	}
	base := molten.AgentEnv{Home: home, DataDir: s.dataDir(), Getenv: os.Getenv}
	if s.Source.Block == nil || blockId == "" {
		return base, nil
	}
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	block, err := s.Source.Block(ctx, blockId)
	if err != nil || block == nil {
		return base, nil
	}
	started := metaStrings(block.Meta, StartMetaKey)
	if len(started) == 0 {
		return base, nil
	}
	accounts, err := s.effective()
	if err != nil {
		return base, nil
	}
	overlay := map[string]string{}
	for agent, value := range started {
		a, ok := FindAgent(agent)
		if !ok {
			continue
		}
		if value == AccountDefault {
			overlay[a.Var] = ""
			continue
		}
		if account, found := Find(accounts, value); found && account.Agent == agent {
			overlay[a.Var] = account.Folder
		}
	}
	return overlayEnv(base, overlay), nil
}

// StartedChoices is the account each agent of a block's shell started on (StartMetaKey), as the Choice a start gives it: the
// account an agent runs on is the one its terminal started on, never what its workspace names now. An agent that is not in
// the map started on no account of ours (the usual folder): the terminal records an account only when one applies. ok is
// false when the block cannot be read (it is gone, or its store did not answer): nothing is then known of what it started
// on. An account that is gone is Missing, never another.
func (s *Service) StartedChoices(ctx context.Context, blockId string) (map[string]Choice, bool) {
	if s.Source.Block == nil || blockId == "" {
		return nil, false
	}
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	block, err := s.Source.Block(ctx, blockId)
	if err != nil || block == nil {
		return nil, false
	}
	started := metaStrings(block.Meta, StartMetaKey)
	if len(started) == 0 {
		return nil, true
	}
	accounts, listErr := s.effective()
	rtn := make(map[string]Choice, len(started))
	for agent, value := range started {
		rtn[agent] = chooseAccount(agent, named{value: value, source: SourceBlock}, accounts, listErr)
	}
	return rtn, true
}

// EnvForBlock is the default service's.
func EnvForBlock(ctx context.Context, blockId string) (molten.AgentEnv, error) {
	return Default().EnvForBlock(ctx, blockId)
}

// EnvForRun is the environment of the agent running in a pane: the folder its launcher reported when it did (it also sees
// a typed CLAUDE_CONFIG_DIR=… claude, and a run that started before the accounts), else the account the pane's shell
// started on (EnvForBlock). An empty reported folder is the agent's default folder.
func (s *Service) EnvForRun(ctx context.Context, blockId string, agent string, reported *string) (molten.AgentEnv, error) {
	env, err := s.EnvForBlock(ctx, blockId)
	if err != nil || reported == nil {
		return env, err
	}
	a, ok := FindAgent(agent)
	if !ok {
		return env, nil
	}
	return overlayEnv(env, map[string]string{a.Var: *reported}), nil
}

// EnvForRun is the default service's.
func EnvForRun(ctx context.Context, blockId string, agent string, reported *string) (molten.AgentEnv, error) {
	return Default().EnvForRun(ctx, blockId, agent, reported)
}

// GuideEnvs lists, besides base, an environment per configuration folder of the accounts whose agent keeps the molten
// guides in it (FR-ACCT-008): Claude Code's skills folder and Kimi Code's, one per account. The guides' own rules (the
// agent was declined, the guide is up to date) apply to each.
func (s *Service) GuideEnvs(base molten.AgentEnv) []molten.AgentEnv {
	var rtn []molten.AgentEnv
	for _, agent := range Agents() {
		if !agent.GuidesInFolder {
			continue
		}
		for _, folder := range s.Folders(agent) {
			rtn = append(rtn, overlayEnv(base, map[string]string{agent.Var: folder}))
		}
	}
	return rtn
}

// SyncAccountGuides puts the guides in a new account's folder at once, under the same approval as at start: an agent the
// developer removed them from with `molten agent remove` gets none.
func (s *Service) SyncAccountGuides(a Account, version string) {
	agent, ok := FindAgent(a.Agent)
	if !ok || !agent.GuidesInFolder || a.Folder == "" || !existingFolderUsable(a.Folder) {
		return
	}
	profile, err := molten.FindAgent(agent.ProfileId)
	if err != nil || molten.IsAgentDeclined(s.dataDir(), profile.Id) {
		return
	}
	home, err := s.Home()
	if err != nil {
		return
	}
	env := overlayEnv(molten.AgentEnv{Home: home, DataDir: s.dataDir(), Getenv: os.Getenv}, map[string]string{agent.Var: a.Folder})
	if profile.NeedsInstall(env, version) {
		_, _ = profile.Install(env, version)
	}
}

// RemoveGuides removes the molten guides of an agent from the folder of each of its accounts, as `molten agent remove`
// removes them from the default folder.
func (s *Service) RemoveGuides(base molten.AgentEnv, profileId string) {
	for _, agent := range Agents() {
		if agent.ProfileId != profileId || !agent.GuidesInFolder {
			continue
		}
		profile, err := molten.FindAgent(profileId)
		if err != nil {
			return
		}
		for _, folder := range s.Folders(agent) {
			_, _, _ = profile.Remove(overlayEnv(base, map[string]string{agent.Var: folder}))
		}
	}
}

func init() {
	molten.UseGuideEnvs(func(base molten.AgentEnv) []molten.AgentEnv { return Default().GuideEnvs(base) })
}
