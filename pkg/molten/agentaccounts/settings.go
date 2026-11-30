// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// SettingsStore reads and writes the setting agent:accounts. Production reads settings.json itself, never the watcher's
// copy that lags a write by a moment: a terminal started right after an account was added must see it. The tests give
// a list in memory, so no test touches the developer's configuration.
type SettingsStore struct {
	Read  func() ([]Account, error)
	Write func(accounts []Account) error
}

// readCache keeps the list the settings file held for the size and time it had: the companion asks for the account
// folders at every look at the sessions, and the file is read again only when it changed.
type readCache struct {
	lock     sync.Mutex
	size     int64
	modTime  time.Time
	accounts []Account
	valid    bool
}

func (c *readCache) get(path string) ([]Account, bool) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, false
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	if !c.valid || info.Size() != c.size || !info.ModTime().Equal(c.modTime) {
		return nil, false
	}
	return slices.Clone(c.accounts), true
}

func (c *readCache) put(path string, accounts []Account) {
	info, err := os.Stat(path)
	if err != nil {
		return
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	c.size, c.modTime, c.accounts, c.valid = info.Size(), info.ModTime(), slices.Clone(accounts), true
}

// ConfigStore is the setting in wavesrv's configuration folder. An unreadable file is an error, and the caller counts
// the accounts as unreadable (never as none), so a workspace bound to one never starts on another by accident.
func ConfigStore() SettingsStore {
	cache := &readCache{}
	return SettingsStore{
		Read: func() ([]Account, error) {
			path := filepath.Join(wavebase.GetWaveConfigDir(), wconfig.SettingsFile)
			if accounts, ok := cache.get(path); ok {
				return accounts, nil
			}
			m, cerrs := wconfig.ReadWaveHomeConfigFile(wconfig.SettingsFile)
			if len(cerrs) > 0 {
				return nil, fmt.Errorf("the settings file is unreadable: %s", cerrs[0].Err)
			}
			raw, ok := m[wconfig.ConfigKey_AgentAccounts]
			if !ok || raw == nil {
				cache.put(path, nil)
				return nil, nil
			}
			data, err := json.Marshal(map[string]any{wconfig.ConfigKey_AgentAccounts: raw})
			if err != nil {
				return nil, err
			}
			var settings wconfig.SettingsType
			if err := json.Unmarshal(data, &settings); err != nil {
				return nil, fmt.Errorf("%s is not a list of accounts: %w", wconfig.ConfigKey_AgentAccounts, err)
			}
			cache.put(path, settings.AgentAccounts)
			return settings.AgentAccounts, nil
		},
		Write: func(accounts []Account) error {
			if len(accounts) == 0 {
				return wconfig.SetBaseConfigValue(waveobj.MetaMapType{wconfig.ConfigKey_AgentAccounts: nil})
			}
			list := make([]any, len(accounts))
			for i, a := range accounts {
				entry := map[string]any{"id": a.Id, "agent": a.Agent, "name": a.Name, "folder": a.Folder}
				if a.CreatedAt != 0 {
					entry["createdat"] = a.CreatedAt
				}
				list[i] = entry
			}
			return wconfig.SetBaseConfigValue(waveobj.MetaMapType{wconfig.ConfigKey_AgentAccounts: list})
		},
	}
}
