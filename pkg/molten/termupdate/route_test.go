// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/png"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/convimage"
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
	attachCommands := []string{ConversationImageStageCommand, ConversationImageDropCommand, ConversationFilesCommand, ConversationSlashCommand,
		ConversationImageReadCommand, ConversationDraftCommand, ConversationPromptCommand}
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

// #3197: a window reads and changes the draft of a terminal, and reads an image of it back.
func TestRouteOfADraft(t *testing.T) {
	e := routetest.Make(t)
	s := &service{updater: MakeUpdater(Env{Now: time.Now}), images: convimage.MakeStore(t.TempDir())}
	link, err := localroute.MakeLink(e.Router, s.route())
	if err != nil {
		t.Fatal(err)
	}
	var png bytes.Buffer
	if err := pngEncode(&png); err != nil {
		t.Fatal(err)
	}
	ask := func(command string, req any) map[string]any {
		t.Helper()
		answer, errStr := routetest.Ask(t, link, e.Window(), command, req)
		if errStr != "" {
			t.Fatalf("%s: %s", command, errStr)
		}
		data, _ := answer.(map[string]any)
		return data
	}
	kept := s.images.Stage(routetest.TerminalBlock, png.Bytes())
	image := ask(ConversationImageReadCommand, map[string]any{"blockid": routetest.TerminalBlock, "id": kept.Id})
	if image["mime"] != "image/png" || image["data"] != base64.StdEncoding.EncodeToString(png.Bytes()) {
		t.Errorf("the image came back as %v", image["mime"])
	}
	if gone := ask(ConversationImageReadCommand, map[string]any{"blockid": routetest.TerminalBlock, "id": "x"}); gone["data"] != nil {
		t.Errorf("an image that is not there: %v", gone)
	}
	edit := map[string]any{"client": "w1", "seq": 1, "was": map[string]any{"text": ""},
		"now": map[string]any{"text": "look " + imageMark, "images": []any{map[string]any{"id": kept.Id}}}}
	view := ask(ConversationDraftCommand, map[string]any{"blockid": routetest.TerminalBlock, "edit": edit})
	if images, _ := view["images"].([]any); view["text"] != "look "+imageMark || len(images) != 1 {
		t.Errorf("the draft is %v", view)
	}
	_, errStr := routetest.Ask(t, link, e.Window(), ConversationDraftCommand, map[string]any{"blockid": routetest.TerminalBlock, "edit": "my secret words"})
	if errStr == "" || strings.Contains(errStr, "secret") {
		t.Errorf("a request that cannot be read: %q", errStr)
	}
}

func pngEncode(b *bytes.Buffer) error {
	return png.Encode(b, image.NewRGBA(image.Rect(0, 0, 3, 2)))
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
