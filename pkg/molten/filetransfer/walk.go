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

// source is an entry of the tree that is copied or moved. The entry the caller named is reached by its path (dir is
// nil); every other one is reached through the opened folder that holds it, by its name alone, so that a folder which is
// swapped for a link while the tree is walked is never followed.
type source struct {
	e    *Engine
	dir  Dir
	name string
	path string
}

func (s source) child(d Dir, name string) source {
	return source{e: s.e, dir: d, name: name, path: filepath.Join(s.path, name)}
}

func (s source) lstat() (fs.FileInfo, error) {
	if s.dir != nil {
		return s.dir.Lstat(s.name)
	}
	return s.e.fs.Lstat(s.path)
}

func (s source) readlink() (string, error) {
	if s.dir != nil {
		return s.dir.Readlink(s.name)
	}
	return s.e.fs.Readlink(s.path)
}

func (s source) openRead() (ReadFile, error) {
	if s.dir != nil {
		return s.dir.OpenRead(s.name)
	}
	return s.e.fs.OpenRead(s.path)
}

func (s source) remove() error {
	if s.dir != nil {
		return s.dir.Remove(s.name)
	}
	return s.e.fs.Remove(s.path)
}

// openFolder opens the folder and checks it is the one that was listed (expect is its Lstat): a folder swapped for a link,
// or for another folder, is a change, never followed.
func (s source) openFolder(expect fs.FileInfo) (Dir, error) {
	var d Dir
	var err error
	if s.dir != nil {
		d, err = s.dir.OpenDir(s.name)
	} else {
		d, err = s.e.fs.OpenDir(s.path)
	}
	if err != nil {
		switch {
		case errors.Is(err, errChanged):
			return nil, failWith(CodeChanged, s.path, "%q is not the folder it was a moment ago", s.path)
		case errors.Is(err, errNoSafeWalk):
			return nil, failWith(CodeUnsupported, s.path, "this platform cannot walk the folder %q without following links, so it is not copied or moved", s.path)
		}
		return nil, err
	}
	info, err := d.Stat()
	if err != nil {
		d.Close()
		return nil, wrap(s.path, err)
	}
	if !os.SameFile(expect, info) {
		d.Close()
		return nil, failWith(CodeChanged, s.path, "%q is not the folder it was a moment ago", s.path)
	}
	return d, nil
}

// tree groups what a copy read by the folder that holds it, to walk the source again without following anything: a
// folder's own entries are looked up by name, in the order they were copied.
type tree struct {
	order  map[string][]*item
	byName map[string]map[string]*item
}

func makeTree(items []*item) *tree {
	t := &tree{order: map[string][]*item{}, byName: map[string]map[string]*item{}}
	for _, it := range items {
		if it.rel == "." {
			continue
		}
		parent := path.Dir(it.rel)
		t.order[parent] = append(t.order[parent], it)
		if t.byName[parent] == nil {
			t.byName[parent] = map[string]*item{}
		}
		t.byName[parent][path.Base(it.rel)] = it
	}
	return t
}

// scan looks at what a move that has to copy would do, before anything is written. A copy reads what it reads: a
// volume mounted in a folder is walked like any folder (a copy empties nothing), and only a platform that cannot walk
// without following links is refused. A move removes what it copied, which would empty a mounted volume of its files
// while the folder that holds the mount point stays, so a folder that lives on another device than the folder that holds
// it (a mounted volume) stops it, and so does the moved folder when it is itself a mount root. Folders are compared,
// never files: a file system that gives its files another device than its folders (overlay, btrfs subvolumes, ZFS
// datasets) is not a mount. A move that is one rename needs no walk and is not scanned.
func (c *copier) scan(root source, info fs.FileInfo) error {
	if kindOf(info.Mode()) != KindFolder {
		return nil
	}
	if !c.move {
		return c.scanFolder(root, info, false)
	}
	if dev, known := c.e.device(info); known {
		if parent, err := c.e.fs.Stat(filepath.Dir(root.path)); err == nil {
			if parentDev, ok := c.e.device(parent); ok && parentDev != dev {
				return refuseWith(CodeMounted, root.path, "%q is the root of a mounted volume: moving it would empty that volume, so nothing was moved", root.path)
			}
		}
	}
	return c.scanFolder(root, info, true)
}

func (c *copier) scanFolder(src source, info fs.FileInfo, deep bool) error {
	if err := c.ctx.Err(); err != nil {
		return err
	}
	d, err := src.openFolder(info)
	if err != nil {
		var step *stepError
		if errors.As(err, &step) && step.code == CodeUnsupported {
			return refuseWith(CodeUnsupported, step.path, "%s", step.err.Error())
		}
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	defer d.Close()
	if !deep {
		return nil
	}
	dev, known := c.e.device(info)
	entries, err := d.ReadDir()
	if err != nil {
		return wrap(src.path, err)
	}
	for _, entry := range entries {
		child := src.child(d, entry.Name())
		childInfo, err := child.lstat()
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return wrap(child.path, err)
		}
		if kindOf(childInfo.Mode()) != KindFolder {
			continue
		}
		if known {
			if childDev, ok := c.e.device(childInfo); ok && childDev != dev {
				return refuseWith(CodeMounted, child.path, "%q is on another volume than the folder that holds it: a volume mounted in a folder is never moved, so nothing was moved", child.path)
			}
		}
		if err := c.scanFolder(child, childInfo, true); err != nil {
			return err
		}
	}
	return nil
}
