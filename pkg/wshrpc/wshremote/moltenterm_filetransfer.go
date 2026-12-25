// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshremote

import (
	"context"

	"github.com/wavetermdev/waveterm/pkg/molten/filetransfer"
	"github.com/wavetermdev/waveterm/pkg/molten/filetransferwire"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// moltenTransfers are the transfers this host is running, by token.
var moltenTransfers = filetransferwire.MakeRegistry()

// RemoteFileTransferCheckCommand answers filetransfercheck for entries and a destination that are on this host
// (FR-FILE-006). It writes nothing.
func (impl *ServerImpl) RemoteFileTransferCheckCommand(ctx context.Context, data wshrpc.CommandRemoteFileTransferCheckData) (*wshrpc.FileTransferCheckRtnData, error) {
	return filetransferwire.RunCheck(ctx, filetransfer.Local, data), nil
}

// RemoteFileTransferCommand copies or moves one entry between two folders of this host. The engine runs here, where both
// ends are, so a folder is walked, copied and checked on the host and its bytes never cross the connection. It ends
// when the call's context does, when the caller cancels the call or when RemoteFileTransferCancelCommand names its
// token.
func (impl *ServerImpl) RemoteFileTransferCommand(ctx context.Context, data wshrpc.CommandRemoteFileTransferData) (*wshrpc.FileTransferRtnData, error) {
	return filetransferwire.RunTransfer(ctx, filetransfer.Local, moltenTransfers, data, nil), nil
}

// RemoteFileTransferCancelCommand stops the transfer of a token, and says whether one was running.
func (impl *ServerImpl) RemoteFileTransferCancelCommand(ctx context.Context, data wshrpc.CommandFileTransferCancelData) (bool, error) {
	return moltenTransfers.Cancel(data.Token), nil
}
