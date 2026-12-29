// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// What wavesrv tells the budget at startup (#2773, FR-SHELL-161): where the developer's settings are, and where the data
// lives, which the shares learned from this computer's own agents are kept in and the free space is read on. Tests do not
// start it, so they never read the real settings nor write into the real data folder.

// resourceSettings are the developer's four numbers as settings.json holds them now: a number out of its range is automatic.
func resourceSettings() resources.Settings {
	settings := wconfig.GetWatcher().GetFullConfig().Settings
	return resources.SettingsOf(resources.RawSettings{
		ReserveCores:  settings.MoltenResourcesReserveCores,
		ReserveMemGiB: settings.MoltenResourcesReserveMem,
		Slots:         settings.MoltenResourcesSlots,
		Agents:        settings.MoltenResourcesAgents,
		FreeIdle:      settings.MoltenResourcesFreeIdle,
	})
}

func startResources() {
	resources.Default.UseSettings(resourceSettings)
	resources.Default.UseDataDir(wavebase.GetWaveDataDir)
	startIdleLook()
}
