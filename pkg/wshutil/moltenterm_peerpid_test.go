// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshutil

import (
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

const peerDialVarName = "MOLTENTERM_TEST_PEERDIAL"

// TestPeerPidChild is the other process of TestLinkPeerPid: it opens the connection and keeps it until its input ends.
func TestPeerPidChild(t *testing.T) {
	sock := os.Getenv(peerDialVarName)
	if sock == "" {
		t.Skip("run by TestLinkPeerPid")
	}
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.Copy(io.Discard, os.Stdin)
}

// #3197: the process of a terminal's connection is the one the system names, whatever it says of itself.
func TestLinkPeerPid(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("the system does not tell")
	}
	// Short path: a Unix socket path must fit in about 100 bytes.
	dir, err := os.MkdirTemp("", "pp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "s.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child := exec.Command(exe, "-test.run=^TestPeerPidChild$")
	child.Env = append(os.Environ(), peerDialVarName+"="+sock)
	stdin, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		stdin.Close()
		child.Wait()
	})
	accept := func() net.Conn {
		t.Helper()
		conn, err := ln.Accept()
		if err != nil {
			t.Fatal(err)
		}
		return conn
	}
	router := NewWshRouter()
	link := ServeRpcLinkConn(router, accept(), "test", "", nil)
	if got := router.LinkPeerPid(link); got != int32(child.Process.Pid) {
		t.Errorf("the connection is %d's, want %d", got, child.Process.Pid)
	}

	// Another computer's socket says nothing of a process here.
	own, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { own.Close() })
	remote := ServeRpcLinkConn(router, accept(), "test", "user@host", nil)
	if got := router.LinkPeerPid(remote); got != 0 {
		t.Errorf("a remote connection is %d's", got)
	}
	a, b := net.Pipe()
	t.Cleanup(func() { a.Close(); b.Close() })
	if got := PeerPid(a); got != 0 {
		t.Errorf("no socket, and a process: %d", got)
	}
}
