// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// The settings a proposal of the budget writes: the keys of the resources cog, by the name a proposal carries. They are the
// consent keys of pkg/wshrpc/wshserver/moltenterm_configguard.go, which only a window may set through the RPC; wavesrv writes
// them here only for the window's confirmed click (the commands of the tune that change something are window-only).
var tuneSettingKeys = map[string]string{
	ciTuneSlots:  wconfig.ConfigKey_MoltenResourcesSlots,
	ciTuneCores:  wconfig.ConfigKey_MoltenResourcesReserveCores,
	ciTuneAgents: wconfig.ConfigKey_MoltenResourcesAgents,
}

// WriteResourcesSetting sets one of the resources settings; a nil value takes it away, which is automatic.
func WriteResourcesSetting(setting string, value *int64) error {
	key, ok := tuneSettingKeys[setting]
	if !ok {
		return fmt.Errorf("%q is not a setting the tune writes", setting)
	}
	if value == nil {
		return wconfig.SetBaseConfigValue(waveobj.MetaMapType{key: nil})
	}
	return wconfig.SetBaseConfigValue(waveobj.MetaMapType{key: *value})
}

// SystemTune is the tune as wavesrv has it: the live budget, the settings writer and the system's own opener.
func SystemTune() CiTuneSetup {
	return CiTuneSetup{Budget: attention.ResourcesView, Write: WriteResourcesSetting, Open: tune.SystemOpener}
}
