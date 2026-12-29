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
	"syscall"
	"time"
)

// published is where a staged entry ended up.
type published struct {
	final string
	// merge is set when the entry is a folder that replaced a folder: the modes of the folders it brought in are given
	// through the folders the merge opened, never by path.
	merge *merger
	// open holds every folder the publication keeps open until it is over.
	open []Dir
}

func (p *published) close() {
	for i := len(p.open) - 1; i >= 0; i-- {
		p.open[i].Close()
	}
	p.open = nil
}

// publishLocked gives the staged entry its name, under the lock of that name (see destLocks): while it runs, no other
// operation of this process publishes into, or out of, the same folder. The destination is looked at again once the lock
// is held: it must resolve to the folder that was planned, and the caller's guard (the project's bound) decides on it
// once more. What the same operation (Request.Op) wrote is looked up, and what this entry writes is recorded, under the
// same lock: two entries of one operation that were planned at the same time are published one after the other, and the
// second one sees the first one's work.
func (e *Engine) publishLocked(ctx context.Context, c *copier, pl *plan, stage string, stageInfo fs.FileInfo, name string, req Request, replace bool) (*published, error) {
	release, err := destLocks.acquire(ctx, filepath.Join(pl.destReal, name), func() { e.at(pointWaiting) })
	if err != nil {
		return nil, err
	}
	defer release()
	e.at(pointLocked)
	if err := e.recheckDest(pl.destReal, req.Guard); err != nil {
		return nil, err
	}
	if replace {
		if err := e.ownWork(req.Op, filepath.Join(pl.destReal, name)); err != nil {
			return nil, err
		}
	}
	e.at(pointRechecked)
	pub, err := e.publish(c, pl, stage, stageInfo, name, req.OnClash == ClashKeepBoth, replace)
	if err != nil {
		return nil, err
	}
	defer pub.close()
	e.ops.record(req.Op, pub.final)
	e.at(pointPublished)
	c.applyFolderModes(pub)
	return pub, nil
}

