// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

// localrouteCaller is who a request comes from, as the router proves it.
type localrouteCaller struct {
	window, electron, terminal bool
}

func (c localrouteCaller) caller() localroute.Caller {
	return localroute.Caller{Source: "test", IsWindow: c.window, IsElectron: c.electron, IsLocalTerminal: c.terminal}
}

func testNow() time.Time {
	return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
}
