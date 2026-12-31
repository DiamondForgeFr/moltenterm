// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// #3177: a lead that no longer runs is offered with what its resume loses of its start options, as its terminal noted them.
// They are unknown, never none, when nothing says for sure that the terminal and its note are the lead's.
func TestAGoneLeadTellsTheOptionsItsResumeLoses(t *testing.T) {
	serialTest(t, "opens the process-wide store")
	dataDir := t.TempDir()
	saved := wavebase.DataHome_VarCache
	wavebase.DataHome_VarCache = dataDir
	t.Cleanup(func() { wavebase.DataHome_VarCache = saved })
	if err := os.MkdirAll(filepath.Join(dataDir, wavebase.WaveDBDir), 0700); err != nil {
		t.Fatal(err)
	}
	if err := wstore.InitWStore(); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	project, other := filepath.Join(dataDir, "project"), filepath.Join(dataDir, "other")
	limited := termupdate.AgentOptions{Agent: molten.AgentIdClaude, Names: []string{"--tools"}, Limits: []string{"--tools"}}
	none := termupdate.AgentOptions{Agent: molten.AgentIdClaude}
	const unread = "termupdate.resume.optionsunread"
	type terminal struct {
		cwd     string
		options any
		guessed bool
		// runs: an agent ran there since, whose options are not noted yet.
		runs bool
	}
	for name, tc := range map[string]struct {
		terminals []terminal
		code      string
	}{
		"Arthur":  {[]terminal{{cwd: project, options: limited}}, "termupdate.resume.onlylimit"},
		"Bruno":   {[]terminal{{cwd: filepath.Join(project, "sub"), options: none}}, ""},
		"Chloe":   {[]terminal{{cwd: project}}, unread},
		"Delphin": {nil, unread},
		// An agent of another project drew the name once the lead was gone.
		"Elise": {[]terminal{{cwd: other, options: none}}, unread},
		// A lead resumed once: its first terminal keeps the name too.
		"Felix":  {[]terminal{{cwd: project, options: none}, {cwd: project, options: limited}}, unread},
		"Gaston": {[]terminal{{cwd: project, options: none, guessed: true}}, unread},
		"Hugo":   {[]terminal{{cwd: project, options: none, runs: true}}, unread},
	} {
		sure := map[string]bool{}
		for i, term := range tc.terminals {
			meta := waveobj.MetaMapType{waveobj.MetaKey_View: "term", waveobj.MetaKey_CmdCwd: term.cwd, molten.AgentFirstNameMetaKey: name}
			if term.options != nil {
				meta[molten.AgentOptionsMetaKey] = term.options
			}
			id := name + string(rune('0'+i))
			sure[id] = !term.guessed
			if term.runs {
				t.Cleanup(func() { attention.ForgetBlock(id) })
				attention.ScanTerminalOutput(id, []byte("\x1b]16162;C;{\"cmd64\":\"Y2xhdWRl\"}\x07\x1b]16162;D;{\"exitcode\":0}\x07"))
			}
			if err := wstore.DBInsert(ctx, &waveobj.Block{OID: id, Meta: meta}); err != nil {
				t.Fatal(err)
			}
		}
		sess, ok := leadSessionOf(ctx, name, molten.AgentIdClaude, project, func(blockId string, _ string) companion.ResumeSession {
			return companion.ResumeSession{Path: "/made-up/0a1b2c3d-1111-2222-3333-444455556666.jsonl", Sure: sure[blockId]}
		})
		if !ok {
			t.Fatalf("%s cannot be resumed", name)
		}
		got := ""
		if text := sess.LossesText; text != nil {
			got = text.Code
			if first := text.Parts["first"]; first != nil {
				got = first.Code
			}
		}
		if got != tc.code || (sess.Losses == "") != (tc.code == "") {
			t.Errorf("%s: %q, says %q, want %q", name, got, sess.Losses, tc.code)
		}
	}
}
