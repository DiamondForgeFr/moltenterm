// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshserver

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/molten/filetransferwire"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/remote/connparse"
	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// Copy and move of files and folders (FR-FILE-006, #2899). A call is served where both ends are: on this computer by
// the engine itself, on one connection by the engine of that host's connection server, so a folder is never walked
// across the network. Two computers in one call are refused before anything is written (CodeCrossHost): a host cannot
// reach the files of another connection (the router and the remote guard see to it), and wavesrv does not relay the
// bytes of a tree.

const (
	// moltenTransferDefaultTimeoutMs bounds a forwarded call whose context has no deadline.
	moltenTransferDefaultTimeoutMs = 30 * 60 * 1000
	moltenTransferMinTimeoutMs     = 1000
)

// moltenTransfers are the transfers of this computer in flight, by the token their caller gave.
var moltenTransfers = filetransferwire.MakeRegistry()

// The calls to a connection's host, replaced by the tests.
var (
	moltenForwardCheck    = moltenForwardCheckRpc
	moltenForwardTransfer = moltenForwardTransferRpc
	moltenForwardCancel   = moltenForwardCancelRpc
	// moltenTransferCancelRetry and moltenTransferCancelGrace pace the cancel of a forwarded transfer: the cancel is
	// sent until the host says it found the transfer, and the answer is waited for this long after it.
	moltenTransferCancelRetry = 200 * time.Millisecond
	moltenTransferCancelGrace = 2 * time.Minute
	// moltenTransferAsker tells who sent the call, from the link it came in on.
	moltenTransferAsker = moltenFileAsker
)

// moltenPlace is one end of a transfer: a computer and a path on it.
type moltenPlace struct {
	// conn is the connection name as the call wrote it (the route to the host), norm the name that tells two spellings
	// of one computer apart.
	conn string
	norm string
	path string
}

func (p moltenPlace) isLocal() bool {
	return p.norm == wshrpc.LocalConnName
}

func moltenParsePlace(ctx context.Context, uri string) (moltenPlace, error) {
	conn, err := connparse.ParseURIAndReplaceCurrentHost(ctx, uri)
	if err != nil {
		return moltenPlace{}, err
	}
	if conn.Scheme != connparse.ConnectionTypeWsh {
		return moltenPlace{}, fmt.Errorf("%q is not a file of this computer or of a connection", uri)
	}
	return moltenPlace{conn: conn.Host, norm: wshutil.NormConnName(conn.Host), path: conn.Path}, nil
}

func moltenPlaceName(ctx context.Context, uri string) string {
	if place, err := moltenParsePlace(ctx, uri); err == nil {
		return path.Base(path.Clean(place.path))
	}
	return path.Base(path.Clean(uri))
}

func moltenCrossHostMessage(src moltenPlace, dest moltenPlace) string {
	return fmt.Sprintf("a copy or move between two computers (%s and %s) is not supported yet: it works inside this computer or inside one connection", moltenPlaceLabel(src), moltenPlaceLabel(dest))
}

func moltenPlaceLabel(p moltenPlace) string {
	if p.isLocal() {
		return "this computer"
	}
	return p.conn
}

// moltenOutsideBound tells whether destPath, resolved, lies outside the project's folder. A path that cannot be resolved
// counts as outside, as it does for a file panel.
func moltenOutsideBound(destPath string, bound string) (bool, string) {
	res := fileconfine.Check(destPath, bound)
	return !res.Inside, res.Project
}

// moltenBoundGuard decides on the destination folder as the engine resolved it, which is the folder it writes to, never on
// the path the caller wrote: a link swapped into that path between the check and the write leads somewhere else. A
// destination whose own resolution is not the one the engine gives is refused (code changed), a destination outside the
// bound is refused unless the window approved it (code outside). The engine asks again just before it publishes.
func moltenBoundGuard(bound string, approved bool) filetransfer.Guard {
	if bound == "" {
		return nil
	}
	return func(destReal string) (string, string) {
		res := fileconfine.Check(destReal, bound)
		if res.Path != "" && res.Path != destReal {
			return filetransfer.CodeChanged, "the destination folder resolves to another place than the one the transfer writes to, so it is not judged against the project folder"
		}
		if !res.Inside && !approved {
			return filetransfer.CodeOutside, "the destination is outside the project folder, and only the window can approve that"
		}
		return "", ""
	}
}

