// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package filetransfer copies and moves one entry (a file, a folder or a link) into a folder, safely (FR-FILE-006,
// DS-FILE-013). It runs on the host that owns both ends: this computer's wavesrv, or the connection server of one
// SSH or WSL host; a copy between two computers is not made here (CodeCrossHost).
//
// The rules, each one with a test:
//
//   - A link is an entry of its own: copied, moved, replaced as a link, never through its target. A socket, a device
//     or a pipe is reported and never opened.
//   - The entry is written beside its destination (".moltenterm-xfer-<random>"), checked, and only then given its name
//     by one rename that refuses to replace anything. A failed or cancelled copy removes that staging copy and
//     nothing else: the destination is as it was.
//   - The entry the developer named is read, renamed and removed through the folder that holds it, opened once and
//     compared with the folder the plan looked at, by the entry's name: a folder of its path that is swapped for a link
//     after the plan is not followed. The destination is opened and compared the same way.
//   - A move is a rename when the volume allows it (one rename between the two opened folders). Across volumes (or over a name that is taken) it is a copy, a check
//     that the copy is whole (the same entries, sizes, links and contents as the source, and a source that did not
//     change meanwhile), the publication, and the removal of exactly what was copied. The source is never removed
//     before the copy is whole, and never when the copy failed.
//   - A name that is taken is not overwritten unless the caller said replace, and the write itself looks again: a file
//     that appeared after the check is a clash. Replace swaps with one atomic rename. A folder over a folder merges
//     (the destination keeps what only it holds; a file with the same name is replaced, one by one, with the old
//     version kept until the whole entry is in place, and put back if anything fails). The merge walks its
//     destination through the folders it opens, never by path, so a folder swapped for a link while it runs is refused
//     and what was done is taken back; where the platform has no call for that, a folder is not merged.
//   - A copy takes the files that are there when it opens them; a move that has to copy stops when a file changed, and
//     refuses a mounted volume (a folder on another device than the folder that holds it) that it would empty.
//   - A folder is never copied or moved into itself or into one of its children, and an entry is never written onto
//     itself; both are decided by the identity of the files (device and inode), not by the text of the paths, so a
//     link or another case of a name does not get round them.
package filetransfer

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// Engine copies and moves on one file system. Any number of calls may run at once; the only thing it keeps between two
// entries is the names each operation (Request.Op) wrote, to tell an entry that would replace its sibling's work.
type Engine struct {
	fs      FS
	bufSize int
	ops     *opNames
	// device tells the volume an entry lives on; a test replaces it to tell a mounted volume.
	device func(fs.FileInfo) (uint64, bool)
	// hook is called at fixed points of an entry, for a test that has to change the disk at that moment.
	hook func(point string)
}

// Names of the points a test hook is called at.
const (
	pointStaged    = "staged"
	pointVerified  = "verified"
	pointWaiting   = "waiting"
	pointLocked    = "locked"
	pointPublished = "published"
	// pointClaiming is a move on one volume with both folders open and the lock of the name held, right before its rename.
	pointClaiming = "claiming"
	// pointRechecked is the publication once the destination was judged again under the lock, right before it gives the
	// entry its name.
	pointRechecked = "rechecked"
	// pointReleased is the moment right after an entry gave up the lock of its name, before the entry ends: what it wrote
	// is recorded already, which only the record made under the lock guarantees.
	pointReleased = "released"
)

// Local is the engine of this process's own file system.
var Local = MakeEngine(OSFS())

func MakeEngine(fsys FS) *Engine {
	return &Engine{fs: fsys, bufSize: 256 * 1024, ops: makeOpNames(), device: deviceOf}
}

func (e *Engine) at(point string) {
	if e.hook != nil {
		e.hook(point)
	}
}

type plan struct {
	src     string
	srcInfo fs.FileInfo
	// srcParent is the folder that holds the entry as it was when the entry was planned (the folder the path resolves to,
	// links in it followed): the entry is read, renamed and removed through that folder opened once, which must be this
	// one, and never through its path again.
	srcParent fs.FileInfo
	kind      string
	name      string
	destReal  string
	// destInfo is the destination folder as it was when it was judged: the folder the staging copy and the publication
	// are written into is opened once and must be this one.
	destInfo fs.FileInfo
	existing fs.FileInfo
	self     bool
	// holdsSource: the folder that holds the name is the folder the entry lies in, or one above it, so merging the entry
	// into it would write into the entry's own source.
	holdsSource bool
}

