// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransferwire

import (
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func write(t *testing.T, path string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func tempRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func TestACheckKeepsTheOrderAndEchoesTheUris(t *testing.T) {
	t.Parallel()
	root := tempRoot(t)
	write(t, filepath.Join(root, "from", "a.txt"), "a")
	write(t, filepath.Join(root, "from", "b.txt"), "b")
	write(t, filepath.Join(root, "to", "b.txt"), "older")
	res := RunCheck(t.Context(), filetransfer.Local, wshrpc.CommandRemoteFileTransferCheckData{
		Srcs:    []string{filepath.Join(root, "from", "a.txt"), filepath.Join(root, "from", "b.txt"), filepath.Join(root, "from", "gone.txt")},
		DestDir: filepath.Join(root, "to"),
	})
	if res.DestPath != filepath.Join(root, "to") || res.DestCode != "" || len(res.Entries) != 3 || res.Clashes != 1 {
		t.Fatalf("%+v", res)
	}
	want := []wshrpc.FileTransferCheckEntry{
		{SrcUri: filepath.Join(root, "from", "a.txt"), Name: "a.txt", Kind: filetransfer.KindFile},
		{SrcUri: filepath.Join(root, "from", "b.txt"), Name: "b.txt", Kind: filetransfer.KindFile, Clash: true, ClashKind: filetransfer.KindFile, KeepName: "b (2).txt"},
		{SrcUri: filepath.Join(root, "from", "gone.txt"), Name: "gone.txt", Kind: filetransfer.KindMissing, Code: filetransfer.CodeMissing},
	}
	for i := range want {
		got := res.Entries[i]
		got.Message = ""
		if !reflect.DeepEqual(got, want[i]) {
			t.Errorf("entry %d: %+v, want %+v", i, got, want[i])
		}
	}
}

// Every field of an engine entry reaches the wire.
func TestEveryFieldOfACheckEntryReachesTheWire(t *testing.T) {
	t.Parallel()
	if got, want := reflect.TypeOf(wshrpc.FileTransferCheckEntry{}).NumField(), reflect.TypeOf(filetransfer.CheckEntry{}).NumField(); got != want {
		t.Fatalf("the wire entry has %d fields and the engine's has %d", got, want)
	}
	if got, want := reflect.TypeOf(wshrpc.FileTransferCheckRtnData{}).NumField(), reflect.TypeOf(filetransfer.CheckResult{}).NumField()+2; got != want {
		t.Fatalf("the wire check has %d fields: the engine's %d and the two that the server adds (outside, boundpath)", got, want-2)
	}
}

func TestATransferRunsTheEngineAndAnswersOnTheWire(t *testing.T) {
	t.Parallel()
	root := tempRoot(t)
	write(t, filepath.Join(root, "from", "album", "a.txt"), "alpha")
	mustMkdir(t, filepath.Join(root, "to"))
	res := RunTransfer(t.Context(), filetransfer.Local, MakeRegistry(), wshrpc.CommandRemoteFileTransferData{
		Src: filepath.Join(root, "from", "album"), DestDir: filepath.Join(root, "to"), Move: true,
	}, nil)
	if res.Status != filetransfer.StatusDone || res.DestPath != filepath.Join(root, "to", "album") || res.Method != filetransfer.MethodRename {
		t.Fatalf("%+v", res)
	}
	if _, err := os.Lstat(filepath.Join(root, "from", "album")); !os.IsNotExist(err) {
		t.Fatal("the source is still there")
	}
	clash := RunTransfer(t.Context(), filetransfer.Local, MakeRegistry(), wshrpc.CommandRemoteFileTransferData{
		Src: filepath.Join(root, "to", "album", "a.txt"), DestDir: filepath.Join(root, "to", "album"), OnClash: "overwrite",
	}, nil)
	if clash.Status != filetransfer.StatusRefused || clash.Code != filetransfer.CodeInvalid {
		t.Fatalf("%+v", clash)
	}
}

func mustMkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestATokenInFlightIsRefused(t *testing.T) {
	t.Parallel()
	root := tempRoot(t)
	write(t, filepath.Join(root, "from", "a.txt"), "a")
	mustMkdir(t, filepath.Join(root, "to"))
	reg := MakeRegistry()
	if _, ok := reg.Add("same", func() {}); !ok {
		t.Fatal("the token was refused")
	}
	res := RunTransfer(t.Context(), filetransfer.Local, reg, wshrpc.CommandRemoteFileTransferData{
		Src: filepath.Join(root, "from", "a.txt"), DestDir: filepath.Join(root, "to"), Token: "same",
	}, nil)
	if res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeInvalid {
		t.Fatalf("%+v", res)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "to")); len(entries) != 0 {
		t.Fatal("a refused transfer wrote")
	}
}

// blockingFS holds the first file the engine creates until the test lets it go, so that the test can cancel in the
// middle of a copy.
type blockingFS struct {
	filetransfer.FS
	started chan struct{}
	release chan struct{}
}

func (b *blockingFS) OpenDir(path string) (filetransfer.Dir, error) {
	d, err := b.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &blockingDir{Dir: d, fs: b}, nil
}

// blockingDir is a folder the engine opened: a file is created in it through its name, never by a path.
type blockingDir struct {
	filetransfer.Dir
	fs *blockingFS
}

func (d *blockingDir) Create(name string, perm fs.FileMode) (filetransfer.WriteFile, error) {
	select {
	case d.fs.started <- struct{}{}:
		<-d.fs.release
	default:
	}
	return d.Dir.Create(name, perm)
}

func (d *blockingDir) OpenDir(name string) (filetransfer.Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &blockingDir{Dir: sub, fs: d.fs}, nil
}

// The caller of a unary call cannot cancel it: a second call does, by the token, and the transfer ends cancelled, with
// nothing left behind and the token free again.
func TestACancelByTokenStopsATransferInTheMiddle(t *testing.T) {
	t.Parallel()
	root := tempRoot(t)
	for _, name := range []string{"a", "b", "c"} {
		write(t, filepath.Join(root, "from", "album", name+".txt"), name)
	}
	mustMkdir(t, filepath.Join(root, "to"))
	fsys := &blockingFS{FS: filetransfer.OSFS(), started: make(chan struct{}, 1), release: make(chan struct{})}
	reg := MakeRegistry()
	answer := make(chan *wshrpc.FileTransferRtnData, 1)
	go func() {
		answer <- RunTransfer(t.Context(), filetransfer.MakeEngine(fsys), reg, wshrpc.CommandRemoteFileTransferData{
			Src: filepath.Join(root, "from", "album"), DestDir: filepath.Join(root, "to"), Token: "run-1", OnClash: filetransfer.ClashKeepBoth,
		}, nil)
	}()
	<-fsys.started
	if !reg.Cancel("run-1") {
		t.Fatal("the transfer is not registered while it runs")
	}
	close(fsys.release)
	res := <-answer
	if res.Status != filetransfer.StatusCanceled || res.Code != filetransfer.CodeCanceled {
		t.Fatalf("%+v", res)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "to")); len(entries) != 0 {
		t.Fatalf("a cancelled transfer left %d entries", len(entries))
	}
	if _, err := os.Stat(filepath.Join(root, "from", "album", "c.txt")); err != nil {
		t.Fatal("the source was touched")
	}
	if reg.Cancel("run-1") {
		t.Fatal("the token of a finished transfer is still registered")
	}
}
