// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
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

// publishLocked gives the staged entry its name, under the lock of that name (see destLocks): while it runs, no other
// operation of this process publishes into, or out of, the same folder. The destination is looked at again once the lock
// is held: it must resolve to the folder that was planned, and the caller's guard (the project's bound) decides on it
// once more.
func (e *Engine) publishLocked(ctx context.Context, c *copier, pl *plan, stage string, name string, req Request, replace bool) (*published, error) {
	release, err := destLocks.acquire(ctx, filepath.Join(pl.destReal, name), func() { e.at(pointWaiting) })
	if err != nil {
		return nil, err
	}
	defer release()
	e.at(pointLocked)
	if err := e.recheckDest(pl.destReal, req.Guard); err != nil {
		return nil, err
	}
	pub, err := e.publish(c, pl, stage, name, req.OnClash == ClashKeepBoth, replace)
	if err != nil {
		return nil, err
	}
	e.at(pointPublished)
	c.applyFolderModes(pub)
	return pub, nil
}

func (e *Engine) recheckDest(destReal string, guard Guard) error {
	real, err := e.fs.EvalSymlinks(destReal)
	if err != nil {
		return wrap(destReal, err)
	}
	if real != destReal {
		return failWith(CodeChanged, destReal, "the destination folder %q is not the folder it was a moment ago", destReal)
	}
	if guard == nil {
		return nil
	}
	if code, message := guard(destReal); code != "" {
		return &stepError{code: code, path: destReal, err: errors.New(message)}
	}
	return nil
}

// publish gives the staged entry its name.
//
//   - A name that is free: one rename that refuses to replace. A name that was taken meanwhile is a clash (or, for
//     Keep both, the next free number), never an overwrite.
//   - Replace of a file or a link: one atomic rename over it, so the name holds the old or the new entry at every moment.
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

// undoStep is one thing the merge did, with what it needs to take it back without touching anything that is not the
// merge's own.
type undoStep struct {
	kind   undoKind
	path   string
	backup string
	// ours is what the merge put at path (undoSwapped): the backup goes back only while path still holds it.
	ours fs.FileInfo
	// created is every entry that came in with the item moved in (undoCreated), as it was when it came in: only these
	// are taken out again, each one only while it is still that one.
	created []recorded
}

type recorded struct {
	rel  string
	info fs.FileInfo
}

// merger puts a staged folder into a folder that is already there, which keeps what only the destination holds:
//
//   - an item the destination lacks is moved in (one rename);
//   - two folders of the same name are merged, recursively;
//   - two files or links of the same name: the old one is kept beside (a hard link where the file system has them, a
//     second link for a link, a copy where it has no hard links), so that the name holds a version at every moment, and
//     the new one is renamed over it;
//   - a folder against a file, or a file against a folder, stops the merge.
//
// Every step is recorded with the identity of what the merge put in. If one fails, the steps are undone in reverse order,
// and the undo touches only what the merge put there and what is still that: an entry that someone else wrote into a
// folder the merge moved in, or in place of a file the merge swapped, stays, and the old version that could not go back
// stays where it is, listed as a leftover. The lock of the destination orders this process's operations; the undo does
// not need it, because another program or the developer is not ordered by it. When the whole merge is in place the kept
// old files are deleted.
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
			created, rerr := m.record(sp, sInfo)
			if rerr != nil {
				return rerr
			}
			rerr = m.e.fs.RenameNoReplace(sp, dp)
			if rerr == nil {
				m.undo = append(m.undo, undoStep{kind: undoCreated, path: dp, created: created})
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
			return m.swap(sp, dp, sInfo, dInfo)
		default:
			return failWith(CodeTypeMismatch, dp, "%q is not the same kind of entry as the one that replaces it, so replace would destroy one of them", dp)
		}
	}
	return failWith(CodeIO, dp, "%q keeps changing while the folder is being merged", dp)
}

// record lists what a staged item holds, with the identity each entry has now: the merge takes back exactly these.
func (m *merger) record(sp string, sInfo fs.FileInfo) ([]recorded, error) {
	var list []recorded
	var walk func(p string, rel string, info fs.FileInfo) error
	walk = func(p string, rel string, info fs.FileInfo) error {
		list = append(list, recorded{rel: rel, info: info})
		if !info.IsDir() {
			return nil
		}
		entries, err := m.e.fs.ReadDir(p)
		if err != nil {
			return wrap(p, err)
		}
		for _, entry := range entries {
			child := filepath.Join(p, entry.Name())
			childInfo, err := m.e.fs.Lstat(child)
			if err != nil {
				return wrap(child, err)
			}
			if err := walk(child, path.Join(rel, entry.Name()), childInfo); err != nil {
				return err
			}
		}
		return nil
	}
	if err := walk(sp, ".", sInfo); err != nil {
		return nil, err
	}
	return list, nil
}

