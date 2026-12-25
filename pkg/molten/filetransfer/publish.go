// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
	"path"
	"path/filepath"
	"time"
)

// published is where a staged entry ended up.
type published struct {
	final string
	// merged holds the folders (by rel) that were already at the destination: the entry's own mode and time are not
	// given to them.
	merged map[string]bool
}

// publish gives the staged entry its name.
//
//   - A name that is free: one rename that refuses to replace. A name that was taken meanwhile is a clash (or, for
//     Keep both, the next free number), never an overwrite.
//   - Replace of a file or a link: one atomic rename over it, so the destination holds the old or the new entry at
//     every moment.
//   - Replace of a folder by a folder: a merge (see merger).
func (e *Engine) publish(c *copier, pl *plan, stage string, name string, keep bool, replace bool) (*published, error) {
	pub := &published{merged: map[string]bool{}}
	if !replace {
		for attempt := 0; attempt < 100; attempt++ {
			final := filepath.Join(pl.destReal, name)
			err := e.fs.RenameNoReplace(stage, final)
			switch {
			case err == nil:
				pub.final = final
				return pub, nil
			case errors.Is(err, fs.ErrExist):
				if !keep {
					clash := &clashError{path: final}
					if info, lerr := e.fs.Lstat(final); lerr == nil {
						clash.kind = kindOf(info.Mode())
					}
					return nil, clash
				}
				free, ferr := freeName(e.fs, pl.destReal, pl.name, pl.kind == KindFolder)
				if ferr != nil {
					return nil, wrap(pl.destReal, ferr)
				}
				name = free
			default:
				return nil, wrap(final, err)
			}
		}
		return nil, failWith(CodeIO, pl.destReal, "no free name for %q", pl.name)
	}

	final := filepath.Join(pl.destReal, name)
	if pl.kind != KindFolder {
		if err := e.fs.Rename(stage, final); err != nil {
			return nil, wrap(final, err)
		}
		pub.final = final
		return pub, nil
	}
	m := &merger{e: e, c: c, pub: pub}
	if err := m.run(stage, final, "."); err != nil {
		m.rollback()
		return nil, err
	}
	m.commit()
	pub.final = final
	return pub, nil
}

type undoKind int

const (
	undoCreated undoKind = iota
	undoSwapped
)

type undoStep struct {
	kind   undoKind
	path   string
	backup string
}

// merger puts a staged folder into a folder that is already there, which keeps what only the destination holds:
//
//   - an item the destination lacks is moved in (one rename);
//   - two folders of the same name are merged, recursively;
//   - two files or links of the same name: the old one is kept beside (a hard link where the file system has them, so
//     that the name never stops existing, a rename otherwise), the new one is renamed over it;
//   - a folder against a file, or a file against a folder, stops the merge.
//
// Every step is recorded. If one fails, the steps are undone in reverse order: what was moved in is taken out, each old
// file is renamed back. When the whole merge is in place the kept old files are deleted.
type merger struct {
	e    *Engine
	c    *copier
	pub  *published
	undo []undoStep
	// dirs holds the modification time the destination's folders had before the merge touched them, so that a merge
	// that is put back leaves them as they were (adding or removing an item changes a folder's time).
	dirs []dirTime
}

type dirTime struct {
	path  string
	mtime time.Time
}

func (m *merger) run(stageDir string, destDir string, rel string) error {
	m.pub.merged[rel] = true
	if info, err := m.e.fs.Lstat(destDir); err == nil {
		m.dirs = append(m.dirs, dirTime{path: destDir, mtime: info.ModTime()})
	}
	entries, err := m.e.fs.ReadDir(stageDir)
	if err != nil {
		return wrap(stageDir, err)
	}
	for _, entry := range entries {
		name := entry.Name()
		sp := filepath.Join(stageDir, name)
		dp := filepath.Join(destDir, name)
		if err := m.item(sp, dp, path.Join(rel, name)); err != nil {
			return err
		}
	}
	return nil
}

