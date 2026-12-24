// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// #662: no terminal, local or remote, types into a terminal, steps an agent's permission mode up, restarts or
// interrupts it; a window still does.
func TestRouteAnswersWindowsOnly(t *testing.T) {
	e := routetest.Make(t)
	s := &service{}
	link, err := localroute.MakeLink(e.Router, s.route())
	if err != nil {
		t.Fatal(err)
	}
	req := map[string]any{"blockid": "block-other", "action": "mode", "confirmed": true}
	attachCommands := []string{ConversationImageStageCommand, ConversationImageDropCommand, ConversationFilesCommand, ConversationSlashCommand}
	for _, command := range append([]string{ListCommand, CheckCommand, RunCommand, AgentInputInfoCommand, AgentInputCommand, AgentRestartCommand, ConversationSendCommand}, attachCommands...) {
		routetest.MustRefuse(t, link, e.NonWindows(), command, req)
	}
	// FR-CONV-003 (#3070), AC-7 to AC-9: the images, the files and the commands of a message are the window's own as well. A
	// terminal, an agent or a page reads no folder of another terminal and stages no image through them, not even for its own block.
	for _, command := range attachCommands {
		routetest.MustRefuse(t, link, []routetest.From{e.Terminal()}, command, map[string]any{"blockid": routetest.TerminalBlock, "data": "iVBORw0KGgo=", "ids": []string{"x"}})
	}
	ownBlock := map[string]any{"blockid": routetest.TerminalBlock, "confirmed": true}
	routetest.MustRefuse(t, link, []routetest.From{e.Terminal()}, AgentInputCommand, ownBlock)
	// FR-CONV-003 (#3070): no agent, terminal or page sends a message the conversation view would, not even into its own
	// terminal: only a window's key or click does.
	routetest.MustRefuse(t, link, []routetest.From{e.Terminal()}, ConversationSendCommand, map[string]any{"blockid": routetest.TerminalBlock, "text": "hello"})
	if _, errStr := routetest.Ask(t, link, e.Window(), ListCommand, nil); errStr != "" {
		t.Fatalf("the window's list: %s", errStr)
	}
}
