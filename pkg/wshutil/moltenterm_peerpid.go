// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshutil

import (
	"net"

	"github.com/wavetermdev/waveterm/pkg/baseds"
)

// Who is at the other end of a terminal's connection (#3197). A token says which terminal a caller belongs to, and every
// program of that terminal holds it: the system alone tells one process from another. Read once, as the connection is
// accepted: what the process does next (an exec, a child that keeps the connection) is not followed.

// PeerPid is the process that opened a Unix socket's connection, 0 when the system does not tell (TCP, Windows).
func PeerPid(conn net.Conn) int32 {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return 0
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return 0
	}
	pid := int32(0)
	if raw.Control(func(fd uintptr) { pid = socketPeerPid(int(fd)) }) != nil || pid < 0 {
		return 0
	}
	return pid
}

func (router *WshRouter) setLinkPeerPid(linkId baseds.LinkId, pid int32) {
	router.lock.Lock()
	defer router.lock.Unlock()
	if lm := router.linkMap[linkId]; lm != nil {
		lm.peerPid = pid
	}
}

// LinkPeerPid is the process that opened the link's connection to this computer's own socket, 0 when it is not known.
// Takes the router's lock: never call it from SendRpcMessage.
func (router *WshRouter) LinkPeerPid(linkId baseds.LinkId) int32 {
	lm := router.getLinkMeta(linkId)
	if lm == nil || lm.connName != "" {
		return 0
	}
	return lm.peerPid
}
