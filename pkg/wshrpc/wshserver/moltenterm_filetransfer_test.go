// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package wshserver

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// A deadline only bounds a failing run: every test waits for the signal it expects.
const transferTestLimit = time.Minute

const transferTestHost = "dev@build.example"

func localUri(path string) string {
	return "wsh://local/" + path
}

func hostUri(path string) string {
	return "wsh://" + transferTestHost + "/" + path
}

func transferRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func writeTestFile(t *testing.T, path string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// transferSeams puts the calls to a host and the asker back when the test ends.
func transferSeams(t *testing.T) {
	t.Helper()
	savedCheck, savedTransfer, savedCancel := moltenForwardCheck, moltenForwardTransfer, moltenForwardCancel
	savedRetry, savedGrace, savedAsker, savedLocal := moltenTransferCancelRetry, moltenTransferCancelGrace, moltenTransferAsker, filetransfer.Local
	t.Cleanup(func() {
		moltenForwardCheck, moltenForwardTransfer, moltenForwardCancel = savedCheck, savedTransfer, savedCancel
		moltenTransferCancelRetry, moltenTransferCancelGrace, moltenTransferAsker, filetransfer.Local = savedRetry, savedGrace, savedAsker, savedLocal
	})
	moltenForwardCheck = func(context.Context, string, wshrpc.CommandRemoteFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
		return nil, errors.New("a test reached a host it did not expect")
	}
	moltenForwardTransfer = func(context.Context, string, wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
		return nil, errors.New("a test reached a host it did not expect")
	}
	moltenForwardCancel = func(string, string) (bool, error) {
		return false, errors.New("a test reached a host it did not expect")
	}
}

func TestTransferOfAFolderOnThisComputer(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	writeTestFile(t, filepath.Join(root, "from", "album", "notes.md"), "notes")
	writeTestFile(t, filepath.Join(root, "from", "album", "sub", "a.txt"), "alpha")
	if err := os.Symlink(filepath.Join(root, "outside"), filepath.Join(root, "from", "album", "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "to"), 0o755); err != nil {
		t.Fatal(err)
	}
	ws := &WshServer{}

	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
		SrcUri: localUri(filepath.Join(root, "from", "album")), DestUri: localUri(filepath.Join(root, "to")),
	})

	if err != nil || res.Status != filetransfer.StatusDone || res.DestPath != filepath.Join(root, "to", "album") || res.Files != 2 || res.Links != 1 || res.Method != filetransfer.MethodCopy {
		t.Fatalf("%+v %v", res, err)
	}
	if target, _ := os.Readlink(filepath.Join(root, "to", "album", "link")); target != filepath.Join(root, "outside") {
		t.Fatalf("the link was not kept as a link: %q", target)
	}
	if _, err := os.Stat(filepath.Join(root, "from", "album", "notes.md")); err != nil {
		t.Fatal("a copy removed its source")
	}

	again, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
		SrcUri: localUri(filepath.Join(root, "from", "album")), DestUri: localUri(filepath.Join(root, "to")), Move: true,
	})
	if err != nil || again.Status != filetransfer.StatusClash || again.ClashKind != filetransfer.KindFolder {
		t.Fatalf("the clash is not reported, and the call answers it: %+v %v", again, err)
	}
	merged, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
		SrcUri: localUri(filepath.Join(root, "from", "album")), DestUri: localUri(filepath.Join(root, "to")), Move: true, OnClash: filetransfer.ClashReplace,
	})
	if err != nil || merged.Status != filetransfer.StatusDone || !merged.Merged || merged.Method != filetransfer.MethodCopyRemove {
		t.Fatalf("%+v %v", merged, err)
	}
	if _, err := os.Lstat(filepath.Join(root, "from", "album")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the source of a move is still there")
	}
}

