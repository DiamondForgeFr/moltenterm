// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import "slices"

// AccountFolders lists, per agent, the folders of its accounts (FR-ACCT-010, the companion's session roots): wavesrv does
// not inherit a shell's environment, so it reads every account's sessions from the folders the accounts name. The
// companion applies to them the checks it applies to agent:sessionroots (an absolute folder the developer owns that
// others cannot write to) before a transcript a hook reports is accepted from one.
func (s *Service) AccountFolders() map[string][]string {
	rtn := map[string][]string{}
	for _, agent := range Agents() {
		if folders := s.Folders(agent); len(folders) > 0 {
			rtn[agent.Id] = folders
		}
	}
	return rtn
}

// WithAccountFolders is the setting's extra session folders with the accounts' added, each folder once. The setting's own
// map is never changed.
func WithAccountFolders(roots map[string][]string) map[string][]string {
	return Default().WithAccountFolders(roots)
}

func (s *Service) WithAccountFolders(roots map[string][]string) map[string][]string {
	rtn := make(map[string][]string, len(roots))
	for agent, folders := range roots {
		rtn[agent] = slices.Clone(folders)
	}
	for agent, folders := range s.AccountFolders() {
		for _, folder := range folders {
			if !slices.Contains(rtn[agent], folder) {
				rtn[agent] = append(rtn[agent], folder)
			}
		}
	}
	return rtn
}
