// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package filetransferwire runs the copy and move engine (pkg/molten/filetransfer) for a wshrpc call and gives its
// answers their wire shape (FR-FILE-006). The same code answers on this computer (wavesrv) and on a connection's
// host (the connection server), so the two cannot differ.
package filetransferwire

import (
	"context"
	"runtime"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// RpcCancelPollMs is how often a running call looks at whether its caller asked to cancel it: the router only sets a
// flag on the call, it does not end its context.
const RpcCancelPollMs = 100

// WithRpcCancel returns a context that ends when ctx does or when the caller of the RPC cancels it. The stop function
// must be called when the work is over.
func WithRpcCancel(ctx context.Context) (context.Context, context.CancelFunc) {
	return withCancelWhen(ctx, wshutil.GetIsCanceledFromContext, RpcCancelPollMs*time.Millisecond)
}

func withCancelWhen(ctx context.Context, isCanceled func(context.Context) bool, every time.Duration) (context.Context, context.CancelFunc) {
	runCtx, cancel := context.WithCancel(ctx)
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:filetransferwire:cancel", recover())
		}()
		ticker := time.NewTicker(every)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				if isCanceled(ctx) {
					cancel()
					return
				}
			}
		}
	}()
	return runCtx, cancel
}

// hostPath is a path of a wsh:// uri as this host writes it: "~" is its home folder, and on Windows "/C:/x" is "C:\x".
func hostPath(p string) string {
	return pathForOS(runtime.GOOS, wavebase.ExpandHomeDirSafe(p))
}

func pathForOS(goos string, p string) string {
	if goos != "windows" {
		return p
	}
	if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
		p = p[1:]
	}
	return strings.ReplaceAll(p, "/", `\`)
}

// RunCheck answers a check for paths of this host.
func RunCheck(ctx context.Context, e *filetransfer.Engine, data wshrpc.CommandRemoteFileTransferCheckData) *wshrpc.FileTransferCheckRtnData {
	req := filetransfer.CheckRequest{DestDir: hostPath(data.DestDir), Move: data.Move}
	for _, src := range data.Srcs {
		req.Srcs = append(req.Srcs, hostPath(src))
	}
	res := e.Check(ctx, req)
	rtn := &wshrpc.FileTransferCheckRtnData{
		DestPath:    res.DestPath,
		DestCode:    res.DestCode,
		DestMessage: res.DestMessage,
		Entries:     make([]wshrpc.FileTransferCheckEntry, 0, len(res.Entries)),
		Clashes:     res.Clashes,
	}
	for i, entry := range res.Entries {
		// the caller puts the URI it asked about back: the entry's own path is the host's
		srcUri := ""
		if i < len(data.Srcs) {
			srcUri = data.Srcs[i]
		}
		rtn.Entries = append(rtn.Entries, wshrpc.FileTransferCheckEntry{
			SrcUri:        srcUri,
			Name:          entry.Name,
			Kind:          entry.Kind,
			Code:          entry.Code,
			Message:       entry.Message,
			Clash:         entry.Clash,
			ClashKind:     entry.ClashKind,
			Self:          entry.Self,
			SameName:      entry.SameName,
			ReplaceCode:   entry.ReplaceCode,
			ReplaceMerges: entry.ReplaceMerges,
			KeepName:      entry.KeepName,
		})
	}
	return rtn
}

// RunTransfer copies or moves one entry of this host. It stops when ctx ends, when the caller cancels the call, or when
// reg is asked to cancel data.Token. A token that is already in flight is refused. guard, when it is not nil, decides on
// the destination folder as the engine resolved it (see filetransfer.Request.Guard).
func RunTransfer(ctx context.Context, e *filetransfer.Engine, reg *Registry, data wshrpc.CommandRemoteFileTransferData, guard filetransfer.Guard) *wshrpc.FileTransferRtnData {
	runCtx, stop := WithRpcCancel(ctx)
	defer stop()
	if data.Token != "" {
		remove, ok := reg.Add(data.Token, stop)
		if !ok {
			return Refused(filetransfer.CodeInvalid, "", "another transfer already uses the token "+data.Token)
		}
		defer remove()
	}
	res := e.Transfer(runCtx, filetransfer.Request{
		Src:     hostPath(data.Src),
		DestDir: hostPath(data.DestDir),
		Move:    data.Move,
		OnClash: data.OnClash,
		Op:      data.Op,
		Guard:   guard,
	})
	return ResultToWire(res)
}

func ResultToWire(res filetransfer.Result) *wshrpc.FileTransferRtnData {
	return &wshrpc.FileTransferRtnData{
		Status:        res.Status,
		Code:          res.Code,
		Message:       res.Message,
		Path:          res.Path,
		DestPath:      res.Dest,
		Method:        res.Method,
		Merged:        res.Merged,
		ClashKind:     res.ClashKind,
		Files:         res.Files,
		Folders:       res.Folders,
		Links:         res.Links,
		Bytes:         res.Bytes,
		Skipped:       res.Skipped,
		SkippedCount:  res.SkippedCount,
		Leftovers:     res.Leftovers,
		LeftoverCount: res.LeftoverCount,
		Warnings:      res.Warnings,
		WarningCount:  res.WarningCount,
	}
}

// Refused is the answer of a call that was refused before it reached the engine (a destination outside the bound, two
// computers).
func Refused(code string, path string, message string) *wshrpc.FileTransferRtnData {
	return &wshrpc.FileTransferRtnData{Status: filetransfer.StatusRefused, Code: code, Path: path, Message: message}
}
