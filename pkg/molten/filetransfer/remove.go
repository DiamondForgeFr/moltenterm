// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
	"os"
	"path"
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

// sameAsCopied tells whether info is still the entry the copy read: the same file (device and inode, or what the system
// calls the same), of the same kind, and for a file the same size and time. A file that was replaced by another one of
// the same size and time (an editor or a sync tool that keeps the time) is a different file, which a move never removes.
func sameAsCopied(it *item, info fs.FileInfo) bool {
	if kindOf(info.Mode()) != it.kind || !os.SameFile(it.ident, info) {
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

// removeSource removes from the source exactly what the copy holds, and each one only if it is still what was copied
// (the same file, see sameAsCopied). It walks the tree through the folders it opens, never by path, and compares each
// folder with the one that was copied, so a folder swapped for a link is not entered. A folder that still holds something
// else (a file that appeared after the check) is not removed, and neither is anything in it; what stays is listed.
func (c *copier) removeSource(root source) {
	rootItem := c.items[0]
	if rootItem.kind == KindFolder {
		d, err := root.openFolder(rootItem.ident)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				c.keep(root.path)
			}
			return
		}
		held := c.removeIn(root, d, ".")
		d.Close()
		if held {
			return
		}
	}
	info, err := root.lstat()
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			c.keep(root.path)
		}
		return
	}
	if !sameAsCopied(rootItem, info) {
		c.keep(root.path)
		return
	}
	if err := root.remove(); err != nil && !errors.Is(err, fs.ErrNotExist) {
		c.keep(root.path)
	}
}

// removeIn removes what the copy holds of an opened folder, and says whether something stays in it.
func (c *copier) removeIn(src source, d Dir, rel string) bool {
	held := false
	kids := c.tree.order[rel]
	for i := len(kids) - 1; i >= 0; i-- {
		it := kids[i]
		child := src.child(d, path.Base(it.rel))
		info, err := child.lstat()
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				c.keep(child.path)
				held = true
			}
			continue
		}
		if !sameAsCopied(it, info) {
			c.keep(child.path)
			held = true
			continue
		}
		if it.kind == KindFolder {
			sub, err := child.openFolder(it.ident)
			if err != nil {
				c.keep(child.path)
				held = true
				continue
			}
			stays := c.removeIn(child, sub, it.rel)
			sub.Close()
			if stays {
				held = true
				continue
			}
		}
		if err := child.remove(); err != nil && !errors.Is(err, fs.ErrNotExist) {
			c.keep(child.path)
			held = true
		}
	}
	return held
}
