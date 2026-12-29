// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"time"
)

// item is one entry of the source tree as the copy saw it. The list of items, in the order they were met (a folder
// before what it holds), is what the copy is checked against and what a move removes from the source.
type item struct {
	rel    string // slash separated, "." for the entry itself
	kind   string
	perm   fs.FileMode
	mtime  time.Time
	size   int64
	target string // the text of a link
	sum    [sha256.Size]byte
	hasSum bool
	// ident is what the source entry was when it was copied (its Lstat). A move removes an entry only when it is still
	// this one: the same file (device and inode, or what the system calls the same), not just one that has the same kind,
	// size and time.
	ident fs.FileInfo
	// stage is what a folder of the staging tree was when it was made (its Lstat): the folder is entered again, to give it
	// its mode and its time, only while it is still this one.
	stage fs.FileInfo
}

type copier struct {
	e       *Engine
	ctx     context.Context
	move    bool
	items   []*item
	tree    *tree
	skipped []string
	skipN   int
	warn    []string
	warnN   int
	// left is what the entry could not remove or put back, see Result.Leftovers.
	left  []string
	leftN int
	buf   []byte
	// top is the destination folder, opened once for the entry (and checked to be the folder that was planned): the staging
	// copy is written, given its modes and taken away through the folders opened from it, by name, never by a path that a
	// link swapped in could lead out of the destination.
	top Dir
	// stageName names the staging copy in top and stageInfo is what it was when it was made: it is removed only while it
	// is still that.
	stageName string
	stageInfo fs.FileInfo
}

func (c *copier) warning(format string, args ...any) {
	c.warnN++
	if len(c.warn) < MaxListed {
		c.warn = append(c.warn, fmt.Sprintf(format, args...))
	}
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
	src string
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := c.r.Read(p)
	if err != nil && err != io.EOF {
		err = &stepError{code: codeOf(err), path: c.src, err: err}
	}
	return n, err
}

type tagWriter struct {
	w   io.Writer
	dst string
}

func (t tagWriter) Write(p []byte) (int, error) {
	n, err := t.w.Write(p)
	if err != nil {
		err = &stepError{code: codeOf(err), path: t.dst, err: err}
	}
	return n, err
}

// copyEntry stages the entry beside its destination, checks it, publishes it under its name and, for a move, removes
// the source. Whatever stops it before the publication leaves the destination as it was.
func (e *Engine) copyEntry(ctx context.Context, req Request, pl *plan, name string, replace bool) Result {
	c := &copier{e: e, ctx: ctx, move: req.Move, buf: make([]byte, e.bufSize)}
	top, err := e.openDest(pl)
	if err != nil {
		var ref *refusal
		if errors.As(err, &ref) {
			return refusedResult(ref)
		}
		return e.failed(ctx, err)
	}
	defer top.Close()
	from, err := e.openSource(pl, false)
	if err != nil {
		var ref *refusal
		if errors.As(err, &ref) {
			return refusedResult(ref)
		}
		return e.failed(ctx, err)
	}
	defer from.Close()
	c.top, c.stageName = top, stagePrefix+randomSuffix()
	stage := filepath.Join(pl.destReal, c.stageName)
	// A second attempt would remove what the first one listed as left over, so the deferred one only covers a panic.
	cleaned := false
	defer func() {
		if !cleaned {
			c.removeStage()
		}
	}()
	cleanStage := func() {
		cleaned = true
		if err := c.removeStage(); err != nil {
			c.keep(stage)
		}
	}
	fail := func(err error) Result {
		cleanStage()
		res := e.failed(ctx, err)
		res.Leftovers, res.LeftoverCount = c.left, c.leftN
		return res
	}

	root := source{dir: from, name: pl.name, path: pl.src}
	if err := c.scan(root, pl.srcInfo); err != nil {
		var ref *refusal
		if errors.As(err, &ref) {
			return refusedResult(ref)
		}
		return fail(err)
	}
	if err := c.copyItem(root, top, c.stageName, ".", pl.srcInfo); err != nil {
		return fail(err)
	}
	if len(c.items) == 0 {
		return fail(failWith(CodeMissing, pl.src, "%q is gone", pl.src))
	}
	stageInfo := c.stageInfo
	c.tree = makeTree(c.items)
	e.at(pointStaged)
	if err := c.verifyStage(stage); err != nil {
		return fail(err)
	}
	if req.Move {
		if err := c.verifySource(root); err != nil {
			return fail(err)
		}
	}
	e.at(pointVerified)
	if err := ctx.Err(); err != nil {
		return fail(err)
	}

	// From here the entry is published: only the removal of the source follows, and it is not interrupted, because
	// stopping half way would leave the same files in two places.
	pub, err := e.publishLocked(ctx, c, pl, stage, stageInfo, name, req, replace)
	if err != nil {
		return fail(err)
	}
	e.at(pointReleased)
	cleanStage()

	res := Result{Status: StatusDone, Dest: pub.final, Method: MethodCopy, Merged: replace && pl.kind == KindFolder}
	c.count(&res)
	if req.Move {
		res.Method = MethodCopyRemove
		c.removeSource(root)
	}
	res.Skipped, res.SkippedCount = c.skipped, c.skipN
	res.Warnings, res.WarningCount = c.warn, c.warnN
	res.Leftovers, res.LeftoverCount = c.left, c.leftN
	return res
}

