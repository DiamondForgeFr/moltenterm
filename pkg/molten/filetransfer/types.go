// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"errors"
	"io/fs"
)

// What to do when the name is taken at the destination (Request.OnClash). The empty value writes nothing and reports
// the clash.
const (
	ClashReplace  = "replace"
	ClashKeepBoth = "keepboth"
	ClashSkip     = "skip"
)

// Result.Status.
const (
	// StatusDone: the entry is at its destination (and gone from its source, for a move).
	StatusDone = "done"
	// StatusClash: the name is taken and no OnClash was given; nothing was written.
	StatusClash = "clash"
	// StatusSkipped: the name is taken and OnClash was skip; nothing was written.
	StatusSkipped = "skipped"
	// StatusRefused: the entry cannot go there, whatever the caller asks (Code says why); nothing was written.
	StatusRefused = "refused"
	// StatusFailed: the entry was tried and put back as it was (Code, Path and Message say what stopped it).
	StatusFailed = "failed"
	// StatusCanceled: the context ended; the destination and the source are as they were.
	StatusCanceled = "canceled"
)

// Result.Method says how a done entry got there.
const (
	// MethodCopy: a copy.
	MethodCopy = "copy"
	// MethodRename: a move on one volume, one rename.
	MethodRename = "rename"
	// MethodCopyRemove: a move across volumes (or over a name that is taken): a copy, a check that it is whole, then the
	// removal of the source.
	MethodCopyRemove = "copyremove"
)

// Codes of a refusal, a failure or a clash. The panel words each one; Message is the English text for logs.
const (
	CodeInvalid      = "invalid"      // a relative path, the root, an unknown OnClash
	CodeMissing      = "missing"      // the source is gone
	CodeSpecial      = "special"      // a socket, a device or a pipe: reported, never read
	CodeDestMissing  = "destmissing"  // the destination folder does not exist
	CodeDestNotDir   = "destnotdir"   // the destination is not a folder
	CodeIntoItself   = "intoitself"   // a folder into itself or into one of its own children
	CodeOnItself     = "onitself"     // the entry is the one that is already at the destination
	CodeTypeMismatch = "typemismatch" // a folder over a file, or a file over a folder: replace would destroy a tree
	CodeCrossHost    = "crosshost"    // the two ends are on different computers
	CodeOutside      = "outside"      // the destination is outside the project's bound and was not approved
	CodePermission   = "permission"
	CodeDiskFull     = "diskfull"
	CodeReadOnly     = "readonly"
	CodeNameTooLong  = "nametoolong"
	CodeChanged      = "changed"  // the source changed while a move copied it: nothing was removed
	CodeNotWhole     = "notwhole" // the copy does not match its source: nothing was removed
	CodeIO           = "io"
	CodeCanceled     = "canceled"
)

// Kinds of an entry.
const (
	KindFile    = "file"
	KindFolder  = "folder"
	KindLink    = "link"
	KindSpecial = "special"
	KindMissing = "missing"
)

// MaxListed bounds the paths a Result lists (Skipped, Leftovers, Warnings): the count says how many there were.
const MaxListed = 50

// Request is one entry to copy or move into a folder, on the host that runs the engine.
type Request struct {
	// Src is the absolute path of the entry: a file, a folder or a link (a link is the entry, never its target).
	Src string
	// DestDir is the absolute path of the folder the entry goes into; the entry keeps its name there.
	DestDir string
	Move    bool
	OnClash string
}

// Result is what happened to one entry.
type Result struct {
	Status  string
	Code    string
	Message string
	// Path is the path inside the entry (or the destination) that Code is about.
	Path string
	// Dest is the path the entry was written at, "" when nothing was.
	Dest   string
	Method string
	// Merged: a folder replaced a folder, so the destination kept what only it held and took the entry's files over
	// the ones of the same name (nothing was deleted from the destination that the entry does not have).
	Merged bool
	// ClashKind is what holds the name when Status is StatusClash: KindFile, KindFolder or KindLink.
	ClashKind string
	Files     int
	Folders   int
	Links     int
	Bytes     int64
	// Skipped lists what a copy left out because it is not a file, a folder or a link (a socket, a device, a pipe).
	Skipped      []string
	SkippedCount int
	// Leftovers lists what a finished entry still holds on the disk that it could not remove: a source item that a move
	// could not delete, a backup of a replaced file.
	Leftovers     []string
	LeftoverCount int
	// Warnings lists what a done entry could not carry over (a mode or a time of a folder it created).
	Warnings     []string
	WarningCount int
}

// CheckRequest asks which of the entries would clash at the destination and which cannot go.
type CheckRequest struct {
	Srcs    []string
	DestDir string
	Move    bool
}

type CheckEntry struct {
	Src  string
	Name string
	Kind string
	// Code and Message say why the entry cannot go at all ("" when it can).
	Code    string
	Message string
	// Clash: the name is taken at the destination, by ClashKind.
	Clash     bool
	ClashKind string
	// Self: what holds the name is the entry itself (a copy into its own folder).
	Self bool
	// SameName: another entry of the same request has the same name, so they clash with each other.
	SameName bool
	// ReplaceCode is why Replace is not offered for this entry, "" when it is.
	ReplaceCode string
	// ReplaceMerges: Replace of this entry merges two folders instead of swapping one for the other, which the panel
	// must say.
	ReplaceMerges bool
	// KeepName is the name Keep both would use now.
	KeepName string
}

type CheckResult struct {
	// DestPath is the destination folder once resolved (symbolic links followed).
	DestPath    string
	DestCode    string
	DestMessage string
	Entries     []CheckEntry
	Clashes     int
}

var errNotRegular = errors.New("not a regular file")

type refusal struct {
	code    string
	message string
	path    string
}

func (r *refusal) Error() string {
	return r.message
}

func kindOf(mode fs.FileMode) string {
	switch {
	case mode&fs.ModeSymlink != 0:
		return KindLink
	case mode.IsDir():
		return KindFolder
	case mode.IsRegular():
		return KindFile
	}
	return KindSpecial
}