func TestTransferBetweenTwoComputersIsRefusedBeforeAnythingIsWritten(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	writeTestFile(t, filepath.Join(root, "from", "a.txt"), "a")
	ws := &WshServer{}
	for name, data := range map[string]wshrpc.CommandFileTransferData{
		"this computer to a host":  {SrcUri: localUri(filepath.Join(root, "from", "a.txt")), DestUri: hostUri("/tmp")},
		"a host to this computer":  {SrcUri: hostUri("/tmp/a.txt"), DestUri: localUri(root)},
		"a host to another host":   {SrcUri: hostUri("/tmp/a.txt"), DestUri: "wsh://other@server//tmp"},
		"a host to a distribution": {SrcUri: hostUri("/tmp/a.txt"), DestUri: "wsh://wsl://Ubuntu//tmp"},
	} {
		res, err := ws.FileTransferCommand(context.Background(), data)
		if err != nil || res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeCrossHost || res.Message == "" {
			t.Errorf("%s: %+v %v", name, res, err)
		}
	}
	if entries, _ := os.ReadDir(root); len(entries) != 1 {
		t.Fatalf("the folder holds %d entries", len(entries))
	}
}

func TestTransferRefusesWhatIsNotAFileOfAComputer(t *testing.T) {
	transferSeams(t)
	ws := &WshServer{}
	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: "s3://bucket/a.txt", DestUri: "wsh://local//tmp"})
	if err != nil || res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeInvalid {
		t.Fatalf("%+v %v", res, err)
	}
	res, err = ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: "wsh://local//tmp/a", DestUri: "s3://bucket/"})
	if err != nil || res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeInvalid {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestTransferOnAHostRunsWhereBothEndsAre(t *testing.T) {
	transferSeams(t)
	var mu sync.Mutex
	var gotConn string
	var got wshrpc.CommandRemoteFileTransferData
	moltenForwardTransfer = func(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
		mu.Lock()
		defer mu.Unlock()
		gotConn, got = conn, data
		return &wshrpc.FileTransferRtnData{Status: filetransfer.StatusDone, DestPath: "/srv/to/album", Method: filetransfer.MethodRename}, nil
	}
	ws := &WshServer{}
	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
		SrcUri: hostUri("/srv/from/album"), DestUri: hostUri("/srv/to"), Move: true, OnClash: filetransfer.ClashKeepBoth, Token: "mine",
	})
	if err != nil || res.Status != filetransfer.StatusDone || res.DestPath != "/srv/to/album" {
		t.Fatalf("%+v %v", res, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if gotConn != transferTestHost || got.Src != "/srv/from/album" || got.DestDir != "/srv/to" || !got.Move || got.OnClash != filetransfer.ClashKeepBoth {
		t.Fatalf("%q %+v", gotConn, got)
	}
	if got.Token == "" || got.Token == "mine" {
		t.Fatalf("the host's token is the caller's own (%q): a cancel from another caller could reach it", got.Token)
	}
	if moltenTransfers.Cancel("mine") {
		t.Fatal("the token of a finished transfer is still registered")
	}
}

// A call that ends in the middle ends the host's transfer, and the host's answer is the one reported.
func TestCancelOfATransferOnAHostEndsItAndKeepsTheHostsAnswer(t *testing.T) {
	transferSeams(t)
	started := make(chan struct{})
	moltenForwardTransfer = func(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
		close(started)
		select {
		case <-ctx.Done():
		case <-time.After(transferTestLimit):
			return nil, errors.New("the transfer was never cancelled")
		}
		return &wshrpc.FileTransferRtnData{Status: filetransfer.StatusCanceled, Code: filetransfer.CodeCanceled}, nil
	}
	ws := &WshServer{}
	answer := make(chan *wshrpc.FileTransferRtnData, 1)
	go func() {
		res, _ := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: hostUri("/srv/a"), DestUri: hostUri("/srv/to"), Token: "run-1"})
		answer <- res
	}()
	<-started
	found, err := ws.FileTransferCancelCommand(context.Background(), wshrpc.CommandFileTransferCancelData{Token: "run-1"})
	if err != nil || !found {
		t.Fatalf("%v %v", found, err)
	}
	if res := <-answer; res == nil || res.Status != filetransfer.StatusCanceled {
		t.Fatalf("%+v", res)
	}
	if found, _ := ws.FileTransferCancelCommand(context.Background(), wshrpc.CommandFileTransferCancelData{Token: "run-1"}); found {
		t.Fatal("a finished transfer was cancelled")
	}
	if found, _ := ws.FileTransferCancelCommand(context.Background(), wshrpc.CommandFileTransferCancelData{}); found {
		t.Fatal("an empty token cancelled something")
	}
}