func (c *copier) count(res *Result) {
	for _, it := range c.items {
		switch it.kind {
		case KindFile:
			res.Files++
			res.Bytes += it.size
		case KindFolder:
			res.Folders++
		case KindLink:
			res.Links++
		}
	}
}

// copyItem copies one entry of the source into the staging tree, as the entry name of the opened staging folder parent.
// info is the Lstat of src taken just before.
func (c *copier) copyItem(src source, parent Dir, name string, rel string, info fs.FileInfo) error {
	if err := c.ctx.Err(); err != nil {
		return err
	}
	switch kindOf(info.Mode()) {
	case KindFile:
		return c.copyFile(src, parent, name, rel, info)
	case KindLink:
		return c.copyLink(src, parent, name, rel, info)
	case KindFolder:
		return c.copyFolder(src, parent, name, rel, info)
	}
	if c.move {
		return failWith(CodeSpecial, src.path, "%q is a socket, a device or a pipe: it cannot be moved across volumes, so nothing was moved", src.path)
	}
	c.skipN++
	if len(c.skipped) < MaxListed {
		c.skipped = append(c.skipped, src.path)
	}
	return nil
}

func (c *copier) copyLink(src source, parent Dir, name string, rel string, info fs.FileInfo) error {
	target, err := src.readlink()
	if err != nil {
		return c.vanished(src.path, err)
	}
	dst := filepath.Join(parent.Path(), name)
	if err := parent.Symlink(target, name); err != nil {
		return wrap(dst, err)
	}
	if rel == "." {
		if _, err := c.made(parent, name, rel); err != nil {
			return err
		}
	}
	c.items = append(c.items, &item{rel: rel, kind: KindLink, mtime: info.ModTime(), target: target, ident: info})
	return nil
}

// made takes what an entry of the staging tree is, right after it was created: the entry itself is told apart, later,
// from one that someone put at its name.
func (c *copier) made(parent Dir, name string, rel string) (fs.FileInfo, error) {
	info, err := parent.Lstat(name)
	if err != nil {
		return nil, wrap(filepath.Join(parent.Path(), name), err)
	}
	if rel == "." {
		c.stageInfo = info
	}
	return info, nil
}

func (c *copier) copyFolder(src source, parent Dir, name string, rel string, info fs.FileInfo) error {
	d, err := src.openFolder(info)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return c.vanished(src.path, err)
		}
		return wrap(src.path, err)
	}
	defer d.Close()
	dst := filepath.Join(parent.Path(), name)
	// The staged folder is writable by its owner whatever the source's mode is, so that it can be filled and, if the
	// entry fails, removed; the mode of the source is given back once the entry is in place.
	if err := parent.Mkdir(name, info.Mode().Perm()|0o700); err != nil {
		return wrap(dst, err)
	}
	staged, err := c.made(parent, name, rel)
	if err != nil {
		return err
	}
	c.items = append(c.items, &item{rel: rel, kind: KindFolder, perm: info.Mode().Perm(), mtime: info.ModTime(), ident: info, stage: staged})
	into, err := enterFolder(parent, name, staged)
	if err != nil {
		return err
	}
	defer into.Close()
	entries, err := d.ReadDir()
	if err != nil {
		return c.vanished(src.path, err)
	}
	for _, entry := range entries {
		child := src.child(d, entry.Name())
		childInfo, err := child.lstat()
		if err != nil {
			if err := c.vanished(child.path, err); err != nil {
				return err
			}
			continue
		}
		if err := c.copyItem(child, into, entry.Name(), path.Join(rel, entry.Name()), childInfo); err != nil {
			return err
		}
	}
	return nil
}

