// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"os"
	"path/filepath"
	"testing"
)

// A folder over a folder is a merge, and a merge goes through folders it opens one from the other. A platform with no call
// that moves an entry between two opened folders (safeMerge is false) does not offer Replace for a folder, so that no
// platform merges by a path that a link swapped in could lead elsewhere (review of #2899, third round, finding B). The
// test runs on every platform: it tells the answer by what the platform declares.
func TestAFolderOverAFolderIsOfferedOnlyWhereTheMergeCanGoThroughOpenedFolders(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	folder, err := os.Lstat(dir)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "a.txt")
	if err := os.WriteFile(file, []byte("a"), 0o600); err != nil {
		t.Fatal(err)
	}
	fileInfo, err := os.Lstat(file)
	if err != nil {
		t.Fatal(err)
	}

	want := ""
	if !safeMerge {
		want = CodeUnsupported
	}
	if got := (&plan{kind: KindFolder, existing: folder}).replaceCode(); got != want {
		t.Fatalf("a folder over a folder: replace code %q, want %q (safeMerge is %v)", got, want, safeMerge)
	}
	if got := (&plan{kind: KindFile, existing: fileInfo}).replaceCode(); got != "" {
		t.Fatalf("a file over a file: replace code %q, want none", got)
	}
}