func (e *Engine) planDest(destDir string) (string, fs.FileInfo, *refusal) {
	if !filepath.IsAbs(destDir) {
		return "", nil, refuseWith(CodeInvalid, destDir, "the destination folder %q is not an absolute path", destDir)
	}
	destDir = filepath.Clean(destDir)
	info, err := e.fs.Stat(destDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", nil, refuseWith(CodeDestMissing, destDir, "the destination folder %q does not exist", destDir)
		}
		return "", nil, refuseWith(codeOf(err), destDir, "the destination folder %q cannot be read: %v", destDir, err)
	}
	if !info.IsDir() {
		return "", nil, refuseWith(CodeDestNotDir, destDir, "the destination %q is not a folder", destDir)
	}
	real, err := e.fs.EvalSymlinks(destDir)
	if err != nil {
		return "", nil, refuseWith(codeOf(err), destDir, "the destination folder %q cannot be resolved: %v", destDir, err)
	}
	return real, info, nil
}

// openDest opens the destination folder the entry is written into, once, and checks it is the folder that was planned and
// judged by the guard: the path was resolved a moment ago, and a component swapped for a link or for another folder since
// leads somewhere else, which is a change and not a place to write.
func (e *Engine) openDest(pl *plan) (Dir, error) {
	top, err := e.fs.OpenDir(pl.destReal)
	if err != nil {
		if errors.Is(err, errNoSafeWalk) {
			return nil, refuseWith(CodeUnsupported, pl.destReal, "this platform cannot write into the folder %q without following links", pl.destReal)
		}
		return nil, wrap(pl.destReal, err)
	}
	info, err := top.Stat()
	if err != nil {
		top.Close()
		return nil, wrap(pl.destReal, err)
	}
	if !os.SameFile(info, pl.destInfo) {
		top.Close()
		return nil, failWith(CodeChanged, pl.destReal, "the destination folder %q is not the folder it was a moment ago", pl.destReal)
	}
	return top, nil
}

// openSource opens the folder that holds the entry the developer named, once, and checks it is the folder the entry was
// planned in: the path was resolved when the entry was planned, and a component swapped for a link or for another folder
// since leads somewhere else, which is a change and not a place to read from, rename from or remove from. What is done to
// the entry is done through this folder by the entry's name, never by its path again.
//
// strict also compares the entry with what was planned: a move renames, or removes, only the entry it planned. A copy takes
// what the name holds when it opens it (an editor that saves a file replaces it, in the same folder, with a new file), so
// it is not strict, and the folder is the only thing it checks.
func (e *Engine) openSource(pl *plan, strict bool) (Dir, error) {
	folder := filepath.Dir(pl.src)
	parent, err := e.fs.OpenDir(folder)
	if err != nil {
		if errors.Is(err, errNoSafeWalk) {
			return nil, refuseWith(CodeUnsupported, folder, "this platform cannot read the folder %q without following links", folder)
		}
		return nil, wrap(folder, err)
	}
	info, err := parent.Stat()
	if err != nil {
		parent.Close()
		return nil, wrap(folder, err)
	}
	if !os.SameFile(info, pl.srcParent) {
		parent.Close()
		return nil, failWith(CodeChanged, pl.src, "%q is not in the folder it was a moment ago", pl.src)
	}
	if !strict {
		return parent, nil
	}
	named, err := parent.Lstat(pl.name)
	if err != nil {
		parent.Close()
		return nil, wrap(pl.src, err)
	}
	if !os.SameFile(named, pl.srcInfo) {
		parent.Close()
		return nil, failWith(CodeChanged, pl.src, "%q is not the entry it was a moment ago", pl.src)
	}
	return parent, nil
}

// isUnsupported tells a platform that cannot open a folder without following links.
func isUnsupported(err error) bool {
	var ref *refusal
	return errors.As(err, &ref) && ref.code == CodeUnsupported
}

// renameBetween moves oldName of the opened folder from to newName of the opened folder to, in one call on the two
// folders, so that no path is resolved and no folder swapped for a link is followed. replace says the name may be taken by
// a file or a link (Rename); otherwise it must be free (RenameNoReplace). A platform that has no call for it renames by the
// paths the two folders were opened with.
func (e *Engine) renameBetween(from Dir, oldName string, to Dir, newName string, replace bool) error {
	var err error
	if replace {
		err = from.Rename(oldName, to, newName)
	} else {
		err = from.RenameNoReplace(oldName, to, newName)
	}
	if !errors.Is(err, errNoSafeWalk) {
		return err
	}
	oldPath, newPath := filepath.Join(from.Path(), oldName), filepath.Join(to.Path(), newName)
	if replace {
		return e.fs.Rename(oldPath, newPath)
	}
	return e.fs.RenameNoReplace(oldPath, newPath)
}

