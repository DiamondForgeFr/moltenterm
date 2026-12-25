// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshremote

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// The file panel lists an entry below the home folder as "~/...", on this computer too (the local connection is served by
// this ServerImpl, cmd/server/main-server.go). The panel hands that path as it is to the main process, which reads a
// leading "~/" as its home folder before it trashes the entry (emain/moltenterm-file-trash.ts, #2899) and to Copy paths,
// which writes the home folder's own path. That form is the contract those two read: this test fails when the listing
// changes it, so they change with it.
func TestListingNamesEntriesBelowHomeWithTilde(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := filepath.Join(home, "project")
	if err := os.MkdirAll(project, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, "notes.md"), []byte("neutral content"), 0644); err != nil {
		t.Fatal(err)
	}
	impl := &ServerImpl{}
	ch := impl.RemoteListEntriesCommand(context.Background(), wshrpc.CommandRemoteListEntriesData{Path: project})
	var paths []string
	for resp := range ch {
		if resp.Error != nil {
			t.Fatal(resp.Error)
		}
		for _, info := range resp.Response.FileInfo {
			paths = append(paths, info.Path)
		}
	}
	if len(paths) != 1 || paths[0] != "~/project/notes.md" {
		t.Fatalf("want the entry listed as ~/project/notes.md, got %v", paths)
	}
}
