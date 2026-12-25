// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"crypto/sha256"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
)

func notWhole(at string, format string, args ...any) error {
	return failWith(CodeNotWhole, at, format, args...)
}

func changedSource(at string, format string, args ...any) error {
	return failWith(CodeChanged, at, format, args...)
}

func (c *copier) byRel() map[string]*item {
	rtn := make(map[string]*item, len(c.items))
	for _, it := range c.items {
		rtn[it.rel] = it
	}
	return rtn
}

// verifyStage checks that the staging tree holds exactly what the copy read: the same entries, kinds, sizes and link
// texts, and for a move the same bytes (each file is read again and its SHA-256 compared with the one taken while it
// was copied).
func (c *copier) verifyStage(stage string) error {
	byRel := c.byRel()
	seen := 0
	var walk func(abs string, rel string) error
	walk = func(abs string, rel string) error {
		if err := c.ctx.Err(); err != nil {
			return err
		}
		it := byRel[rel]
		if it == nil {
			return notWhole(abs, "%q is in the copy and not in the source", abs)
		}
		seen++
		info, err := c.e.fs.Lstat(abs)
		if err != nil {
			return wrap(abs, err)
		}
		if kindOf(info.Mode()) != it.kind {
			return notWhole(abs, "%q is not the kind of entry that was copied", abs)
		}
		switch it.kind {
		case KindFile:
			if info.Size() != it.size {
				return notWhole(abs, "%q holds %d bytes, the source %d", abs, info.Size(), it.size)
			}
			if it.hasSum {
				return c.verifySum(abs, it)
			}
		case KindLink:
			target, err := c.e.fs.Readlink(abs)
			if err != nil {
				return wrap(abs, err)
			}
			if target != it.target {
				return notWhole(abs, "the link %q does not point where its source does", abs)
			}
		case KindFolder:
			entries, err := c.e.fs.ReadDir(abs)
			if err != nil {
				return wrap(abs, err)
			}
			for _, entry := range entries {
				if err := walk(filepath.Join(abs, entry.Name()), path.Join(rel, entry.Name())); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := walk(stage, "."); err != nil {
		return err
	}
	if seen != len(c.items) {
		return notWhole(stage, "the copy holds %d entries, the source %d", seen, len(c.items))
	}
	return nil
}

func (c *copier) verifySum(abs string, it *item) error {
	f, err := c.e.fs.OpenRead(abs)
	if err != nil {
		return wrap(abs, err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.CopyBuffer(h, ctxReader{ctx: c.ctx, r: f, src: abs}, c.buf); err != nil {
		return wrap(abs, err)
	}
	var sum [sha256.Size]byte
	copy(sum[:], h.Sum(nil))
	if sum != it.sum {
		return notWhole(abs, "the contents of %q are not the contents of its source", abs)
	}
	return nil
}

// verifySource looks at the source again after a move copied it: every entry is still the one that was copied (the same
// file, with the size and the modification time it had), and nothing new appeared. A move removes what it copied and
// nothing else, so a source that changed is not removed. The tree is walked through the folders it opened, never by path,
// and each folder is compared with the one that was copied.
func (c *copier) verifySource(root source) error {
	rootItem := c.items[0]
	info, err := root.lstat()
	if err != nil {
		if os.IsNotExist(err) {
			return changedSource(root.path, "%q went away while it was being moved, so nothing was moved", root.path)
		}
		return wrap(root.path, err)
	}
	if err := c.verifyEntry(root, rootItem, info); err != nil {
		return err
	}
	if rootItem.kind != KindFolder {
		return nil
	}
	d, err := root.openFolder(rootItem.ident)
	if err != nil {
		return c.changedOrWrap(root.path, err)
	}
	defer d.Close()
	seen, err := c.verifyFolder(root, d, ".")
	if err != nil {
		return err
	}
	if seen+1 != len(c.items) {
		return changedSource(root.path, "an entry of %q went away while it was being moved, so nothing was moved", root.path)
	}
	return nil
}

// changedOrWrap: a folder that cannot be entered the way it was is a source that changed.
func (c *copier) changedOrWrap(at string, err error) error {
	var step *stepError
	if errors.As(err, &step) {
		return err
	}
	if os.IsNotExist(err) {
		return changedSource(at, "%q went away while it was being moved, so nothing was moved", at)
	}
	return wrap(at, err)
}

func (c *copier) verifyEntry(src source, it *item, info fs.FileInfo) error {
	if !sameAsCopied(it, info) {
		return changedSource(src.path, "%q changed while it was being moved, so nothing was moved", src.path)
	}
	if it.kind != KindLink {
		return nil
	}
	target, err := src.readlink()
	if err != nil {
		return wrap(src.path, err)
	}
	if target != it.target {
		return changedSource(src.path, "the link %q changed while it was being moved, so nothing was moved", src.path)
	}
	return nil
}

// verifyFolder checks the entries of an opened folder against what was copied from it, and returns how many it met.
func (c *copier) verifyFolder(src source, d Dir, rel string) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	entries, err := d.ReadDir()
	if err != nil {
		return 0, wrap(src.path, err)
	}
	known := c.tree.byName[rel]
	seen := 0
	for _, entry := range entries {
		child := src.child(d, entry.Name())
		it := known[entry.Name()]
		if it == nil {
			return 0, changedSource(child.path, "%q appeared while the folder was being moved, so nothing was moved", child.path)
		}
		info, err := child.lstat()
		if err != nil {
			if os.IsNotExist(err) {
				return 0, changedSource(child.path, "%q went away while the folder was being moved, so nothing was moved", child.path)
			}
			return 0, wrap(child.path, err)
		}
		if err := c.verifyEntry(child, it, info); err != nil {
			return 0, err
		}
		seen++
		if it.kind != KindFolder {
			continue
		}
		sub, err := child.openFolder(it.ident)
		if err != nil {
			return 0, c.changedOrWrap(child.path, err)
		}
		n, err := c.verifyFolder(child, sub, it.rel)
		sub.Close()
		if err != nil {
			return 0, err
		}
		seen += n
	}
	if len(known) != len(entries) {
		return 0, changedSource(src.path, "an entry of %q went away while it was being moved, so nothing was moved", src.path)
	}
	return seen, nil
}