// vanished handles a source that is gone between the listing and the read: a copy goes on without it (a folder that
// is being used loses temporary files all the time), a move stops, because what it did not copy it must not remove.
func (c *copier) vanished(src string, err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		if c.move {
			return failWith(CodeChanged, src, "%q went away while the folder was being moved, so nothing was moved", src)
		}
		c.warning("%s went away before it was copied", src)
		return nil
	}
	return wrap(src, err)
}

func (c *copier) copyFile(from source, parent Dir, name string, rel string, info fs.FileInfo) (err error) {
	src := from.path
	dst := filepath.Join(parent.Path(), name)
	in, err := from.openRead()
	if err != nil {
		if errors.Is(err, errNotRegular) || errors.Is(err, errChanged) {
			return failWith(CodeChanged, src, "%q is not the file it was a moment ago", src)
		}
		return c.vanished(src, err)
	}
	defer in.Close()
	opened, err := in.Stat()
	if err != nil {
		return wrap(src, err)
	}
	// A move removes only what it copied, so a file replaced since it was listed stops it. A copy takes what is there when
	// the file is opened (a regular file reached through the opened folder, which the open has checked): an editor that
	// saves, or a build, replaces files all the time, and the copy of a tree is not the tree of a moment.
	if c.move && !os.SameFile(info, opened) {
		return failWith(CodeChanged, src, "%q was replaced while it was being moved, so nothing was moved", src)
	}
	if !c.move {
		info = opened
	}
	out, err := parent.Create(name, 0o600)
	if err != nil {
		return wrap(dst, err)
	}
	closed := false
	defer func() {
		if !closed {
			out.Close()
		}
	}()
	if rel == "." {
		if _, err := c.made(parent, name, rel); err != nil {
			return err
		}
	}

	hasher := sha256.New()
	var sink io.Writer = tagWriter{w: out, dst: dst}
	if c.move {
		sink = io.MultiWriter(sink, hasher)
	}
	n, err := io.CopyBuffer(onlyWriter{sink}, ctxReader{ctx: c.ctx, r: in, src: src}, c.buf)
	if err != nil {
		return wrap(src, err)
	}
	if c.move {
		after, err := in.Stat()
		if err != nil {
			return wrap(src, err)
		}
		if n != opened.Size() || after.Size() != opened.Size() || !after.ModTime().Equal(opened.ModTime()) {
			return failWith(CodeChanged, src, "%q changed while the folder was being moved, so nothing was moved", src)
		}
		if err := out.Sync(); err != nil {
			return wrap(dst, err)
		}
	}
	closed = true
	if err := out.Close(); err != nil {
		return wrap(dst, err)
	}
	if err := parent.Chmod(name, opened.Mode().Perm()); err != nil {
		c.warning("the mode of %s was not kept: %v", dst, err)
	}
	if err := parent.Chtimes(name, opened.ModTime(), opened.ModTime()); err != nil {
		c.warning("the modification time of %s was not kept: %v", dst, err)
	}
	it := &item{rel: rel, kind: KindFile, perm: opened.Mode().Perm(), mtime: opened.ModTime(), size: n, ident: info}
	if c.move {
		copy(it.sum[:], hasher.Sum(nil))
		it.hasSum = true
	}
	c.items = append(c.items, it)
	return nil
}

// onlyWriter hides the ReadFrom of a file, which would copy in kernel space and never look at the context.
type onlyWriter struct {
	io.Writer
}
