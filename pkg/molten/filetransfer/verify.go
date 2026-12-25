// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"crypto/sha256"
	"io"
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

// verifySource looks at the source again after a move copied it: every entry is still there, with the size and the
// modification time it had when it was copied, and nothing new appeared. A move removes what it copied and nothing
// else, so a source that changed is not removed.
func (c *copier) verifySource(root string) error {
	byRel := c.byRel()
	seen := 0
	var walk func(abs string, rel string) error
	walk = func(abs string, rel string) error {
		if err := c.ctx.Err(); err != nil {
			return err
		}
		it := byRel[rel]
		if it == nil {
			return changedSource(abs, "%q appeared while the folder was being moved, so nothing was moved", abs)
		}
		seen++
		info, err := c.e.fs.Lstat(abs)
		if err != nil {
			if os.IsNotExist(err) {
				return changedSource(abs, "%q went away while the folder was being moved, so nothing was moved", abs)
			}
			return wrap(abs, err)
		}
		if !sameAsCopied(it, info) {
			return changedSource(abs, "%q changed while the folder was being moved, so nothing was moved", abs)
		}
		switch it.kind {
		case KindLink:
			target, err := c.e.fs.Readlink(abs)
			if err != nil {
				return wrap(abs, err)
			}
			if target != it.target {
				return changedSource(abs, "the link %q changed while the folder was being moved, so nothing was moved", abs)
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
	if err := walk(root, "."); err != nil {
		return err
	}
	if seen != len(c.items) {
		return changedSource(root, "an entry of %q went away while it was being moved, so nothing was moved", root)
	}
	return nil
}