func TestATokenInFlightIsNotGivenTwice(t *testing.T) {
	transferSeams(t)
	release := make(chan struct{})
	started := make(chan struct{})
	moltenForwardTransfer = func(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
		close(started)
		<-release
		return &wshrpc.FileTransferRtnData{Status: filetransfer.StatusDone}, nil
	}
	ws := &WshServer{}
	first := make(chan struct{})
	go func() {
		defer close(first)
		ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: hostUri("/srv/a"), DestUri: hostUri("/srv/to"), Token: "same"})
	}()
	<-started
	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: hostUri("/srv/b"), DestUri: hostUri("/srv/to"), Token: "same"})
	close(release)
	<-first
	if err != nil || res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeInvalid {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestAHelperThatIsTooOldSaysSo(t *testing.T) {
	transferSeams(t)
	moltenForwardTransfer = func(context.Context, string, wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
		return nil, errors.New(`command "remotefiletransfer" not found`)
	}
	moltenForwardCheck = func(context.Context, string, wshrpc.CommandRemoteFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
		return nil, errors.New("not implemented")
	}
	ws := &WshServer{}
	_, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: hostUri("/srv/a"), DestUri: hostUri("/srv/to")})
	if err == nil || !strings.Contains(err.Error(), "reconnect") || !strings.Contains(err.Error(), transferTestHost) {
		t.Fatalf("%v", err)
	}
	_, err = ws.FileTransferCheckCommand(context.Background(), wshrpc.CommandFileTransferCheckData{SrcUris: []string{hostUri("/srv/a")}, DestUri: hostUri("/srv/to")})
	if err == nil || !strings.Contains(err.Error(), "reconnect") {
		t.Fatalf("%v", err)
	}
}

func TestCheckOnThisComputerAnswersPerEntry(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	writeTestFile(t, filepath.Join(root, "from", "a.txt"), "a")
	writeTestFile(t, filepath.Join(root, "from", "b.txt"), "b")
	writeTestFile(t, filepath.Join(root, "to", "b.txt"), "older")
	ws := &WshServer{}

	res, err := ws.FileTransferCheckCommand(context.Background(), wshrpc.CommandFileTransferCheckData{
		SrcUris: []string{
			localUri(filepath.Join(root, "from", "a.txt")),
			hostUri("/srv/elsewhere.txt"),
			localUri(filepath.Join(root, "from", "b.txt")),
			"s3://bucket/c.txt",
		},
		DestUri: localUri(filepath.Join(root, "to")),
	})

	if err != nil || res.DestPath != filepath.Join(root, "to") || res.DestCode != "" || len(res.Entries) != 4 || res.Clashes != 1 || res.Outside {
		t.Fatalf("%+v %v", res, err)
	}
	if e := res.Entries[0]; e.Name != "a.txt" || e.Clash || e.Code != "" || e.SrcUri != localUri(filepath.Join(root, "from", "a.txt")) {
		t.Errorf("%+v", e)
	}
	if e := res.Entries[1]; e.Code != filetransfer.CodeCrossHost || e.Name != "elsewhere.txt" || e.Message == "" {
		t.Errorf("%+v", e)
	}
	if e := res.Entries[2]; !e.Clash || e.ClashKind != filetransfer.KindFile || e.KeepName != "b (2).txt" || e.SrcUri != localUri(filepath.Join(root, "from", "b.txt")) {
		t.Errorf("%+v", e)
	}
	if e := res.Entries[3]; e.Code != filetransfer.CodeInvalid || e.Name != "c.txt" {
		t.Errorf("%+v", e)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "to")); len(entries) != 1 {
		t.Fatalf("a check wrote: %d entries", len(entries))
	}
}

