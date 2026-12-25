// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshrpc

// Copy and move of files and folders (FR-FILE-006, #2899). The rules and the codes are those of pkg/molten/filetransfer.
//
// Three calls serve a file panel:
//
//   - filetransfercheck: before any write, which names clash at the destination, which entries cannot go and why, and
//     whether the destination is outside the project's bound. It writes nothing.
//   - filetransfer: one entry per call. The caller sends a generous RpcOpts.Timeout (the default of 5 seconds ends a
//     folder copy), and stops the call with filetransfercancel; the ctx of the call ends the work cleanly either way.
//     A caller whose own timeout ends the call sees only a timeout while the work goes on and finishes (a move that
//     already published is never undone), so the answer of a call, a timeout included, says nothing about the disk: a
//     panel reads its listing again after any answer.
//   - filetransfercancel: stops a running filetransfer by its token.
//
// Both ends of a call are wsh:// URIs on one computer: this one, or one connection. Two computers are refused
// (code "crosshost") before anything is written.

// CommandFileTransferCheckData asks what would happen to each entry, copied or moved into DestUri's folder.
type CommandFileTransferCheckData struct {
	SrcUris []string `json:"srcuris"`
	DestUri string   `json:"desturi"`
	Move    bool     `json:"move,omitempty"`
	// Bound is the project's folder. When it is set and the destination is on this computer, the answer says whether the
	// destination lies outside of it, resolved (FR-FILE-001).
	Bound string `json:"bound,omitempty"`
}

type FileTransferCheckEntry struct {
	SrcUri string `json:"srcuri"`
	Name   string `json:"name"`
	// Kind is file, folder, link, special or missing ("" when the entry could not be looked at).
	Kind string `json:"kind,omitempty"`
	// Code and Message say why the entry cannot go at all (a code of pkg/molten/filetransfer), "" when it can.
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
	// Clash: the name is taken at the destination, by a ClashKind of file, folder or link.
	Clash     bool   `json:"clash,omitempty"`
	ClashKind string `json:"clashkind,omitempty"`
	// Self: what holds the name is the entry itself (a copy into its own folder).
	Self bool `json:"self,omitempty"`
	// SameName: another entry of the same call has the same name.
	SameName bool `json:"samename,omitempty"`
	// ReplaceCode is why replace is not offered for this entry, "" when it is.
	ReplaceCode string `json:"replacecode,omitempty"`
	// ReplaceMerges: replace of this folder merges it into the folder that is there; the panel must say so.
	ReplaceMerges bool `json:"replacemerges,omitempty"`
	// KeepName is the name that keep both would use now.
	KeepName string `json:"keepname,omitempty"`
}

type FileTransferCheckRtnData struct {
	// DestPath is the destination folder resolved on its computer.
	DestPath    string `json:"destpath,omitempty"`
	DestCode    string `json:"destcode,omitempty"`
	DestMessage string `json:"destmessage,omitempty"`
	// Outside: the destination is outside Bound (never set for a destination on another computer, which no bound covers).
	Outside   bool                     `json:"outside,omitempty"`
	BoundPath string                   `json:"boundpath,omitempty"`
	Entries   []FileTransferCheckEntry `json:"entries"`
	Clashes   int                      `json:"clashes"`
}

// CommandFileTransferData copies or moves one entry into DestUri's folder, keeping its name.
type CommandFileTransferData struct {
	SrcUri  string `json:"srcuri"`
	DestUri string `json:"desturi"`
	Move    bool   `json:"move,omitempty"`
	// OnClash is replace, keepboth or skip; the empty value writes nothing and reports the clash.
	OnClash string `json:"onclash,omitempty"`
	// Op names the whole paste or drop: the same value on every entry of it. An entry never replaces what another entry
	// of the same Op wrote (status clash, code "sameoperation"); only keepboth settles that. The host remembers what an
	// Op wrote until 128 other Ops have written something, so the caller sends a fresh random value for each gesture
	// (never a fixed one, never one shared by two gestures): a reused Op would make a later gesture's replace refuse
	// names that an earlier one wrote.
	Op string `json:"op,omitempty"`
	// Bound and OutsideApproved: with a Bound, a destination outside of it is refused (code "outside") unless the
	// developer approved it for this call. The bound is decided on the destination folder as the engine resolved it,
	// once when the entry is planned and again just before it is published.
	Bound           string `json:"bound,omitempty"`
	OutsideApproved bool   `json:"outsideapproved,omitempty"`
	// Token names the call so that filetransfercancel can stop it. It is optional and must be unique among the calls in
	// flight.
	Token string `json:"token,omitempty"`
}

// FileTransferRtnData is what happened to one entry. Status is done, clash, skipped, refused, failed or canceled; Path,
// DestPath and the lists are paths on the computer that holds the destination.
type FileTransferRtnData struct {
	Status  string `json:"status"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
	// Path is the path that Code and Message are about.
	Path string `json:"path,omitempty"`
	// DestPath is where the entry was written, "" when nothing was.
	DestPath string `json:"destpath,omitempty"`
	// Method is copy, rename or copyremove (a move that copied, checked, then removed the source).
	Method string `json:"method,omitempty"`
	// Merged: a folder replaced a folder by merging into it.
	Merged    bool   `json:"merged,omitempty"`
	ClashKind string `json:"clashkind,omitempty"`
	Files     int    `json:"files,omitempty"`
	Folders   int    `json:"folders,omitempty"`
	Links     int    `json:"links,omitempty"`
	Bytes     int64  `json:"bytes,omitempty"`
	// Skipped lists what a copy left out because it is a socket, a device or a pipe (the first 50; SkippedCount is the
	// total).
	Skipped      []string `json:"skipped,omitempty"`
	SkippedCount int      `json:"skippedcount,omitempty"`
	// Leftovers lists what a finished entry still holds that it could not remove (the first 50).
	Leftovers     []string `json:"leftovers,omitempty"`
	LeftoverCount int      `json:"leftovercount,omitempty"`
	// Warnings lists what could not be carried over (a folder's mode or time) on a whole copy (the first 50).
	Warnings     []string `json:"warnings,omitempty"`
	WarningCount int      `json:"warningcount,omitempty"`
}

type CommandFileTransferCancelData struct {
	Token string `json:"token"`
}

// CommandRemoteFileTransferCheckData is filetransfercheck for a destination (and entries) that are all on the
// connection that receives it: the paths are the host's own.
type CommandRemoteFileTransferCheckData struct {
	Srcs    []string `json:"srcs"`
	DestDir string   `json:"destdir"`
	Move    bool     `json:"move,omitempty"`
}

// CommandRemoteFileTransferData is filetransfer for one entry whose two ends are on the connection that receives it.
type CommandRemoteFileTransferData struct {
	Src     string `json:"src"`
	DestDir string `json:"destdir"`
	Move    bool   `json:"move,omitempty"`
	OnClash string `json:"onclash,omitempty"`
	// Op: see CommandFileTransferData.
	Op string `json:"op,omitempty"`
	// Token names the call so that remotefiletransfercancel can stop it: the router only flags a cancelled call, and the
	// cancel of a call drops its answer, which a move that already published must never lose.
	Token string `json:"token,omitempty"`
}
