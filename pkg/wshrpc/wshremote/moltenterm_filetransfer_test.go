// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package wshremote

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func writeFile(t *testing.T, path string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// The host's connection server answers the three commands of a transfer with the engine, on the host's own paths.
func TestTheHostCopiesAFolderAndAnswersTheCheck(t *testing.T) {
	t.Parallel()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "from", "album", "a.txt"), "alpha")
	writeFile(t, filepath.Join(root, "from", "album", "sub", "b.txt"), "bravo")
	if err := os.MkdirAll(filepath.Join(root, "to"), 0o755); err != nil {
		t.Fatal(err)
	}
	impl := &ServerImpl{}

	check, err := impl.RemoteFileTransferCheckCommand(t.Context(), wshrpc.CommandRemoteFileTransferCheckData{
		Srcs: []string{filepath.Join(root, "from", "album")}, DestDir: filepath.Join(root, "to"),
	})
	if err != nil || check.Clashes != 0 || len(check.Entries) != 1 || check.Entries[0].Kind != filetransfer.KindFolder || check.Entries[0].SrcUri != filepath.Join(root, "from", "album") {
		t.Fatalf("%+v %v", check, err)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "to")); len(entries) != 0 {
		t.Fatal("a check wrote")
	}

	res, err := impl.RemoteFileTransferCommand(t.Context(), wshrpc.CommandRemoteFileTransferData{
		Src: filepath.Join(root, "from", "album"), DestDir: filepath.Join(root, "to"), Token: "host-run",
	})
	if err != nil || res.Status != filetransfer.StatusDone || res.Files != 2 || res.DestPath != filepath.Join(root, "to", "album") {
		t.Fatalf("%+v %v", res, err)
	}
	if got, _ := os.ReadFile(filepath.Join(root, "to", "album", "sub", "b.txt")); string(got) != "bravo" {
		t.Fatalf("%q", got)
	}

	if found, err := impl.RemoteFileTransferCancelCommand(t.Context(), wshrpc.CommandFileTransferCancelData{Token: "host-run"}); err != nil || found {
		t.Fatalf("a finished transfer was found: %v %v", found, err)
	}
	clash, err := impl.RemoteFileTransferCommand(t.Context(), wshrpc.CommandRemoteFileTransferData{
		Src: filepath.Join(root, "from", "album"), DestDir: filepath.Join(root, "to"),
	})
	if err != nil || clash.Status != filetransfer.StatusClash {
		t.Fatalf("%+v %v", clash, err)
	}
}
