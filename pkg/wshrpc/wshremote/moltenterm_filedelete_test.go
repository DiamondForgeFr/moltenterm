// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshremote

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func makeDeleteFixture(t *testing.T) (root string, impl *ServerImpl) {
	t.Helper()
	root = t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "target-folder", "inner"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "target-folder", "kept.md"), []byte("neutral content"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "target-folder", "inner", "deep.md"), []byte("neutral content"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "plain.md"), []byte("neutral content"), 0644); err != nil {
		t.Fatal(err)
	}
	return root, &ServerImpl{}
}

func symlinkOrSkip(t *testing.T, target string, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("cannot create a symlink here: %v", err)
	}
}

func assertTargetIntact(t *testing.T, root string) {
	t.Helper()
	for _, rel := range []string{"kept.md", filepath.Join("inner", "deep.md")} {
		data, err := os.ReadFile(filepath.Join(root, "target-folder", rel))
		if err != nil || string(data) != "neutral content" {
			t.Fatalf("the link's target lost %s: %v", rel, err)
		}
	}
}

// FR-FILE-006 AC-7: Delete permanently removes a link as a link, whether or not the request says recursive (the panel
// sends recursive for folders only, and a link is listed as a link), and its target keeps its content.
func TestRemoteFileDeleteRemovesALinkAsALink(t *testing.T) {
	for _, recursive := range []bool{false, true} {
		root, impl := makeDeleteFixture(t)
		link := filepath.Join(root, "link-to-folder")
		symlinkOrSkip(t, filepath.Join(root, "target-folder"), link)
		err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: link, Recursive: recursive})
		if err != nil {
			t.Fatalf("recursive=%v: %v", recursive, err)
		}
		if _, statErr := os.Lstat(link); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("recursive=%v: the link is still there: %v", recursive, statErr)
		}
		assertTargetIntact(t, root)
	}
}

func TestRemoteFileDeleteRemovesALinkWrittenWithATrailingSeparator(t *testing.T) {
	root, impl := makeDeleteFixture(t)
	link := filepath.Join(root, "link-to-folder")
	symlinkOrSkip(t, filepath.Join(root, "target-folder"), link)
	err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: link + string(filepath.Separator), Recursive: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Lstat(link); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("the link is still there: %v", statErr)
	}
	assertTargetIntact(t, root)
}

func TestRemoteFileDeleteRemovesABrokenLinkAndALinkToAFile(t *testing.T) {
	root, impl := makeDeleteFixture(t)
	broken := filepath.Join(root, "broken-link")
	toFile := filepath.Join(root, "link-to-file")
	symlinkOrSkip(t, filepath.Join(root, "missing"), broken)
	symlinkOrSkip(t, filepath.Join(root, "plain.md"), toFile)
	for _, link := range []string{broken, toFile} {
		if err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: link}); err != nil {
			t.Fatalf("%s: %v", link, err)
		}
		if _, statErr := os.Lstat(link); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("%s is still there: %v", link, statErr)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "plain.md")); err != nil {
		t.Fatalf("the file the link pointed to is gone: %v", err)
	}
}

// A folder goes with its content when the request says recursive, and not otherwise: the panel never asks for a folder
// without the question that said so.
func TestRemoteFileDeleteFolderNeedsRecursive(t *testing.T) {
	root, impl := makeDeleteFixture(t)
	folder := filepath.Join(root, "target-folder")
	err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: folder})
	if err == nil || !strings.Contains(err.Error(), wshfs.RecursiveRequiredError) {
		t.Fatalf("want the recursive error, got %v", err)
	}
	assertTargetIntact(t, root)
	if err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: folder, Recursive: true}); err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Lstat(folder); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("the folder is still there: %v", statErr)
	}
}

func TestRemoteFileDeleteNeverTouchesTheEntriesAround(t *testing.T) {
	root, impl := makeDeleteFixture(t)
	if err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: filepath.Join(root, "plain.md")}); err != nil {
		t.Fatal(err)
	}
	assertTargetIntact(t, root)
	err := impl.RemoteFileDeleteCommand(context.Background(), wshrpc.CommandDeleteFileData{Path: filepath.Join(root, "plain.md")})
	if err == nil {
		t.Fatal("deleting an entry that is not there must fail, so the panel can report it")
	}
}
