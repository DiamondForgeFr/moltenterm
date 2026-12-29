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
// folders at every look at the sessions, and the file is read again only when it changed. A file that could not be
// parsed is kept as its error, under the same rule (#2702): every terminal start would otherwise parse it again.
type readCache struct {
	lock     sync.Mutex
	size     int64
	modTime  time.Time
	accounts []Account
	err      error
	valid    bool
}

// get answers the list, or the error, read under the same stat; a nil info (no file) is never cached.
func (c *readCache) get(info os.FileInfo) ([]Account, bool, error) {
	if info == nil {
		return nil, false, nil
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	if !c.valid || info.Size() != c.size || !info.ModTime().Equal(c.modTime) {
		return nil, false, nil
	}
	return slices.Clone(c.accounts), true, c.err
}

// put keeps a list, or the error its read gave, under the stat taken before it was read: a write that lands while the
// file is read changes the stat, so the next read looks again instead of trusting content that is older than its key.
func (c *readCache) put(info os.FileInfo, accounts []Account, err error) {
	if info == nil {
		return
	}
	c.lock.Lock()
	defer c.lock.Unlock()
	c.size, c.modTime, c.accounts, c.err, c.valid = info.Size(), info.ModTime(), slices.Clone(accounts), err, true
}

// ConfigStore is the setting in wavesrv's configuration folder. An unreadable file is an error, and the caller counts
// the accounts as unreadable (never as none), so a workspace bound to one never starts on another by accident.
func ConfigStore() SettingsStore {
	cache := &readCache{}
	return SettingsStore{
		Read: func() ([]Account, error) {
			path := filepath.Join(wavebase.GetWaveConfigDir(), wconfig.SettingsFile)
			info, _ := os.Stat(path)
			if accounts, ok, err := cache.get(info); ok {
				return accounts, err
			}
			m, cerrs := wconfig.ReadWaveHomeConfigFile(wconfig.SettingsFile)
			if len(cerrs) > 0 {
				err := fmt.Errorf("the settings file is unreadable: %s", cerrs[0].Err)
				cache.put(info, nil, err)
				return nil, err
			}
			raw, ok := m[wconfig.ConfigKey_AgentAccounts]
			if !ok || raw == nil {
				cache.put(info, nil, nil)
				return nil, nil
			}
			data, err := json.Marshal(map[string]any{wconfig.ConfigKey_AgentAccounts: raw})
			if err != nil {
				return nil, err
			}
			var settings wconfig.SettingsType
			if err := json.Unmarshal(data, &settings); err != nil {
				err = fmt.Errorf("%s is not a list of accounts: %w", wconfig.ConfigKey_AgentAccounts, err)
				cache.put(info, nil, err)
				return nil, err
			}
			cache.put(info, settings.AgentAccounts, nil)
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
				for key, value := range map[string]string{"color": a.Color, "label": a.Label, "icon": a.Icon} {
					if value != "" {
						entry[key] = value
					}
				}
				list[i] = entry
			}
			return wconfig.SetBaseConfigValue(waveobj.MetaMapType{wconfig.ConfigKey_AgentAccounts: list})
		},
	}
}
