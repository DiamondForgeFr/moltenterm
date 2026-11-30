// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// SignInChoices is the account a sign-in terminal runs on, when the block is one (SignInMetaKey): exactly its account,
// whatever its workspace names and however many accounts the agent has, since the sign-in must land in the account's own
// folder or nowhere. The default folder's account removes the variable. An account that cannot be resolved (it is gone,
// the list cannot be read, its folder is not one an agent may run on) is Missing for its agent, so the terminal says so
// and starts on no inherited folder: a sign-in never lands in a folder it was not made for.
func (s *Service) SignInChoices(blockMeta waveobj.MetaMapType) map[string]Choice {
	id, _ := blockMeta[SignInMetaKey].(string)
	if id == "" {
		return nil
	}
	missing := func() map[string]Choice {
		rtn := map[string]Choice{}
		agentId, _ := blockMeta[SignInAgentMetaKey].(string)
		if _, known := FindAgent(agentId); known {
			rtn[agentId] = Choice{Agent: agentId, Source: SourceBlock, Value: id, Missing: true}
			return rtn
		}
		for _, agent := range Agents() {
			rtn[agent.Id] = Choice{Agent: agent.Id, Source: SourceBlock, Value: id, Missing: true}
		}
		return rtn
	}
	accounts, err := s.effective()
	if err != nil {
		return missing()
	}
	account, ok := Find(accounts, id)
	if !ok || !folderUsable(account.Folder) {
		return missing()
	}
	return map[string]Choice{account.Agent: {
		Agent: account.Agent, Source: SourceBlock, Value: account.Id, AccountId: account.Id, Name: account.Name,
		Folder: account.Folder, Default: account.Folder == "",
	}}
}