func TestCheckOnAHostAsksTheHostAndKeepsTheOrder(t *testing.T) {
	transferSeams(t)
	var got wshrpc.CommandRemoteFileTransferCheckData
	var gotConn string
	moltenForwardCheck = func(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
		gotConn, got = conn, data
		rtn := &wshrpc.FileTransferCheckRtnData{DestPath: "/srv/to", Clashes: 1}
		for _, src := range data.Srcs {
			rtn.Entries = append(rtn.Entries, wshrpc.FileTransferCheckEntry{SrcUri: src, Name: filepath.Base(src), Clash: strings.HasSuffix(src, "b.txt")})
		}
		return rtn, nil
	}
	ws := &WshServer{}
	res, err := ws.FileTransferCheckCommand(context.Background(), wshrpc.CommandFileTransferCheckData{
		SrcUris: []string{hostUri("/srv/a.txt"), "wsh://local//tmp/stray.txt", hostUri("/srv/b.txt")},
		DestUri: hostUri("/srv/to"),
		Move:    true,
		Bound:   "/home/me/project",
	})
	if err != nil || gotConn != transferTestHost || !got.Move || got.DestDir != "/srv/to" || strings.Join(got.Srcs, ",") != "/srv/a.txt,/srv/b.txt" {
		t.Fatalf("%q %+v %v", gotConn, got, err)
	}
	if len(res.Entries) != 3 || res.Entries[0].SrcUri != hostUri("/srv/a.txt") || res.Entries[1].Code != filetransfer.CodeCrossHost || !res.Entries[2].Clash || res.Entries[2].SrcUri != hostUri("/srv/b.txt") || res.Clashes != 1 {
		t.Fatalf("%+v", res)
	}
	if res.Outside {
		t.Fatal("a destination on a connection was judged against a bound of this computer")
	}
}

// FR-FILE-001: a destination outside the project is told before any write, and the write refuses it unless the window
// approved it.
func TestADestinationOutsideTheProjectIsToldAndRefusedUnlessTheWindowApproves(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	project := filepath.Join(root, "project")
	writeTestFile(t, filepath.Join(project, "inside", "keep.txt"), "k")
	writeTestFile(t, filepath.Join(root, "outside", "keep.txt"), "k")
	writeTestFile(t, filepath.Join(project, "a.txt"), "a")
	// a link inside the project that leads out of it: its destination is the outside one, resolved
	if err := os.Symlink(filepath.Join(root, "outside"), filepath.Join(project, "way-out")); err != nil {
		t.Fatal(err)
	}
	ws := &WshServer{}
	src := localUri(filepath.Join(project, "a.txt"))
	check := func(dest string) *wshrpc.FileTransferCheckRtnData {
		res, err := ws.FileTransferCheckCommand(context.Background(), wshrpc.CommandFileTransferCheckData{SrcUris: []string{src}, DestUri: localUri(dest), Bound: project})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	if res := check(filepath.Join(project, "inside")); res.Outside {
		t.Fatalf("%+v", res)
	}
	for _, dest := range []string{filepath.Join(root, "outside"), filepath.Join(project, "way-out"), filepath.Join(project, "..", "outside")} {
		res := check(dest)
		if !res.Outside || res.BoundPath != project || res.DestCode != "" {
			t.Fatalf("%s: %+v", dest, res)
		}
	}
	if res := check(filepath.Join(root, "nowhere")); res.DestCode != filetransfer.CodeDestMissing || res.Outside {
		t.Fatalf("a missing destination is a missing destination: %+v", res)
	}

	write := func(dest string, approved bool) *wshrpc.FileTransferRtnData {
		res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: src, DestUri: localUri(dest), Bound: project, OutsideApproved: approved})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	for _, dest := range []string{filepath.Join(root, "outside"), filepath.Join(project, "way-out")} {
		if res := write(dest, false); res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeOutside {
			t.Fatalf("%s: %+v", dest, res)
		}
		// a terminal or an agent cannot approve it for itself: only a window can
		if res := write(dest, true); res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeOutside {
			t.Fatalf("%s (approved by a caller that is no window): %+v", dest, res)
		}
	}
	if _, err := os.Lstat(filepath.Join(root, "outside", "a.txt")); err == nil {
		t.Fatal("a refused transfer wrote outside the project")
	}
	if res := write(filepath.Join(project, "inside"), false); res.Status != filetransfer.StatusDone {
		t.Fatalf("a destination inside the project: %+v", res)
	}

	moltenTransferAsker = func(context.Context) fileconfine.Asker { return fileconfine.Asker{IsUi: true} }
	if res := write(filepath.Join(root, "outside"), true); res.Status != filetransfer.StatusDone || res.DestPath != filepath.Join(root, "outside", "a.txt") {
		t.Fatalf("approved by the window: %+v", res)
	}
	if res := write(filepath.Join(project, "way-out"), false); res.Status != filetransfer.StatusRefused || res.Code != filetransfer.CodeOutside {
		t.Fatalf("a window that did not approve: %+v", res)
	}
}