// FileTransferCheckCommand tells, before anything is written, which entries clash at the destination and which cannot
// go (FR-FILE-006).
func (ws *WshServer) FileTransferCheckCommand(ctx context.Context, data wshrpc.CommandFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
	dest, err := moltenParsePlace(ctx, data.DestUri)
	if err != nil {
		rtn := &wshrpc.FileTransferCheckRtnData{DestCode: filetransfer.CodeInvalid, DestMessage: err.Error(), Entries: make([]wshrpc.FileTransferCheckEntry, len(data.SrcUris))}
		for i, uri := range data.SrcUris {
			rtn.Entries[i] = wshrpc.FileTransferCheckEntry{SrcUri: uri, Name: moltenPlaceName(ctx, uri), Code: filetransfer.CodeInvalid, Message: err.Error()}
		}
		return rtn, nil
	}
	rtn := &wshrpc.FileTransferCheckRtnData{Entries: make([]wshrpc.FileTransferCheckEntry, len(data.SrcUris))}
	var eligible []int
	var srcs []string
	for i, uri := range data.SrcUris {
		entry := wshrpc.FileTransferCheckEntry{SrcUri: uri, Name: moltenPlaceName(ctx, uri)}
		src, perr := moltenParsePlace(ctx, uri)
		switch {
		case perr != nil:
			entry.Code, entry.Message = filetransfer.CodeInvalid, perr.Error()
		case src.norm != dest.norm:
			entry.Code, entry.Message = filetransfer.CodeCrossHost, moltenCrossHostMessage(src, dest)
		default:
			eligible = append(eligible, i)
			srcs = append(srcs, src.path)
		}
		rtn.Entries[i] = entry
	}
	remote := wshrpc.CommandRemoteFileTransferCheckData{Srcs: srcs, DestDir: dest.path, Move: data.Move}
	var res *wshrpc.FileTransferCheckRtnData
	if dest.isLocal() {
		res = filetransferwire.RunCheck(ctx, filetransfer.Local, remote)
	} else if res, err = moltenForwardCheck(ctx, dest.conn, remote); err != nil {
		return nil, moltenTransferHint(dest, err)
	} else if res == nil {
		return nil, fmt.Errorf("%s gave no answer to the check", moltenPlaceLabel(dest))
	}
	rtn.DestPath, rtn.DestCode, rtn.DestMessage = res.DestPath, res.DestCode, res.DestMessage
	for j, i := range eligible {
		if j >= len(res.Entries) {
			break
		}
		entry := res.Entries[j]
		entry.SrcUri = data.SrcUris[i]
		rtn.Entries[i] = entry
	}
	for _, entry := range rtn.Entries {
		if entry.Clash {
			rtn.Clashes++
		}
	}
	if data.Bound != "" && dest.isLocal() && rtn.DestCode == "" {
		rtn.Outside, rtn.BoundPath = moltenOutsideBound(rtn.DestPath, data.Bound)
	}
	return rtn, nil
}

// FileTransferCommand copies or moves one entry into a folder (FR-FILE-006). Its answer says what happened, a refusal, a
// clash and a failure included: an error is only a call that could not be made.
func (ws *WshServer) FileTransferCommand(ctx context.Context, data wshrpc.CommandFileTransferData) (*wshrpc.FileTransferRtnData, error) {
	src, err := moltenParsePlace(ctx, data.SrcUri)
	if err != nil {
		return filetransferwire.Refused(filetransfer.CodeInvalid, data.SrcUri, err.Error()), nil
	}
	dest, err := moltenParsePlace(ctx, data.DestUri)
	if err != nil {
		return filetransferwire.Refused(filetransfer.CodeInvalid, data.DestUri, err.Error()), nil
	}
	if src.norm != dest.norm {
		return filetransferwire.Refused(filetransfer.CodeCrossHost, data.SrcUri, moltenCrossHostMessage(src, dest)), nil
	}
	remote := wshrpc.CommandRemoteFileTransferData{Src: src.path, DestDir: dest.path, Move: data.Move, OnClash: data.OnClash, Op: data.Op, Token: data.Token}
	if dest.isLocal() {
		return filetransferwire.RunTransfer(ctx, filetransfer.Local, moltenTransfers, remote, moltenBoundGuard(data.Bound, data.OutsideApproved && moltenTransferAsker(ctx).IsUi)), nil
	}
	return moltenTransferOnHost(ctx, dest, data.Token, remote)
}

// FileTransferCancelCommand stops the transfer that was started with token, and says whether one was running.
func (ws *WshServer) FileTransferCancelCommand(ctx context.Context, data wshrpc.CommandFileTransferCancelData) (bool, error) {
	if data.Token == "" {
		return false, nil
	}
	return moltenTransfers.Cancel(data.Token), nil
}

