// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// SignInChoices is the account a sign-in terminal runs on, when the block is one (SignInMetaKey): exactly its account,
// whatever its workspace names and however many accounts the agent has, since the sign-in must land in the account's own
// folder or nowhere. The default folder's account removes the variable. An account that is gone is Missing, so the
// terminal says so and the sign-in lands in no other folder by that route.
func (s *Service) SignInChoices(blockMeta waveobj.MetaMapType) map[string]Choice {
	id, _ := blockMeta[SignInMetaKey].(string)
	if id == "" {
		return nil
	}
	accounts, err := s.effective()
	if err != nil {
		return nil
	}
	account, ok := Find(accounts, id)
	if !ok {
		return nil
	}
	return map[string]Choice{account.Agent: {
		Agent: account.Agent, Source: SourceBlock, Value: account.Id, AccountId: account.Id, Name: account.Name,
		Folder: account.Folder, Default: account.Folder == "",
	}}
}