// The check is a question: a name that was free then and is taken at the write is a clash, and the destination outside
// the project is looked at again too.
func TestTheWriteDoesNotTrustTheCheck(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	writeTestFile(t, filepath.Join(root, "from", "a.txt"), "new")
	if err := os.MkdirAll(filepath.Join(root, "to"), 0o755); err != nil {
		t.Fatal(err)
	}
	ws := &WshServer{}
	req := wshrpc.CommandFileTransferCheckData{SrcUris: []string{localUri(filepath.Join(root, "from", "a.txt"))}, DestUri: localUri(filepath.Join(root, "to"))}
	checked, err := ws.FileTransferCheckCommand(context.Background(), req)
	if err != nil || checked.Clashes != 0 {
		t.Fatalf("%+v %v", checked, err)
	}
	writeTestFile(t, filepath.Join(root, "to", "a.txt"), "appeared meanwhile")
	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{SrcUri: req.SrcUris[0], DestUri: req.DestUri})
	if err != nil || res.Status != filetransfer.StatusClash {
		t.Fatalf("%+v %v", res, err)
	}
	if got, _ := os.ReadFile(filepath.Join(root, "to", "a.txt")); string(got) != "appeared meanwhile" {
		t.Fatalf("a file that appeared meanwhile was overwritten: %q", got)
	}
}

// blockingLocalFS holds the first file the engine creates until the test lets it go.
type blockingLocalFS struct {
	filetransfer.FS
	started chan struct{}
	release chan struct{}
}

func (b *blockingLocalFS) OpenDir(path string) (filetransfer.Dir, error) {
	d, err := b.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &blockingLocalDir{Dir: d, fs: b}, nil
}

// blockingLocalDir is a folder the engine opened: a file is created in it through its name, never by a path.
type blockingLocalDir struct {
	filetransfer.Dir
	fs *blockingLocalFS
}

func (d *blockingLocalDir) Create(name string, perm fs.FileMode) (filetransfer.WriteFile, error) {
	select {
	case d.fs.started <- struct{}{}:
		<-d.fs.release
	default:
	}
	return d.Dir.Create(name, perm)
}

func (d *blockingLocalDir) OpenDir(name string) (filetransfer.Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &blockingLocalDir{Dir: sub, fs: d.fs}, nil
}

func TestCancelByTokenStopsATransferOnThisComputer(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	for _, name := range []string{"a", "b", "c"} {
		writeTestFile(t, filepath.Join(root, "from", "album", name+".txt"), name)
	}
	if err := os.MkdirAll(filepath.Join(root, "to"), 0o755); err != nil {
		t.Fatal(err)
	}
	fsys := &blockingLocalFS{FS: filetransfer.OSFS(), started: make(chan struct{}, 1), release: make(chan struct{})}
	filetransfer.Local = filetransfer.MakeEngine(fsys)
	ws := &WshServer{}
	answer := make(chan *wshrpc.FileTransferRtnData, 1)
	go func() {
		res, _ := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
			SrcUri: localUri(filepath.Join(root, "from", "album")), DestUri: localUri(filepath.Join(root, "to")), Token: "run-1",
		})
		answer <- res
	}()
	<-fsys.started
	found, err := ws.FileTransferCancelCommand(context.Background(), wshrpc.CommandFileTransferCancelData{Token: "run-1"})
	if err != nil || !found {
		t.Fatalf("%v %v", found, err)
	}
	close(fsys.release)
	res := <-answer
	if res == nil || res.Status != filetransfer.StatusCanceled {
		t.Fatalf("%+v", res)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "to")); len(entries) != 0 {
		t.Fatalf("a cancelled transfer left %d entries", len(entries))
	}
}