// swap puts the new file or link over the old one. The old one is kept beside first, so that the name never stops
// holding a version: the new one then comes in by one atomic rename.
func (m *merger) swap(sp string, dp string, sInfo fs.FileInfo, dInfo fs.FileInfo) error {
	backup := filepath.Join(filepath.Dir(dp), backupPrefix+randomSuffix())
	aside, err := m.keepOld(dp, dInfo, backup)
	if err != nil {
		return wrap(dp, err)
	}
	if err := m.e.fs.Rename(sp, dp); err != nil {
		if !aside {
			m.e.fs.Remove(backup)
		} else if rerr := m.e.fs.Rename(backup, dp); rerr != nil {
			m.c.keep(backup)
		}
		return wrap(dp, err)
	}
	m.undo = append(m.undo, undoStep{kind: undoSwapped, path: dp, backup: backup, ours: sInfo})
	return nil
}

// keepOld keeps the old version of a name under another one while the name still holds it: a link as a second link with
// the same text, a file as a hard link, or, where the file system has no hard links, as a copy. Only an entry that is
// neither (a socket, a device, a pipe, which have no contents to lose) is moved aside, and the name is empty for the
// moment between that and the new one coming in: aside tells the caller to move it back if the new one cannot.
func (m *merger) keepOld(dp string, dInfo fs.FileInfo, backup string) (aside bool, err error) {
	switch {
	case dInfo.Mode()&fs.ModeSymlink != 0:
		target, err := m.e.fs.Readlink(dp)
		if err != nil {
			return false, err
		}
		return false, m.e.fs.Symlink(target, backup)
	case dInfo.Mode().IsRegular():
		if m.e.fs.Link(dp, backup) == nil {
			return false, nil
		}
		return false, m.copyAside(dp, backup, dInfo)
	}
	return true, m.e.fs.Rename(dp, backup)
}

func (m *merger) copyAside(from string, to string, info fs.FileInfo) error {
	in, err := m.e.fs.OpenRead(from)
	if err != nil {
		return err
	}
	defer in.Close()
	opened, err := in.Stat()
	if err != nil {
		return err
	}
	if !os.SameFile(info, opened) {
		return failWith(CodeChanged, from, "%q was replaced while the folder was being merged", from)
	}
	out, err := m.e.fs.Create(to, 0o600)
	if err != nil {
		return err
	}
	_, err = io.CopyBuffer(onlyWriter{out}, ctxReader{ctx: m.c.ctx, r: in, src: from}, m.c.buf)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		m.e.fs.Remove(to)
		return err
	}
	if err := m.e.fs.Chmod(to, opened.Mode().Perm()); err != nil {
		m.c.warning("the mode of the old version %s was not kept: %v", to, err)
	}
	if err := m.e.fs.Chtimes(to, opened.ModTime(), opened.ModTime()); err != nil {
		m.c.warning("the modification time of the old version %s was not kept: %v", to, err)
	}
	return nil
}

// sameEntry tells whether now is still the entry that was recorded: the same file, of the same kind, and for a file the
// same size and time (a file that someone wrote into since is theirs).
func sameEntry(was fs.FileInfo, now fs.FileInfo) bool {
	if kindOf(was.Mode()) != kindOf(now.Mode()) || !os.SameFile(was, now) {
		return false
	}
	if now.Mode().IsRegular() {
		return was.Size() == now.Size() && was.ModTime().Equal(now.ModTime())
	}
	return true
}

func (m *merger) rollback() {
	for i := len(m.undo) - 1; i >= 0; i-- {
		step := m.undo[i]
		switch step.kind {
		case undoCreated:
			m.takeBack(step)
		case undoSwapped:
			m.putBack(step)
		}
	}
	for i := len(m.dirs) - 1; i >= 0; i-- {
		// best effort: a time that cannot be put back does not make the content less whole
		m.e.fs.Chtimes(m.dirs[i].path, m.dirs[i].mtime, m.dirs[i].mtime)
	}
}

// takeBack removes what an item moved in brought, entry by entry and children first, each one only while it is still the
// entry that came in. Whatever else is there (something written into a folder of the item since, an entry replaced by
// another) stays, and so does every folder that holds it; what stays is listed.
func (m *merger) takeBack(step undoStep) {
	held := map[string]bool{}
	for i := len(step.created) - 1; i >= 0; i-- {
		rec := step.created[i]
		p := filepath.Join(step.path, filepath.FromSlash(rec.rel))
		if held[p] {
			held[filepath.Dir(p)] = true
			continue
		}
		info, err := m.e.fs.Lstat(p)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				m.c.keep(p)
				held[filepath.Dir(p)] = true
			}
			continue
		}
		if !sameEntry(rec.info, info) {
			m.c.keep(p)
			held[filepath.Dir(p)] = true
			continue
		}
		if err := m.e.fs.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			m.c.keep(p)
			held[filepath.Dir(p)] = true
		}
	}
}

// putBack gives a name its old version back, but only while the name holds the file the merge put there: when something
// else holds it (the developer saved over it, another program replaced it), the old version stays beside it, listed.
func (m *merger) putBack(step undoStep) {
	info, err := m.e.fs.Lstat(step.path)
	if err != nil || !sameEntry(step.ours, info) {
		m.c.keep(step.backup)
		return
	}
	if err := m.e.fs.Rename(step.backup, step.path); err != nil {
		m.c.keep(step.backup)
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