// planEntry looks at the source and at the name it would take, and refuses what can never go. It writes nothing.
func (e *Engine) planEntry(src string, destReal string, move bool) (*plan, *refusal) {
	if !filepath.IsAbs(src) {
		return nil, refuseWith(CodeInvalid, src, "the path %q is not absolute", src)
	}
	src = filepath.Clean(src)
	name := filepath.Base(src)
	if name == string(filepath.Separator) || name == "." {
		return nil, refuseWith(CodeInvalid, src, "the root of a volume cannot be copied or moved")
	}
	unreadable := func(err error) *refusal {
		if errors.Is(err, fs.ErrNotExist) {
			return refuseWith(CodeMissing, src, "%q is gone", src)
		}
		return refuseWith(codeOf(err), src, "%q cannot be read: %v", src, err)
	}
	// The folder is looked at before the entry: a folder swapped for another one in between is found when the entry is
	// opened, whereas the other order would take the swapped folder for the planned one.
	parentInfo, err := e.fs.Stat(filepath.Dir(src))
	if err != nil {
		return nil, unreadable(err)
	}
	info, err := e.fs.Lstat(src)
	if err != nil {
		return nil, unreadable(err)
	}
	kind := kindOf(info.Mode())
	if kind == KindSpecial {
		return nil, refuseWith(CodeSpecial, src, "%q is a socket, a device or a pipe: it is never read or copied", src)
	}
	if kind == KindFolder {
		inside, err := e.within(info, destReal)
		if err != nil {
			return nil, refuseWith(codeOf(err), destReal, "the destination folder %q cannot be checked: %v", destReal, err)
		}
		if inside {
			return nil, refuseWith(CodeIntoItself, src, "the folder %q cannot go into itself or into one of its own folders", src)
		}
	}
	existing, err := e.fs.Lstat(filepath.Join(destReal, name))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, refuseWith(codeOf(err), filepath.Join(destReal, name), "%q cannot be read: %v", filepath.Join(destReal, name), err)
	}
	pl := &plan{src: src, srcInfo: info, srcParent: parentInfo, kind: kind, name: name, destReal: destReal}
	if err == nil {
		pl.existing = existing
		pl.self = os.SameFile(existing, info)
	}
	if move && pl.self {
		return nil, refuseWith(CodeOnItself, src, "%q is already in that folder", src)
	}
	if kind == KindFolder && isDirKind(pl.existing) && !pl.self {
		// the folders the entry really lies in, not the ones its path names: a link in the path leads elsewhere
		parent, err := e.fs.EvalSymlinks(filepath.Dir(src))
		if err != nil {
			return nil, refuseWith(codeOf(err), src, "%q cannot be resolved: %v", filepath.Dir(src), err)
		}
		holds, err := e.within(pl.existing, parent)
		if err != nil {
			return nil, refuseWith(codeOf(err), src, "%q cannot be checked: %v", parent, err)
		}
		pl.holdsSource = holds
	}
	return pl, nil
}

// within tells whether dir is the folder srcInfo or lies below it, by the identity of the files: each folder from dir
// up to the root is compared with the source, so a link, a bind mount or another case of a name that leads into the
// source is found as well as the plain path.
func (e *Engine) within(srcInfo fs.FileInfo, dir string) (bool, error) {
	for cur := dir; ; {
		info, err := e.fs.Stat(cur)
		if err != nil {
			return false, err
		}
		if os.SameFile(info, srcInfo) {
			return true, nil
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return false, nil
		}
		cur = parent
	}
}

func refusedResult(ref *refusal) Result {
	return Result{Status: StatusRefused, Code: ref.code, Message: ref.message, Path: ref.path}
}

func isDirKind(info fs.FileInfo) bool {
	return info != nil && info.IsDir()
}