func (m *merger) item(sp string, dp string, rel string) error {
	sInfo, err := m.e.fs.Lstat(sp)
	if err != nil {
		return wrap(sp, err)
	}
	for attempt := 0; attempt < 3; attempt++ {
		dInfo, err := m.e.fs.Lstat(dp)
		switch {
		case err != nil && errors.Is(err, fs.ErrNotExist):
			rerr := m.e.fs.RenameNoReplace(sp, dp)
			if rerr == nil {
				m.undo = append(m.undo, undoStep{kind: undoCreated, path: dp})
				return nil
			}
			if errors.Is(rerr, fs.ErrExist) {
				continue
			}
			return wrap(dp, rerr)
		case err != nil:
			return wrap(dp, err)
		case sInfo.IsDir() && dInfo.IsDir():
			return m.run(sp, dp, rel)
		case !sInfo.IsDir() && !dInfo.IsDir():
			return m.swap(sp, dp, dInfo)
		default:
			return failWith(CodeTypeMismatch, dp, "%q is not the same kind of entry as the one that replaces it, so replace would destroy one of them", dp)
		}
	}
	return failWith(CodeIO, dp, "%q keeps changing while the folder is being merged", dp)
}

func (m *merger) swap(sp string, dp string, dInfo fs.FileInfo) error {
	backup := filepath.Join(filepath.Dir(dp), backupPrefix+randomSuffix())
	linked := false
	if dInfo.Mode().IsRegular() {
		linked = m.e.fs.Link(dp, backup) == nil
	}
	if !linked {
		if err := m.e.fs.Rename(dp, backup); err != nil {
			return wrap(dp, err)
		}
	}
	if err := m.e.fs.Rename(sp, dp); err != nil {
		if linked {
			m.e.fs.Remove(backup)
		} else if rerr := m.e.fs.Rename(backup, dp); rerr != nil {
			m.c.keep(backup)
		}
		return wrap(dp, err)
	}
	m.undo = append(m.undo, undoStep{kind: undoSwapped, path: dp, backup: backup})
	return nil
}

func (m *merger) rollback() {
	for i := len(m.undo) - 1; i >= 0; i-- {
		step := m.undo[i]
		switch step.kind {
		case undoCreated:
			if err := m.e.removeTree(step.path); err != nil {
				m.c.keep(step.path)
			}
		case undoSwapped:
			if err := m.e.fs.Rename(step.backup, step.path); err != nil {
				m.c.keep(step.backup)
			}
		}
	}
	for i := len(m.dirs) - 1; i >= 0; i-- {
		// best effort: a time that cannot be put back does not make the content less whole
		m.e.fs.Chtimes(m.dirs[i].path, m.dirs[i].mtime, m.dirs[i].mtime)
	}
}

func (m *merger) commit() {
	for _, step := range m.undo {
		if step.kind != undoSwapped {
			continue
		}
		if err := m.e.fs.Remove(step.backup); err != nil && !errors.Is(err, fs.ErrNotExist) {
			m.c.keep(step.backup)
		}
	}
}

// applyFolderModes gives the folders the entry created their source's mode and time. It runs once the entry is in
// place, because a staged folder is writable for its owner while it is filled, and a folder cannot be moved into
// another one without that. A mode or a time a file system will not take is a warning, not a failure: the entry is
// whole.
func (c *copier) applyFolderModes(pub *published) {
	for i := len(c.items) - 1; i >= 0; i-- {
		it := c.items[i]
		if it.kind != KindFolder || pub.merged[it.rel] {
			continue
		}
		p := it.abs(pub.final)
		if err := c.e.fs.Chmod(p, it.perm); err != nil {
			c.warning("the mode of %s was not kept: %v", p, err)
		}
		if err := c.e.fs.Chtimes(p, it.mtime, it.mtime); err != nil {
			c.warning("the modification time of %s was not kept: %v", p, err)
		}
	}
}
