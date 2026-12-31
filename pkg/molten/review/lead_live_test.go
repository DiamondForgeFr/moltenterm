// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// #3177: a lead that no longer runs is offered with what its resume loses of its start options, as its terminal noted them;
// a lead whose terminal is gone or noted nothing is said to be unknown, never without options.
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
	for name, options := range map[string]any{
		"Arthur": termupdate.AgentOptions{Agent: molten.AgentIdClaude, At: 200, Names: []string{"--tools"}, Limits: []string{"--tools"}},
		"Bruno":  termupdate.AgentOptions{Agent: molten.AgentIdClaude, At: 200},
		"Chloe":  nil,
	} {
		meta := waveobj.MetaMapType{waveobj.MetaKey_View: "term", molten.AgentFirstNameMetaKey: name, molten.AgentFirstNameAtMetaKey: 100}
		if options != nil {
			meta[molten.AgentOptionsMetaKey] = options
		}
		if err := wstore.DBInsert(ctx, &waveobj.Block{OID: "block-" + name, Meta: meta}); err != nil {
			t.Fatal(err)
		}
	}
	for name, code := range map[string]string{
		"Arthur":  "termupdate.resume.onlylimit",
		"Bruno":   "",
		"Chloe":   "termupdate.resume.optionsunread",
		"Delphin": "termupdate.resume.optionsunread",
	} {
		sess, ok := liveLeadSession(ctx, name, molten.AgentIdClaude, dataDir)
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
		if got != code || (sess.Losses == "") != (code == "") {
			t.Errorf("%s: %q, says %q, want %q", name, got, sess.Losses, code)
		}
	}
}
