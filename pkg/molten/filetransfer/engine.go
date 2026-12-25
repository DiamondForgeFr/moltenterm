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
//   - A move is a rename when the volume allows it. Across volumes (or over a name that is taken) it is a copy, a check
//     that the copy is whole (the same entries, sizes, links and contents as the source, and a source that did not
//     change meanwhile), the publication, and the removal of exactly what was copied. The source is never removed
//     before the copy is whole, and never when the copy failed.
//   - A name that is taken is not overwritten unless the caller said replace, and the write itself looks again: a file
//     that appeared after the check is a clash. Replace swaps with one atomic rename. A folder over a folder merges
//     (the destination keeps what only it holds; a file with the same name is replaced, one by one, with the old
//     version kept until the whole entry is in place, and put back if anything fails).
//   - A folder is never copied or moved into itself or into one of its children, and an entry is never written onto
//     itself; both are decided by the identity of the files (device and inode), not by the text of the paths, so a
//     link or another case of a name does not get round them.
package filetransfer

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// Engine copies and moves on one file system. It keeps nothing between two entries: any number of calls may run at
// once.
type Engine struct {
	fs      FS
	bufSize int
	// hook is called at fixed points of an entry, for a test that has to change the disk at that moment.
	hook func(point string)
}

// Names of the points a test hook is called at.
const (
	pointStaged    = "staged"
	pointVerified  = "verified"
	pointPublished = "published"
)

// Local is the engine of this process's own file system.
var Local = MakeEngine(OSFS())

func MakeEngine(fsys FS) *Engine {
	return &Engine{fs: fsys, bufSize: 256 * 1024}
}

func (e *Engine) at(point string) {
	if e.hook != nil {
		e.hook(point)
	}
}

type plan struct {
	src      string
	srcInfo  fs.FileInfo
	kind     string
	name     string
	destReal string
	existing fs.FileInfo
	self     bool
}

func (e *Engine) planDest(destDir string) (string, *refusal) {
	if !filepath.IsAbs(destDir) {
		return "", refuseWith(CodeInvalid, destDir, "the destination folder %q is not an absolute path", destDir)
	}
	destDir = filepath.Clean(destDir)
	info, err := e.fs.Stat(destDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", refuseWith(CodeDestMissing, destDir, "the destination folder %q does not exist", destDir)
		}
		return "", refuseWith(codeOf(err), destDir, "the destination folder %q cannot be read: %v", destDir, err)
	}
	if !info.IsDir() {
		return "", refuseWith(CodeDestNotDir, destDir, "the destination %q is not a folder", destDir)
	}
	real, err := e.fs.EvalSymlinks(destDir)
	if err != nil {
		return "", refuseWith(codeOf(err), destDir, "the destination folder %q cannot be resolved: %v", destDir, err)
	}
	return real, nil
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
	info, err := e.fs.Lstat(src)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, refuseWith(CodeMissing, src, "%q is gone", src)
		}
		return nil, refuseWith(codeOf(err), src, "%q cannot be read: %v", src, err)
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
	pl := &plan{src: src, srcInfo: info, kind: kind, name: name, destReal: destReal}
	if err == nil {
		pl.existing = existing
		pl.self = os.SameFile(existing, info)
	}
	if move && pl.self {
		return nil, refuseWith(CodeOnItself, src, "%q is already in that folder", src)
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
	return ""
}

// Transfer copies or moves one entry. It returns no error: what happened is the Result.
func (e *Engine) Transfer(ctx context.Context, req Request) Result {
	res := e.transfer(ctx, req)
	if res.Status == StatusClash && req.OnClash == ClashSkip {
		// the name was free when the entry was planned and taken when it was written: skip means skip
		res.Status = StatusSkipped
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
	destReal, ref := e.planDest(req.DestDir)
	if ref != nil {
		return refusedResult(ref)
	}
	pl, ref := e.planEntry(req.Src, destReal, req.Move)
	if ref != nil {
		return refusedResult(ref)
	}
	name := pl.name
	replace := false
	if pl.existing != nil {
		taken := filepath.Join(destReal, name)
		switch req.OnClash {
		case "":
			return Result{Status: StatusClash, ClashKind: kindOf(pl.existing.Mode()), Path: taken}
		case ClashSkip:
			return Result{Status: StatusSkipped, ClashKind: kindOf(pl.existing.Mode()), Path: taken}
		case ClashKeepBoth:
			free, err := freeName(e.fs, destReal, pl.name, pl.kind == KindFolder)
			if err != nil {
				return e.failed(ctx, wrap(destReal, err))
			}
			name = free
		case ClashReplace:
			if code := pl.replaceCode(); code != "" {
				if code == CodeOnItself {
					return refusedResult(refuseWith(code, pl.src, "%q cannot replace itself", pl.src))
				}
				return refusedResult(refuseWith(code, taken, "%q cannot replace %q: a folder and a file never replace each other", pl.src, taken))
			}
			replace = true
		}
	}
	if req.Move && !replace {
		res, chosen, done := e.tryRename(ctx, req, pl, name)
		if done {
			return res
		}
		name = chosen
	}
	return e.copyEntry(ctx, req, pl, name, replace)
}

// tryRename is a move on one volume: one rename that refuses to replace. It reports done=false, with the name the
// copy must use, only when the volume is another one.
func (e *Engine) tryRename(ctx context.Context, req Request, pl *plan, name string) (Result, string, bool) {
	keep := req.OnClash == ClashKeepBoth
	for attempt := 0; attempt < 100; attempt++ {
		final := filepath.Join(pl.destReal, name)
		err := e.fs.RenameNoReplace(pl.src, final)
		switch {
		case err == nil:
			return Result{Status: StatusDone, Dest: final, Method: MethodRename}, name, true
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
		return Result{Status: StatusClash, ClashKind: clash.kind, Path: clash.path}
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
