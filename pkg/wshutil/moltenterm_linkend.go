// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshutil

import "github.com/wavetermdev/waveterm/pkg/baseds"

// OnLinkEnd calls fn with each link the router unregisters from now on (its connection closed, its process ended), off the
// router's lock (#3203). A request that a gone client still awaits is cancelled by nobody else: the router forwards an
// explicit cancel only. fn must not block.
func (router *WshRouter) OnLinkEnd(fn func(linkId baseds.LinkId)) {
	router.lock.Lock()
	defer router.lock.Unlock()
	router.linkEndFns = append(router.linkEndFns, fn)
}

// HasLink tells whether the link is registered now. Takes the router's lock: never call it from SendRpcMessage.
func (router *WshRouter) HasLink(linkId baseds.LinkId) bool {
	return router.getLinkMeta(linkId) != nil
}

func (router *WshRouter) linkEnded(linkId baseds.LinkId) {
	for _, fn := range router.linkEndListeners() {
		fn(linkId)
	}
}

func (router *WshRouter) linkEndListeners() []func(baseds.LinkId) {
	router.lock.Lock()
	defer router.lock.Unlock()
	return router.linkEndFns[:len(router.linkEndFns):len(router.linkEndFns)]
}