// moltenTransferOnHost runs the transfer on the connection's host and waits for its answer. When the call ends first
// (the caller cancelled it, or its time ran out) the host is told to stop and its answer is still waited for: a move
// that already published must not be reported as cancelled.
func moltenTransferOnHost(ctx context.Context, dest moltenPlace, token string, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
	runCtx, stop := filetransferwire.WithRpcCancel(ctx)
	defer stop()
	if token != "" {
		remove, ok := moltenTransfers.Add(token, stop)
		if !ok {
			return filetransferwire.Refused(filetransfer.CodeInvalid, "", "another transfer already uses the token "+token), nil
		}
		defer remove()
	}
	data.Token = uuid.NewString()
	res, err := moltenForwardTransfer(runCtx, dest.conn, data)
	if err != nil {
		return nil, moltenTransferHint(dest, err)
	}
	return res, nil
}

// moltenTransferHint tells what a failure to reach the host's engine most likely means.
func moltenTransferHint(dest moltenPlace, err error) error {
	text := err.Error()
	if strings.Contains(text, "not found") || strings.Contains(text, "not implemented") {
		return fmt.Errorf("the helper that MoltenTerm runs on %s is older than this version and cannot copy or move folders: reconnect to update it (%w)", moltenPlaceLabel(dest), err)
	}
	return err
}

func moltenTransferTimeoutMs(ctx context.Context) int64 {
	deadline, ok := ctx.Deadline()
	if !ok {
		return moltenTransferDefaultTimeoutMs
	}
	return max(time.Until(deadline).Milliseconds(), moltenTransferMinTimeoutMs)
}

func moltenForwardCheckRpc(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
	return wshclient.RemoteFileTransferCheckCommand(wshfs.RpcClient, data, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn), Timeout: moltenTransferTimeoutMs(ctx)})
}

func moltenForwardCancelRpc(conn string, token string) (bool, error) {
	return wshclient.RemoteFileTransferCancelCommand(wshfs.RpcClient, wshrpc.CommandFileTransferCancelData{Token: token}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn), Timeout: 10000})
}

type moltenTransferAnswer struct {
	res *wshrpc.FileTransferRtnData
	err error
}

func moltenForwardTransferRpc(ctx context.Context, conn string, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
	opts := &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn), Timeout: moltenTransferTimeoutMs(ctx)}
	handler, err := wshfs.RpcClient.SendComplexRequest("remotefiletransfer", data, opts)
	if err != nil {
		return nil, err
	}
	answers := make(chan moltenTransferAnswer, 1)
	go func() {
		defer func() {
			if perr := panichandler.PanicHandler("molten:filetransfer:forward", recover()); perr != nil {
				answers <- moltenTransferAnswer{err: perr}
			}
		}()
		raw, rerr := handler.NextResponse()
		if rerr != nil {
			answers <- moltenTransferAnswer{err: rerr}
			return
		}
		var res wshrpc.FileTransferRtnData
		if derr := utilfn.ReUnmarshal(&res, raw); derr != nil {
			answers <- moltenTransferAnswer{err: derr}
			return
		}
		answers <- moltenTransferAnswer{res: &res}
	}()
	return moltenAwaitTransfer(ctx, answers, func() bool {
		found, cerr := moltenForwardCancel(conn, data.Token)
		return cerr == nil && found
	}, func() {
		giveUp, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		handler.SendCancel(giveUp)
	})
}

// moltenAwaitTransfer waits for the answer of a transfer running on a host. When ctx ends first it asks the host to
// cancel, again and again until the host says it found the transfer, and keeps waiting for the answer, which tells
// what really happened. The host's answer is waited for at most moltenTransferCancelGrace after the cancel: a host that
// stays silent (its link is gone) is given up on.
func moltenAwaitTransfer(ctx context.Context, answers <-chan moltenTransferAnswer, cancel func() bool, giveUp func()) (*wshrpc.FileTransferRtnData, error) {
	done := ctx.Done()
	var retry <-chan time.Time
	var grace <-chan time.Time
	found := false
	for {
		select {
		case answer := <-answers:
			return answer.res, answer.err
		case <-done:
			done = nil
			ticker := time.NewTicker(moltenTransferCancelRetry)
			defer ticker.Stop()
			retry = ticker.C
			grace = time.After(moltenTransferCancelGrace)
			found = cancel()
		case <-retry:
			if !found {
				found = cancel()
			}
		case <-grace:
			giveUp()
			return nil, errors.New("the connection did not answer after the transfer was cancelled: what it did is unknown, look at the destination")
		}
	}
}
