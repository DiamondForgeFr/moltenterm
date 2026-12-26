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

// removeStage takes the staging copy away, through the folders it opens and by names alone, never by a path: the
// destination folder is the one that was opened for the entry, the staging copy is removed only while its name still holds
// what the copy made (an entry that someone else put there is not ours to remove), and every folder of it is entered
// with the identity it has just been listed with, so a folder swapped for a link while the removal runs is refused and
// what the link leads to is never listed, changed or removed. Nothing leaves the destination folder. The context is not
// looked at: a copy that was stopped must still take its staging copy away.
func (c *copier) removeStage() error {
	info, err := c.top.Lstat(c.stageName)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return wrap(filepath.Join(c.top.Path(), c.stageName), err)
	}
	p := filepath.Join(c.top.Path(), c.stageName)
	if c.stageInfo == nil || !os.SameFile(info, c.stageInfo) {
		return failWith(CodeChanged, p, "%q is not the staging copy that was made", p)
	}
	return c.removeEntry(c.top, c.stageName, info)
}

// removeEntry removes the entry name of the opened folder parent, and what a folder holds before it.
func (c *copier) removeEntry(parent Dir, name string, info fs.FileInfo) error {
	if info.IsDir() {
		sub, err := enterFolder(parent, name, info)
		if err != nil {
			return err
		}
		err = c.emptyFolder(sub)
		sub.Close()
		if err != nil {
			return err
		}
	}
	if err := parent.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return wrap(filepath.Join(parent.Path(), name), err)
	}
	return nil
}

// emptyFolder removes everything an opened folder holds, going on after an entry that stays, and says the first thing
// that stayed.
func (c *copier) emptyFolder(d Dir) error {
	// The folder is writable by its owner while it is staged; this only covers one that someone else changed.
	_ = d.Chmod(".", 0o700)
	entries, err := d.ReadDir()
	if err != nil {
		return wrap(d.Path(), err)
	}
	var first error
	for _, entry := range entries {
		info, err := d.Lstat(entry.Name())
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) && first == nil {
				first = wrap(filepath.Join(d.Path(), entry.Name()), err)
			}
			continue
		}
		if err := c.removeEntry(d, entry.Name(), info); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// sameAsCopied tells whether info, the Lstat of src, is still the entry the copy read: the same file (device and inode,
// or what the system calls the same), of the same kind, for a file the same size and time, and for a link the same text.
// A file that was replaced by another one of the same size and time (an editor or a sync tool that keeps the time) is a
// different file, which a move never removes.
func sameAsCopied(it *item, src source, info fs.FileInfo) bool {
	if kindOf(info.Mode()) != it.kind || !os.SameFile(it.ident, info) {
		return false
	}
	switch it.kind {
	case KindFile:
		return info.Size() == it.size && info.ModTime().Equal(it.mtime)
	case KindLink:
		return sameLinkText(src.dir, src.name, it.target)
	}
	return true
}

// sameLinkText tells whether the link name of the opened folder d still reads want. A link that another one replaced
// can have its identity: a file system may give the new link the inode the old one freed (Linux ones do), so the
// identity alone does not tell that a link still leads where it did. A link that cannot be read is not the same.
func sameLinkText(d Dir, name string, want string) bool {
	got, err := d.Readlink(name)
	return err == nil && got == want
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
	if !sameAsCopied(rootItem, root, info) {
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
		if !sameAsCopied(it, child, info) {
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
