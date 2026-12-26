// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"context"
	"errors"
	"io/fs"
	"path/filepath"
)

// Check answers, before anything is written, what the panel must ask once for the whole operation: which names are
// taken at the destination, which entries cannot go at all and why, and what Replace and Keep both would do. It reads
// the same things Transfer reads, with the same functions, so the two cannot disagree; but Transfer looks again when it
// writes: a name that was free here and is taken then is a clash, never an overwrite.
func (e *Engine) Check(ctx context.Context, req CheckRequest) CheckResult {
	rtn := CheckResult{Entries: make([]CheckEntry, 0, len(req.Srcs))}
	destReal, _, ref := e.planDest(req.DestDir)
	if ref != nil {
		rtn.DestCode, rtn.DestMessage = ref.code, ref.message
	}
	rtn.DestPath = destReal
	// Two names that differ only by case or by the Unicode form of a letter are one name on many volumes, so they are told
	// to clash whatever this volume does: what the panel asks once for the whole operation must hold on any of them.
	names := map[string]int{}
	for _, src := range req.Srcs {
		names[foldPath(filepath.Base(filepath.Clean(src)))]++
	}
	for _, src := range req.Srcs {
		entry := CheckEntry{Src: src, Name: filepath.Base(filepath.Clean(src))}
		if err := ctx.Err(); err != nil {
			entry.Code, entry.Message = CodeCanceled, err.Error()
			rtn.Entries = append(rtn.Entries, entry)
			continue
		}
		entry.SameName = names[foldPath(entry.Name)] > 1
		e.checkEntry(&entry, destReal, ref, req.Move)
		if entry.Clash {
			rtn.Clashes++
		}
		rtn.Entries = append(rtn.Entries, entry)
	}
	return rtn
}

func (e *Engine) checkEntry(entry *CheckEntry, destReal string, destRef *refusal, move bool) {
	if filepath.IsAbs(entry.Src) {
		if info, err := e.fs.Lstat(filepath.Clean(entry.Src)); err == nil {
			entry.Kind = kindOf(info.Mode())
		} else if errors.Is(err, fs.ErrNotExist) {
			entry.Kind = KindMissing
		}
	}
	if destRef != nil {
		entry.Code, entry.Message = destRef.code, destRef.message
		return
	}
	pl, ref := e.planEntry(entry.Src, destReal, move)
	if ref != nil {
		entry.Code, entry.Message = ref.code, ref.message
		return
	}
	entry.Kind = pl.kind
	if pl.existing == nil {
		return
	}
	entry.Clash = true
	entry.ClashKind = kindOf(pl.existing.Mode())
	entry.Self = pl.self
	entry.ReplaceCode = pl.replaceCode()
	entry.ReplaceMerges = entry.ReplaceCode == "" && pl.kind == KindFolder
	if free, err := freeName(e.fs, destReal, pl.name, pl.kind == KindFolder); err == nil {
		entry.KeepName = free
	}
}