// replaceCode is why Replace cannot be offered for the plan's entry, "" when it can.
func (pl *plan) replaceCode() string {
	if pl.existing == nil {
		return ""
	}
	if pl.self {
		return CodeOnItself
	}
	if (pl.kind == KindFolder) != isDirKind(pl.existing) {
		return CodeTypeMismatch
	}
	if pl.holdsSource {
		return CodeHoldsSource
	}
	if pl.kind == KindFolder && !safeMerge {
		return CodeUnsupported
	}
	return ""
}

// clashResult is the answer for a taken name that nothing was told to settle. Code says when the name is held by an entry
// that the same operation wrote, which only Keep both settles.
func clashResult(pl *plan, taken string, ours bool) Result {
	res := Result{Status: StatusClash, ClashKind: kindOf(pl.existing.Mode()), Path: taken}
	if ours {
		res.Code = CodeSameOperation
	}
	return res
}

// heldByOp tells whether the entry that is at taken (existing is what it is now) is the work of an entry of the operation.
// Two names are the same name when the destination reaches the same file by both, not when they fold alike: Readme.md and
// README.md are one file on a volume that does not tell case apart and two on one that does, and only the first is the
// operation's own work to protect. The folded form only picks the names to look at.
func (e *Engine) heldByOp(op string, taken string, existing fs.FileInfo) bool {
	if existing == nil {
		return false
	}
	for _, written := range e.ops.candidates(op, taken) {
		info, err := e.fs.Lstat(written)
		if err != nil {
			continue
		}
		if os.SameFile(info, existing) {
			return true
		}
	}
	return false
}

func replaceRefusal(code string, pl *plan, taken string) string {
	switch code {
	case CodeOnItself:
		return fmt.Sprintf("%q cannot replace itself", pl.src)
	case CodeHoldsSource:
		return fmt.Sprintf("%q cannot replace %q: that folder holds %q, so merging them would write into the entry's own source", pl.src, taken, pl.src)
	case CodeUnsupported:
		return fmt.Sprintf("%q cannot replace %q: this platform cannot merge a folder into another without following links", pl.src, taken)
	}
	return fmt.Sprintf("%q cannot replace %q: a folder and a file never replace each other", pl.src, taken)
}

// Transfer copies or moves one entry. It returns no error: what happened is the Result.
func (e *Engine) Transfer(ctx context.Context, req Request) Result {
	res := e.transfer(ctx, req)
	if res.Status == StatusClash && req.OnClash == ClashSkip {
		// the name was free when the entry was planned and taken when it was written: skip means skip
		res.Status = StatusSkipped
	}
	if res.Status == StatusDone {
		e.ops.record(req.Op, res.Dest)
	}
	return res
}

func (e *Engine) transfer(ctx context.Context, req Request) Result {
	switch req.OnClash {
	case "", ClashReplace, ClashKeepBoth, ClashSkip:
	default:
		return Result{Status: StatusRefused, Code: CodeInvalid, Message: "unknown name clash mode " + req.OnClash}
	}
	if err := ctx.Err(); err != nil {
		return Result{Status: StatusCanceled, Code: CodeCanceled, Message: err.Error()}
	}
	destReal, destInfo, ref := e.planDest(req.DestDir)
	if ref != nil {
		return refusedResult(ref)
	}
	if req.Guard != nil {
		if code, message := req.Guard(destReal); code != "" {
			return refusedResult(refuseWith(code, destReal, "%s", message))
		}
	}
	pl, ref := e.planEntry(req.Src, destReal, req.Move)
	if ref != nil {
		return refusedResult(ref)
	}
	pl.destInfo = destInfo
	name := pl.name
	replace := false
	if pl.existing != nil {
		taken := filepath.Join(destReal, name)
		ours := e.heldByOp(req.Op, taken, pl.existing)
		switch req.OnClash {
		case "":
			return clashResult(pl, taken, ours)
		case ClashSkip:
			return Result{Status: StatusSkipped, ClashKind: kindOf(pl.existing.Mode()), Path: taken}
		case ClashKeepBoth:
			free, err := freeName(e.fs, destReal, pl.name, pl.kind == KindFolder)
			if err != nil {
				return e.failed(ctx, wrap(destReal, err))
			}
			name = free
		case ClashReplace:
			if ours {
				return clashResult(pl, taken, ours)
			}
			if code := pl.replaceCode(); code != "" {
				at := taken
				if code == CodeOnItself {
					at = pl.src
				}
				return refusedResult(refuseWith(code, at, "%s", replaceRefusal(code, pl, taken)))
			}
			replace = true
		}
	}
	if req.Move && !replace {
		if err := e.recheckDest(destReal, req.Guard); err != nil {
			return e.failed(ctx, err)
		}
		res, chosen, done := e.tryRename(ctx, req, pl, name)
		if done {
			return res
		}
		name = chosen
	}
	return e.copyEntry(ctx, req, pl, name, replace)
}