// ownWork refuses to replace what an entry of the same operation wrote: the name is looked at now, with the lock held, so
// what the plan found (a file that was there before the operation) may have been replaced by the operation's own work
// since.
func (e *Engine) ownWork(op string, final string) error {
	existing, err := e.fs.Lstat(final)
	if err != nil || !e.heldByOp(op, final, existing) {
		return nil
	}
	return &clashError{path: final, kind: kindOf(existing.Mode()), code: CodeSameOperation}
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
func (e *Engine) publish(c *copier, pl *plan, stage string, stageInfo fs.FileInfo, name string, keep bool, replace bool) (*published, error) {
	pub := &published{}
	if !replace {
		for attempt := 0; attempt < 100; attempt++ {
			final := filepath.Join(pl.destReal, name)
			err := e.renameBetween(c.top, c.stageName, c.top, name, false)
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
		if err := e.renameBetween(c.top, c.stageName, c.top, name, true); err != nil {
			return nil, wrap(final, err)
		}
		pub.final = final
		return pub, nil
	}
	if err := e.mergeFolder(c, pl, stage, stageInfo, name, pub); err != nil {
		pub.close()
		return nil, err
	}
	pub.final = final
	return pub, nil
}

// enterFolder opens the folder name of parent and checks it is the one that was seen (expect is its Lstat): a folder
// swapped for a link, for a file or for another folder is a change, never followed.
func enterFolder(parent Dir, name string, expect fs.FileInfo) (Dir, error) {
	p := filepath.Join(parent.Path(), name)
	d, err := parent.OpenDir(name)
	if err != nil {
		switch {
		case errors.Is(err, errChanged), errors.Is(err, syscall.ENOTDIR):
			return nil, failWith(CodeChanged, p, "%q is not the folder it was a moment ago", p)
		case errors.Is(err, errNoSafeWalk):
			return nil, failWith(CodeUnsupported, p, "this platform cannot merge into the folder %q without following links", p)
		}
		return nil, wrap(p, err)
	}
	info, err := d.Stat()
	if err != nil {
		d.Close()
		return nil, wrap(p, err)
	}
	if !os.SameFile(expect, info) {
		d.Close()
		return nil, failWith(CodeChanged, p, "%q is not the folder it was a moment ago", p)
	}
	return d, nil
}

// mergeFolder puts the staged folder into the folder that holds its name already, through the folders it opens: the
// destination folder, the staged folder and every folder below them are opened one from the other by name and compared
// with what was seen, so a folder swapped for a link while the merge runs is refused (CodeChanged) and what the merge did
// is taken back, and every write, rename, backup and undo is made on an opened folder, never on a path that a link could
// lead somewhere else.
//
// The destination folder itself is opened once the lock is held and the guard has judged it, and it must hold the staging
// copy that this entry made: that is what tells the folder opened is the folder judged, and not another one that took its
// place a moment ago.
func (e *Engine) mergeFolder(c *copier, pl *plan, stage string, stageInfo fs.FileInfo, name string, pub *published) error {
	if !safeMerge {
		return failWith(CodeUnsupported, pl.destReal, "this platform cannot merge a folder into another without following links")
	}
	top, err := e.fs.OpenDir(pl.destReal)
	if err != nil {
		return wrap(pl.destReal, err)
	}
	pub.open = append(pub.open, top)
	stageName := filepath.Base(stage)
	if held, err := top.Lstat(stageName); err != nil || !os.SameFile(held, stageInfo) {
		return failWith(CodeChanged, pl.destReal, "the destination folder %q does not hold the staging copy of the entry", pl.destReal)
	}
	sd, err := enterFolder(top, stageName, stageInfo)
	if err != nil {
		return err
	}
	defer sd.Close()

	m := &merger{e: e, c: c, top: top}
	pub.merge = m
	topFolder := &mfolder{path: pl.destReal}
	final := filepath.Join(pl.destReal, name)
	for attempt := 0; attempt < 3; attempt++ {
		dInfo, err := top.Lstat(name)
		switch {
		case err != nil && errors.Is(err, fs.ErrNotExist):
			// the folder that was there is gone: the staged folder takes its name as a free one
			rec, rerr := m.record(top, stageName, stageInfo, ".")
			if rerr != nil {
				return rerr
			}
			rec.name = name
			rerr = top.RenameNoReplace(stageName, top, name)
			if rerr == nil {
				m.undo = append(m.undo, undoStep{kind: undoCreated, folder: topFolder, name: name, created: rec})
				return nil
			}
			if errors.Is(rerr, fs.ErrExist) {
				continue
			}
			return wrap(final, rerr)
		case err != nil:
			return wrap(final, err)
		case !dInfo.IsDir():
			return failWith(CodeChanged, final, "%q is not the folder it was a moment ago", final)
		}
		dir, err := enterFolder(top, name, dInfo)
		if err != nil {
			return err
		}
		defer dir.Close()
		root := &mfolder{parent: topFolder, name: name, info: dInfo, path: final}
		if err := m.run(sd, dir, root, "."); err != nil {
			m.rollback()
			return err
		}
		m.commit()
		return nil
	}
	return failWith(CodeIO, final, "%q keeps changing while the folder is being merged", final)
}

type undoKind int

const (
	undoCreated undoKind = iota
	undoSwapped
)

// mfolder is a folder of the destination that the merge went into, and how to reach it again: by the names from the
// folder the merge started in (the one opened with the lock held), each one compared with the identity it had when the
// merge entered it. The undo reopens folders this way, so it never goes by a path either.
type mfolder struct {
	parent *mfolder
	name   string
	info   fs.FileInfo
	// path names the folder in messages and in what a Result lists; nothing is opened by it.
	path string
}

// undoStep is one thing the merge did, with what it needs to take it back without touching anything that is not the
// merge's own.
type undoStep struct {
	kind   undoKind
	folder *mfolder
	name   string
	backup string
	// ours is what the merge put at name (undoSwapped): the backup goes back only while name still holds it.
	ours fs.FileInfo
	// oursTarget is the text of ours when it is a link.
	oursTarget string
	// created is everything that came in with the item moved in (undoCreated), as it was when it came in: only these are
	// taken out again, each one only while it is still that one.
	created *recorded
}

// recorded is an entry that came in with a moved item, with the identity it had then. rel is where it lies in the entry
// that was copied (slash separated, "." for the entry itself), which tells the mode and the time it is given.
type recorded struct {
	name     string
	rel      string
	info     fs.FileInfo
	target   string // the text of a link
	children []*recorded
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
	e *Engine
	c *copier
	// top is the folder that holds the staged folder and the folder that is merged into.
	top  Dir
	undo []undoStep
	// dirs holds the modification time the destination's folders had before the merge touched them, so that a merge
	// that is put back leaves them as they were (adding or removing an item changes a folder's time).
	dirs []dirTime
	// reopened is the last folder the undo or the commit went back into: its steps come in the order the merge walked, so
	// consecutive steps are mostly in one folder.
	reopened *reopened
}

type dirTime struct {
	folder *mfolder
	mtime  time.Time
}

type reopened struct {
	folder *mfolder
	dir    Dir
	opened []Dir
}

// run merges the staged folder sd into the folder dd of the destination, df being dd as the undo reaches it again.
func (m *merger) run(sd Dir, dd Dir, df *mfolder, rel string) error {
	if info, err := dd.Stat(); err == nil {
		m.dirs = append(m.dirs, dirTime{folder: df, mtime: info.ModTime()})
	}
	entries, err := sd.ReadDir()
	if err != nil {
		return wrap(sd.Path(), err)
	}
	for _, entry := range entries {
		if err := m.item(sd, dd, df, entry.Name(), path.Join(rel, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}

func (m *merger) item(sd Dir, dd Dir, df *mfolder, name string, rel string) error {
	sp, dp := filepath.Join(sd.Path(), name), filepath.Join(dd.Path(), name)
	sInfo, err := sd.Lstat(name)
	if err != nil {
		return wrap(sp, err)
	}
	for attempt := 0; attempt < 3; attempt++ {
		dInfo, err := dd.Lstat(name)
		switch {
		case err != nil && errors.Is(err, fs.ErrNotExist):
			created, rerr := m.record(sd, name, sInfo, rel)
			if rerr != nil {
				return rerr
			}
			rerr = sd.RenameNoReplace(name, dd, name)
			if rerr == nil {
				m.undo = append(m.undo, undoStep{kind: undoCreated, folder: df, name: name, created: created})
				return nil
			}
			if errors.Is(rerr, fs.ErrExist) {
				continue
			}
			return wrap(dp, rerr)
		case err != nil:
			return wrap(dp, err)
		case sInfo.IsDir() && dInfo.IsDir():
			return m.into(sd, dd, df, name, rel, sInfo, dInfo)
		case !sInfo.IsDir() && !dInfo.IsDir():
			return m.swap(sd, dd, df, name, sInfo, dInfo)
		default:
			return failWith(CodeTypeMismatch, dp, "%q is not the same kind of entry as the one that replaces it, so replace would destroy one of them", dp)
		}
	}
	return failWith(CodeIO, dp, "%q keeps changing while the folder is being merged", dp)
}

// into merges two folders of the same name: both are opened by their name in the folders that hold them, and each one
// must be the folder that was seen a moment ago.
func (m *merger) into(sd Dir, dd Dir, df *mfolder, name string, rel string, sInfo fs.FileInfo, dInfo fs.FileInfo) error {
	subStage, err := enterFolder(sd, name, sInfo)
	if err != nil {
		return err
	}
	defer subStage.Close()
	subDest, err := enterFolder(dd, name, dInfo)
	if err != nil {
		return err
	}
	defer subDest.Close()
	child := &mfolder{parent: df, name: name, info: dInfo, path: filepath.Join(dd.Path(), name)}
	return m.run(subStage, subDest, child, rel)
}

// record lists what a staged item holds, with the identity each entry has now: the merge takes back exactly these.
func (m *merger) record(parent Dir, name string, info fs.FileInfo, rel string) (*recorded, error) {
	target, err := linkText(parent, name, info)
	if err != nil {
		return nil, wrap(filepath.Join(parent.Path(), name), err)
	}
	rec := &recorded{name: name, rel: rel, info: info, target: target}
	if !info.IsDir() {
		return rec, nil
	}
	sub, err := enterFolder(parent, name, info)
	if err != nil {
		return nil, err
	}
	defer sub.Close()
	entries, err := sub.ReadDir()
	if err != nil {
		return nil, wrap(sub.Path(), err)
	}
	for _, entry := range entries {
		childInfo, err := sub.Lstat(entry.Name())
		if err != nil {
			return nil, wrap(filepath.Join(sub.Path(), entry.Name()), err)
		}
		child, err := m.record(sub, entry.Name(), childInfo, path.Join(rel, entry.Name()))
		if err != nil {
			return nil, err
		}
		rec.children = append(rec.children, child)
	}
	return rec, nil
}

// swap puts the new file or link over the old one. The old one is kept beside first, so that the name never stops
// holding a version: the new one then comes in by one atomic rename.
func (m *merger) swap(sd Dir, dd Dir, df *mfolder, name string, sInfo fs.FileInfo, dInfo fs.FileInfo) error {
	dp := filepath.Join(dd.Path(), name)
	oursTarget, err := linkText(sd, name, sInfo)
	if err != nil {
		return wrap(filepath.Join(sd.Path(), name), err)
	}
	backup := backupPrefix + randomSuffix()
	aside, err := m.keepOld(dd, name, dInfo, backup)
	if err != nil {
		return wrap(dp, err)
	}
	if err := sd.Rename(name, dd, name); err != nil {
		if !aside {
			dd.Remove(backup)
		} else if rerr := dd.Rename(backup, dd, name); rerr != nil {
			m.c.keep(filepath.Join(dd.Path(), backup))
		}
		return wrap(dp, err)
	}
	m.undo = append(m.undo, undoStep{kind: undoSwapped, folder: df, name: name, backup: backup, ours: sInfo, oursTarget: oursTarget})
	return nil
}

// keepOld keeps the old version of a name under another one while the name still holds it: a link as a second link with
// the same text, a file as a hard link, or, where the file system has no hard links, as a copy. Only an entry that is
// neither (a socket, a device, a pipe, which have no contents to lose) is moved aside, and the name is empty for the
// moment between that and the new one coming in: aside tells the caller to move it back if the new one cannot.
func (m *merger) keepOld(dd Dir, name string, dInfo fs.FileInfo, backup string) (aside bool, err error) {
	switch {
	case dInfo.Mode()&fs.ModeSymlink != 0:
		target, err := dd.Readlink(name)
		if err != nil {
			return false, err
		}
		return false, dd.Symlink(target, backup)
	case dInfo.Mode().IsRegular():
		if dd.Link(name, backup) == nil {
			return false, nil
		}
		return false, m.copyAside(dd, name, backup, dInfo)
	}
	return true, dd.Rename(name, dd, backup)
}

func (m *merger) copyAside(dd Dir, from string, to string, info fs.FileInfo) error {
	src := filepath.Join(dd.Path(), from)
	in, err := dd.OpenRead(from)
	if err != nil {
		return err
	}
	defer in.Close()
	opened, err := in.Stat()
	if err != nil {
		return err
	}
	if !os.SameFile(info, opened) {
		return failWith(CodeChanged, src, "%q was replaced while the folder was being merged", src)
	}
	out, err := dd.Create(to, 0o600)
	if err != nil {
		return err
	}
	_, err = io.CopyBuffer(onlyWriter{out}, ctxReader{ctx: m.c.ctx, r: in, src: src}, m.c.buf)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		dd.Remove(to)
		return err
	}
	backup := filepath.Join(dd.Path(), to)
	if err := dd.Chmod(to, opened.Mode().Perm()); err != nil {
		m.c.warning("the mode of the old version %s was not kept: %v", backup, err)
	}
	if err := dd.Chtimes(to, opened.ModTime(), opened.ModTime()); err != nil {
		m.c.warning("the modification time of the old version %s was not kept: %v", backup, err)
	}
	return nil
}

// sameEntry tells whether now, the Lstat of name in the opened folder d, is still the entry that was recorded: the same
// file, of the same kind, for a file the same size and time (a file that someone wrote into since is theirs), and for a
// link the text it had, target (see sameLinkText).
func sameEntry(was fs.FileInfo, target string, d Dir, name string, now fs.FileInfo) bool {
	if kindOf(was.Mode()) != kindOf(now.Mode()) || !os.SameFile(was, now) {
		return false
	}
	if now.Mode().IsRegular() {
		return was.Size() == now.Size() && was.ModTime().Equal(now.ModTime())
	}
	if kindOf(now.Mode()) == KindLink {
		return sameLinkText(d, name, target)
	}
	return true
}

// linkText is the text of the link name of the opened folder d when info says it is one, and "" otherwise.
func linkText(d Dir, name string, info fs.FileInfo) (string, error) {
	if kindOf(info.Mode()) != KindLink {
		return "", nil
	}
	return d.Readlink(name)
}

// folderDir gives the folder of the destination that a step of the undo (or the commit) is in, opened again by the names
// that led to it and compared with the identity it had when the merge entered it. A folder that is not that one any more
// (swapped for a link, moved away) is an error, and the step leaves what it would have touched where it is.
func (m *merger) folderDir(f *mfolder) (Dir, error) {
	if m.reopened != nil && m.reopened.folder == f {
		return m.reopened.dir, nil
	}
	m.dropReopened()
	dir, opened, err := m.reopen(f)
	if err != nil {
		return nil, err
	}
	m.reopened = &reopened{folder: f, dir: dir, opened: opened}
	return dir, nil
}

func (m *merger) reopen(f *mfolder) (Dir, []Dir, error) {
	if f.parent == nil {
		return m.top, nil, nil
	}
	parent, opened, err := m.reopen(f.parent)
	if err != nil {
		return nil, nil, err
	}
	dir, err := enterFolder(parent, f.name, f.info)
	if err != nil {
		closeAll(opened)
		return nil, nil, err
	}
	return dir, append(opened, dir), nil
}

func closeAll(dirs []Dir) {
	for i := len(dirs) - 1; i >= 0; i-- {
		dirs[i].Close()
	}
}

func (m *merger) dropReopened() {
	if m.reopened != nil {
		closeAll(m.reopened.opened)
		m.reopened = nil
	}
}

func (m *merger) rollback() {
	defer m.dropReopened()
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
		if dir, err := m.folderDir(m.dirs[i].folder); err == nil {
			dir.Chtimes(".", m.dirs[i].mtime, m.dirs[i].mtime)
		}
	}
}

// takeBack removes what an item moved in brought, entry by entry and children first, each one only while it is still the
// entry that came in. Whatever else is there (something written into a folder of the item since, an entry replaced by
// another) stays, and so does every folder that holds it; what stays is listed.
func (m *merger) takeBack(step undoStep) {
	dir, err := m.folderDir(step.folder)
	if err != nil {
		m.c.keep(filepath.Join(step.folder.path, step.name))
		return
	}
	m.takeOut(dir, step.created)
}

// takeOut removes rec from dir, and tells whether something stayed in it (or it stayed itself).
func (m *merger) takeOut(dir Dir, rec *recorded) (held bool) {
	p := filepath.Join(dir.Path(), rec.name)
	info, err := dir.Lstat(rec.name)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false
		}
		m.c.keep(p)
		return true
	}
	if !sameEntry(rec.info, rec.target, dir, rec.name, info) {
		m.c.keep(p)
		return true
	}
	if rec.info.IsDir() {
		sub, err := enterFolder(dir, rec.name, rec.info)
		if err != nil {
			m.c.keep(p)
			return true
		}
		for i := len(rec.children) - 1; i >= 0; i-- {
			if m.takeOut(sub, rec.children[i]) {
				held = true
			}
		}
		sub.Close()
		if held {
			return true
		}
	}
	if err := dir.Remove(rec.name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		m.c.keep(p)
		return true
	}
	return false
}

// putBack gives a name its old version back, but only while the name holds the file the merge put there: when something
// else holds it (the developer saved over it, another program replaced it), the old version stays beside it, listed.
func (m *merger) putBack(step undoStep) {
	backup := filepath.Join(step.folder.path, step.backup)
	dir, err := m.folderDir(step.folder)
	if err != nil {
		m.c.keep(backup)
		return
	}
	info, err := dir.Lstat(step.name)
	if err != nil || !sameEntry(step.ours, step.oursTarget, dir, step.name, info) {
		m.c.keep(backup)
		return
	}
	if err := dir.Rename(step.backup, dir, step.name); err != nil {
		m.c.keep(backup)
	}
}

func (m *merger) commit() {
	defer m.dropReopened()
	for _, step := range m.undo {
		if step.kind != undoSwapped {
			continue
		}
		backup := filepath.Join(step.folder.path, step.backup)
		dir, err := m.folderDir(step.folder)
		if err != nil {
			m.c.keep(backup)
			continue
		}
		if err := dir.Remove(step.backup); err != nil && !errors.Is(err, fs.ErrNotExist) {
			m.c.keep(backup)
		}
	}
}

// applyModes gives the folders that came in with the items the merge moved in their source's mode and time, children
// first (a folder's own mode may forbid what its children need). Each folder is reached by the names that led to it,
// compared with the identity it had when it came in, and its mode and time are set on the opened folder itself: a folder
// that is a link now is not entered, and the mode of what it leads to is not touched. The folders that were at the
// destination already keep theirs.
func (m *merger) applyModes() {
	defer m.dropReopened()
	byRel := map[string]*item{}
	for _, it := range m.c.items {
		byRel[it.rel] = it
	}
	for _, step := range m.undo {
		if step.kind != undoCreated {
			continue
		}
		dir, err := m.folderDir(step.folder)
		if err != nil {
			m.c.warning("the modes of %s were not kept: %v", filepath.Join(step.folder.path, step.name), err)
			continue
		}
		m.giveModes(dir, step.created, byRel)
	}
}

func (m *merger) giveModes(parent Dir, rec *recorded, byRel map[string]*item) {
	if !rec.info.IsDir() {
		return
	}
	p := filepath.Join(parent.Path(), rec.name)
	dir, err := enterFolder(parent, rec.name, rec.info)
	if err != nil {
		m.c.warning("the modes of %s were not kept: %v", p, err)
		return
	}
	defer dir.Close()
	for _, child := range rec.children {
		m.giveModes(dir, child, byRel)
	}
	it := byRel[rec.rel]
	if it == nil || it.kind != KindFolder {
		return
	}
	if err := dir.Chmod(".", it.perm); err != nil {
		m.c.warning("the mode of %s was not kept: %v", p, err)
	}
	if err := dir.Chtimes(".", it.mtime, it.mtime); err != nil {
		m.c.warning("the modification time of %s was not kept: %v", p, err)
	}
}

// applyFolderModes gives the folders the entry created their source's mode and time. It runs once the entry is in
// place, because a staged folder is writable for its owner while it is filled, and a folder cannot be moved into
// another one without that. A mode or a time a file system will not take is a warning, not a failure: the entry is
// whole. The folders of an entry that was merged into a folder are reached through the folders the merge opened (see
// merger.applyModes), and those of an entry published under a free name through the destination folder opened for the
// entry: each folder is entered by its name, compared with the identity it had when it was staged, and its mode and time
// are set on the opened folder itself, so a link swapped in for one of them is never followed.
func (c *copier) applyFolderModes(pub *published) {
	if pub.merge != nil {
		pub.merge.applyModes()
		return
	}
	root := c.items[0]
	if root.kind != KindFolder {
		return
	}
	c.giveModes(c.top, filepath.Base(pub.final), root, pub.final)
}

// giveModes gives the staged folder it its mode and time, and the folders below it theirs first (a folder's own mode may
// forbid what its children need). p names the folder in messages.
func (c *copier) giveModes(parent Dir, name string, it *item, p string) {
	dir, err := enterFolder(parent, name, it.stage)
	if err != nil {
		c.warning("the modes of %s were not kept: %v", p, err)
		return
	}
	defer dir.Close()
	for _, kid := range c.tree.order[it.rel] {
		if kid.kind == KindFolder {
			kidName := path.Base(kid.rel)
			c.giveModes(dir, kidName, kid, filepath.Join(p, kidName))
		}
	}
	if err := dir.Chmod(".", it.perm); err != nil {
		c.warning("the mode of %s was not kept: %v", p, err)
	}
	if err := dir.Chtimes(".", it.mtime, it.mtime); err != nil {
		c.warning("the modification time of %s was not kept: %v", p, err)
	}
}