func awaitFixture(t *testing.T) {
	t.Helper()
	savedRetry, savedGrace := moltenTransferCancelRetry, moltenTransferCancelGrace
	t.Cleanup(func() { moltenTransferCancelRetry, moltenTransferCancelGrace = savedRetry, savedGrace })
	moltenTransferCancelRetry = time.Millisecond
}

func TestAwaitReturnsTheAnswerWithoutCancelling(t *testing.T) {
	awaitFixture(t)
	answers := make(chan moltenTransferAnswer, 1)
	answers <- moltenTransferAnswer{res: &wshrpc.FileTransferRtnData{Status: filetransfer.StatusDone}}
	var cancels atomic.Int32
	res, err := moltenAwaitTransfer(context.Background(), answers, func() bool { cancels.Add(1); return true }, func() { t.Error("gave up") })
	if err != nil || res.Status != filetransfer.StatusDone || cancels.Load() != 0 {
		t.Fatalf("%+v %v %d", res, err, cancels.Load())
	}
}

// The cancel is sent again until the host says it found the transfer: the first one may reach the host before the
// transfer is registered there.
func TestAwaitSendsTheCancelUntilTheHostFindsTheTransfer(t *testing.T) {
	awaitFixture(t)
	moltenTransferCancelGrace = transferTestLimit
	ctx, cancelCall := context.WithCancel(context.Background())
	answers := make(chan moltenTransferAnswer, 1)
	var cancels atomic.Int32
	found := make(chan struct{})
	cancel := func() bool {
		if cancels.Add(1) < 3 {
			return false
		}
		select {
		case <-found:
		default:
			close(found)
		}
		return true
	}
	go func() {
		<-found
		answers <- moltenTransferAnswer{res: &wshrpc.FileTransferRtnData{Status: filetransfer.StatusCanceled, Code: filetransfer.CodeCanceled}}
	}()
	cancelCall()
	res, err := moltenAwaitTransfer(ctx, answers, cancel, func() { t.Error("gave up") })
	if err != nil || res.Status != filetransfer.StatusCanceled {
		t.Fatalf("%+v %v", res, err)
	}
	if cancels.Load() != 3 {
		t.Fatalf("%d cancels: it kept sending after the host found the transfer", cancels.Load())
	}
}

func TestAwaitGivesUpOnAHostThatNeverAnswers(t *testing.T) {
	awaitFixture(t)
	moltenTransferCancelGrace = time.Millisecond
	ctx, cancelCall := context.WithCancel(context.Background())
	cancelCall()
	gaveUp := false
	res, err := moltenAwaitTransfer(ctx, make(chan moltenTransferAnswer), func() bool { return false }, func() { gaveUp = true })
	if res != nil || err == nil || !gaveUp || !strings.Contains(err.Error(), "unknown") {
		t.Fatalf("%+v %v %v", res, err, gaveUp)
	}
}

// The bound is judged on the folder the engine writes to, the one it resolved, never on the path the caller wrote (review
// of #2899): a path that is a link is not the folder it leads to, and a guard that is asked about it says so.
func TestTheBoundIsJudgedOnTheFolderTheEngineResolved(t *testing.T) {
	root := transferRoot(t)
	project := filepath.Join(root, "project")
	writeTestFile(t, filepath.Join(project, "inside", "keep.txt"), "k")
	writeTestFile(t, filepath.Join(root, "outside", "keep.txt"), "k")
	way := filepath.Join(project, "way-out")
	if err := os.Symlink(filepath.Join(root, "outside"), way); err != nil {
		t.Fatal(err)
	}

	if moltenBoundGuard("", false) != nil || moltenBoundGuard("", true) != nil {
		t.Fatal("a call with no project folder is judged by nothing")
	}
	for _, c := range []struct {
		name     string
		approved bool
		dest     string
		want     string
	}{
		{"inside", false, filepath.Join(project, "inside"), ""},
		{"the project folder itself", false, project, ""},
		{"outside, not approved", false, filepath.Join(root, "outside"), filetransfer.CodeOutside},
		{"outside, approved by the window", true, filepath.Join(root, "outside"), ""},
		{"a link that leads outside, as written", false, way, filetransfer.CodeChanged},
		{"a link that leads outside, as written, approved", true, way, filetransfer.CodeChanged},
	} {
		code, message := moltenBoundGuard(project, c.approved)(c.dest)
		if code != c.want || (code != "" && message == "") {
			t.Errorf("%s: %q %q, want %q", c.name, code, message, c.want)
		}
	}
}

