// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
	"path/filepath"
)

// removeTree deletes a tree this package made itself (a staging copy, a folder it moved into place and must take
// back). It never follows a link, and it is never pointed at anything of the user's.
func (e *Engine) removeTree(root string) error {
	info, err := e.fs.Lstat(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	var first error
	if info.IsDir() {
		// A staged folder can carry the mode of its source, which may forbid what removing it needs.
		_ = e.fs.Chmod(root, 0o700)
		entries, err := e.fs.ReadDir(root)
		if err != nil {
			first = err
		}
		for _, entry := range entries {
			if err := e.removeTree(filepath.Join(root, entry.Name())); err != nil && first == nil {
				first = err
			}
		}
	}
	if err := e.fs.Remove(root); err != nil && !errors.Is(err, fs.ErrNotExist) && first == nil {
		first = err
	}
	return first
}

func sameAsCopied(it *item, info fs.FileInfo) bool {
	if kindOf(info.Mode()) != it.kind {
		return false
	}
	if it.kind == KindFile {
		return info.Size() == it.size && info.ModTime().Equal(it.mtime)
	}
	return true
}

func (c *copier) keep(path string) {
	c.leftN++
	if len(c.left) < MaxListed {
		c.left = append(c.left, path)
	}
}

// removeSource removes from the source exactly what the copy holds, children before their folders, and each one only if
// it is still what was copied. A folder that still holds something else (a file that appeared after the check) is not
// removed, and neither is anything in it; what stays is listed.
func (c *copier) removeSource(root string) {
	blocked := map[string]bool{}
	hold := func(p string) {
		c.keep(p)
		blocked[filepath.Dir(p)] = true
	}
	for i := len(c.items) - 1; i >= 0; i-- {
		it := c.items[i]
		p := it.abs(root)
		if it.kind == KindFolder && blocked[p] {
			blocked[filepath.Dir(p)] = true
			continue
		}
		info, err := c.e.fs.Lstat(p)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				hold(p)
			}
			continue
		}
		if !sameAsCopied(it, info) {
			hold(p)
			continue
		}
		if err := c.e.fs.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			hold(p)
		}
	}
}
