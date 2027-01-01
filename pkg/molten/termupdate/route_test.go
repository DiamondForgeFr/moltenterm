// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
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

// #3197: only a local terminal's own programs answer a key pressed in it, and for that terminal alone, whichever they name.
func TestPromptCommandsAreTheTerminalsOwn(t *testing.T) {
	e := routetest.Make(t)
	asked := ""
	s := &service{updater: MakeUpdater(Env{
		LoadJob: func(context.Context, string) (*waveobj.Block, *waveobj.Job, error) { return nil, nil, nil },
		ReadTable: func() (*proctree.Table, error) {
			return proctree.MakeTable([]proctree.Proc{{Pid: 7, Ppid: 6, Pgid: 6, Tpgid: 6}, {Pid: 6, Ppid: 1, Pgid: 6, Tpgid: 6, Name: "claude"}}), nil
		},
		IsPromptHelper: func(pid int32) bool { return pid == 7 },
		PromptKeys: func(blockId string) PromptKeys {
			asked = blockId
			return PromptKeys{}
		},
	})}
	link, err := localroute.MakeLink(e.Router, s.route())
	if err != nil {
		t.Fatal(err)
	}
	req := map[string]any{"blockid": "block-other", "pid": 7, "id": "x"}
	others := append([]routetest.From{e.Window(), e.Electron()}, e.Forged()...)
	for _, command := range []string{agenteditor.CallCommand, agenteditor.TextCommand, agenteditor.WrittenCommand} {
		routetest.MustRefuse(t, link, others, command, req)
	}
	answer, errStr := routetest.Ask(t, link, e.Terminal(), agenteditor.CallCommand, req)
	// The link of the test is no socket, so the system names no process: the one the caller names changes nothing.
	if data, _ := answer.(map[string]any); errStr != "" || data["do"] != agenteditor.DoEditor || asked != "" {
		t.Fatalf("the terminal's call: %v %q, asked for %q", answer, errStr, asked)
	}
	caller := localroute.Caller{IsLocalTerminal: true, BlockId: routetest.TerminalBlock, Pid: 7}
	if _, err := s.handlePrompt(agenteditor.CallCommand, caller, req); err != nil || asked != routetest.TerminalBlock {
		t.Fatalf("the call of a known process: %v, asked for %q", err, asked)
	}
	// A request that cannot be read is refused without a word of what it held.
	if _, errStr := routetest.Ask(t, link, e.Terminal(), agenteditor.TextCommand, map[string]any{"text": []string{"a draft"}}); errStr == "" || strings.Contains(errStr, "draft") {
		t.Fatalf("a bad request: %q", errStr)
	}
}