// openRename opens the two folders a move on one volume renames between: the one that holds the entry, which must still
// hold it, and the destination, which must be the folder that was planned. A platform that cannot open a folder without
// following links opens neither (nil, nil, nil) and the move renames by path there.
func (e *Engine) openRename(pl *plan) (Dir, Dir, error) {
	to, err := e.openDest(pl)
	if err != nil {
		if isUnsupported(err) {
			return nil, nil, nil
		}
		return nil, nil, err
	}
	from, err := e.openSource(pl, true)
	if err != nil {
		to.Close()
		if isUnsupported(err) {
			return nil, nil, nil
		}
		return nil, nil, err
	}
	return from, to, nil
}

// tryRename is a move on one volume: one rename that refuses to replace. It reports done=false, with the name the
// copy must use, only when the volume is another one.
func (e *Engine) tryRename(ctx context.Context, req Request, pl *plan, name string) (Result, string, bool) {
	keep := req.OnClash == ClashKeepBoth
	from, to, err := e.openRename(pl)
	if err != nil {
		return e.failed(ctx, err), name, true
	}
	if from != nil {
		defer from.Close()
		defer to.Close()
	}
	for attempt := 0; attempt < 100; attempt++ {
		final := filepath.Join(pl.destReal, name)
		err := e.renameClaiming(ctx, req.Op, pl, from, to, name, final)
		switch {
		case err == nil:
			e.at(pointReleased)
			return Result{Status: StatusDone, Dest: final, Method: MethodRename}, name, true
		case isCanceled(err):
			return e.failed(ctx, err), name, true
		case errors.Is(err, fs.ErrExist):
			if !keep {
				return e.clashAppeared(final), name, true
			}
			free, ferr := freeName(e.fs, pl.destReal, pl.name, pl.kind == KindFolder)
			if ferr != nil {
				return e.failed(ctx, wrap(pl.destReal, ferr)), name, true
			}
			name = free
		case isCrossDevice(err):
			return Result{}, name, false
		default:
			return e.failed(ctx, wrap(pl.src, err)), name, true
		}
	}
	return e.failed(ctx, failWith(CodeIO, pl.destReal, "no free name for %q", pl.name)), name, true
}

// renameClaiming is the rename of a move on one volume, done under the lock of the name it takes and recorded for the
// operation before the lock is released: an entry of the same operation that replaces that name next looks under the
// same lock (see publishLocked), so it finds the name recorded and never replaces it. The entry is renamed from the folder
// that holds it into the destination, both opened (see openRename), by names alone.
func (e *Engine) renameClaiming(ctx context.Context, op string, pl *plan, from Dir, to Dir, name string, final string) error {
	release, err := destLocks.acquire(ctx, final, nil)
	if err != nil {
		return err
	}
	defer release()
	e.at(pointClaiming)
	if from == nil {
		err = e.fs.RenameNoReplace(pl.src, final)
	} else {
		err = e.renameBetween(from, pl.name, to, name, false)
	}
	if err == nil {
		e.ops.record(op, final)
	}
	return err
}

func (e *Engine) clashAppeared(path string) Result {
	res := Result{Status: StatusClash, Path: path}
	if info, err := e.fs.Lstat(path); err == nil {
		res.ClashKind = kindOf(info.Mode())
	}
	return res
}

// failed turns what stopped an entry into its Result: cancelled when the context ended, a clash when a name appeared,
// failed otherwise.
func (e *Engine) failed(ctx context.Context, err error) Result {
	var clash *clashError
	if errors.As(err, &clash) {
		return Result{Status: StatusClash, ClashKind: clash.kind, Path: clash.path, Code: clash.code}
	}
	if isCanceled(err) || (ctx.Err() != nil && errors.Is(err, ctx.Err())) {
		return Result{Status: StatusCanceled, Code: CodeCanceled, Message: err.Error()}
	}
	var step *stepError
	if errors.As(err, &step) {
		return Result{Status: StatusFailed, Code: step.code, Path: step.path, Message: err.Error()}
	}
	return Result{Status: StatusFailed, Code: codeOf(err), Message: err.Error()}
}
