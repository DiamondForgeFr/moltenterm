// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"errors"
	"os/exec"
)

// The panes of the system's settings a proposal of the system band opens (FR-MC-052 AC6). MoltenTerm opens a pane on the
// developer's click and changes nothing in it: the address is one of this fixed list, picked by the id of a proposal, and
// never a string that came from data, a request or a record.

var panes = map[string]map[string]string{
	SystemDarwin: {
		PaneDevTools: "x-apple.systempreferences:com.apple.preference.security?Privacy_DevTools",
		PaneIndexing: "x-apple.systempreferences:com.apple.Spotlight-Settings.extension",
	},
}

// ErrNoPane: the id names no pane of this system's list.
var ErrNoPane = errors.New("no such settings pane on this system")

// Opener opens an address of the system. The one tests give opens nothing.
type Opener func(address string) error

// PaneAddress is the address of pane on system, from the fixed list.
func PaneAddress(system string, pane string) (string, bool) {
	address, ok := panes[system][pane]
	return address, ok
}

// HasPane: the system has this pane in its list, so a proposal of the system band is made for it.
func HasPane(system string, pane string) bool {
	_, ok := PaneAddress(system, pane)
	return ok
}

// OpenPane opens the pane through opener, and refuses an id that is not on the system's list.
func OpenPane(system string, pane string, opener Opener) error {
	address, ok := PaneAddress(system, pane)
	if !ok {
		return ErrNoPane
	}
	if opener == nil {
		return errors.New("nothing can open a settings pane here")
	}
	return opener(address)
}

// SystemOpener opens an address with the system's own opener. Only wavesrv wires it in; no test does.
func SystemOpener(address string) error {
	return exec.Command("open", address).Run()
}
