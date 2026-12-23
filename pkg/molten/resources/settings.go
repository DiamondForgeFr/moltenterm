// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

// The developer's own numbers (#2773, FR-SHELL-161). The budget is a formula with fixed shares, and the settings let them
// set it by hand when it is too strict or too loose. A number wins over the formula, a value that is not a number in its
// range is automatic, and the slots never go below one.

const (
	// The ranges of the settings: the schema and the settings screen say the same (pkg/wconfig, pkg/molten/settingsmeta).
	MinSettingReserveCores  = 1
	MaxSettingReserveCores  = 32
	MinSettingReserveMemGiB = 1
	MaxSettingReserveMemGiB = 512
	MinSettingSlots         = 1
	MaxSettingSlots         = MaxSlots
	MinSettingAgents        = 1
	MaxSettingAgents        = 32
)

// RawSettings are the four values as settings.json holds them: nil is automatic. The package reads no configuration of its
// own, so wavesrv hands the values over (pkg/molten/attention).
type RawSettings struct {
	ReserveCores  *int64
	ReserveMemGiB *int64
	Slots         *int64
	Agents        *int64
	// FreeIdle is the switch "free an idle slot by itself" (#3063): nil is automatic, which is on.
	FreeIdle *bool
}

// SettingsOf reads the raw values: a value out of its range is automatic, as is one that is missing.
func SettingsOf(raw RawSettings) Settings {
	return Settings{
		ReserveCores: int(inRange(raw.ReserveCores, MinSettingReserveCores, MaxSettingReserveCores)),
		ReserveMem:   inRange(raw.ReserveMemGiB, MinSettingReserveMemGiB, MaxSettingReserveMemGiB) * GiB,
		Slots:        int(inRange(raw.Slots, MinSettingSlots, MaxSettingSlots)),
		Agents:       int(inRange(raw.Agents, MinSettingAgents, MaxSettingAgents)),
		FreeIdleOff:  raw.FreeIdle != nil && !*raw.FreeIdle,
	}
}

func inRange(value *int64, lowest int64, highest int64) int64 {
	if value == nil || *value < lowest || *value > highest {
		return 0
	}
	return *value
}

// fitting is what the settings still say once the computer is known: a reserve that leaves nothing of the computer (as many
// cores as it has, or all its memory) is out of range for it, so it is automatic. Budget calls it, so that every caller
// reads the same.
func (s Settings) fitting(m Machine) Settings {
	if s.ReserveCores >= max(m.Cores, 1) {
		s.ReserveCores = 0
	}
	if m.MemTotal > 0 && s.ReserveMem >= m.MemTotal {
		s.ReserveMem = 0
	}
	return s
}

// Setting is one of the four numbers in a View: whether the developer's number is the one in use, what is in use, and what
// the formula alone gives with the other settings as they are ("auto: 2 slots"). The memory is in bytes.
type Setting struct {
	Set   bool  `json:"set"`
	Value int64 `json:"value"`
	Auto  int64 `json:"auto"`
}

// Switch is a setting that is on or off: whether the developer's choice is in force (it differs from automatic), what is in
// use, and what automatic gives.
type Switch struct {
	Set   bool `json:"set"`
	Value bool `json:"value"`
	Auto  bool `json:"auto"`
}

// SettingsView is what the settings say in a View.
type SettingsView struct {
	ReserveCores Setting `json:"reservecores"`
	ReserveMem   Setting `json:"reservemem"`
	Slots        Setting `json:"slots"`
	Agents       Setting `json:"agents"`
	// FreeIdle: an idle slot is freed by itself when another run waits (#3063). On unless the developer turned it off.
	FreeIdle Switch `json:"freeidle"`
}
