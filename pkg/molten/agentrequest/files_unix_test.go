// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package agentrequest

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// A pipe in place of the outcome line never holds the read.
func TestAPipeIsNoOutcome(t *testing.T) {
	t.Parallel()
	wantNoOutcome(t, func(b *bench, dir string) {
		b.must(syscall.Mkfifo(filepath.Join(dir, "outcome.txt"), 0600))
	})
}

// A moment when the records cannot be read (here no permission, as it could be no file handle left) costs no history.
func TestABookThatCannotBeReadIsNotOverwritten(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root reads everything")
	}
	b := makeBench(t)
	id := b.sent(b.folder("one"), Request{Kind: KindPrResume, Params: map[string]string{"pr": "51"}})
	path := filepath.Join(b.store.dirOf(testBlock), bookFileName)
	b.must(os.Chmod(path, 0))
	wantUntouched(t, b)
	b.must(os.Chmod(path, 0600))
	if rec := b.entry(); rec.Id != id || rec.Params["pr"] != "51" {
		t.Fatalf("the request is now %+v", rec)
	}
}