// swappingFS puts a link in place of the destination folder once the entry is staged and before it is published.
type swappingFS struct {
	filetransfer.FS
	to, away, outside string
	staged            atomic.Bool
	swapped           atomic.Bool
	t                 *testing.T
}

func (s *swappingFS) OpenDir(path string) (filetransfer.Dir, error) {
	d, err := s.FS.OpenDir(path)
	if err != nil {
		return nil, err
	}
	return &swappingDir{Dir: d, fs: s}, nil
}

// swappingDir is a folder the engine opened: a file is created in it through its name, never by a path.
type swappingDir struct {
	filetransfer.Dir
	fs *swappingFS
}

func (d *swappingDir) Create(name string, perm fs.FileMode) (filetransfer.WriteFile, error) {
	d.fs.staged.Store(true)
	return d.Dir.Create(name, perm)
}

func (d *swappingDir) OpenDir(name string) (filetransfer.Dir, error) {
	sub, err := d.Dir.OpenDir(name)
	if err != nil {
		return nil, err
	}
	return &swappingDir{Dir: sub, fs: d.fs}, nil
}

func (s *swappingFS) EvalSymlinks(path string) (string, error) {
	if s.staged.Load() && path == s.to && s.swapped.CompareAndSwap(false, true) {
		if err := os.Rename(s.to, s.away); err != nil {
			s.t.Error(err)
		}
		if err := os.Symlink(s.outside, s.to); err != nil {
			s.t.Error(err)
		}
	}
	return s.FS.EvalSymlinks(path)
}

// The destination folder that is swapped for a link to a folder outside the project, after the check and after the
// staging, is not written to: the engine looks at the folder again just before it publishes.
func TestADestinationSwappedForALinkBeforeThePublishIsNotWrittenTo(t *testing.T) {
	transferSeams(t)
	root := transferRoot(t)
	project := filepath.Join(root, "project")
	writeTestFile(t, filepath.Join(project, "from", "a.txt"), "new")
	if err := os.MkdirAll(filepath.Join(project, "to"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "outside"), 0o755); err != nil {
		t.Fatal(err)
	}
	fsys := &swappingFS{FS: filetransfer.OSFS(), to: filepath.Join(project, "to"), away: filepath.Join(project, "to-moved-away"), outside: filepath.Join(root, "outside"), t: t}
	filetransfer.Local = filetransfer.MakeEngine(fsys)
	ws := &WshServer{}

	res, err := ws.FileTransferCommand(context.Background(), wshrpc.CommandFileTransferData{
		SrcUri: localUri(filepath.Join(project, "from", "a.txt")), DestUri: localUri(filepath.Join(project, "to")), Bound: project,
	})

	if err != nil || !fsys.swapped.Load() {
		t.Fatalf("%+v %v swapped %v", res, err, fsys.swapped.Load())
	}
	if res.Status != filetransfer.StatusFailed || res.Code != filetransfer.CodeChanged {
		t.Fatalf("%+v", res)
	}
	if entries, _ := os.ReadDir(filepath.Join(root, "outside")); len(entries) != 0 {
		t.Fatalf("the folder outside the project holds %d entries", len(entries))
	}
	if _, err := os.Stat(filepath.Join(project, "from", "a.txt")); err != nil {
		t.Fatal("the source is gone")
	}
}
