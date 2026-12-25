// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransferwire

import (
	"context"
	"sync"
)

// Registry holds the transfers in flight by token, so that a second call can stop one: a unary RPC has no way for its
// caller to cancel it.
type Registry struct {
	lock sync.Mutex
	m    map[string]context.CancelFunc
}

func MakeRegistry() *Registry {
	return &Registry{m: map[string]context.CancelFunc{}}
}

// Add registers a transfer. It reports false, and registers nothing, when the token is already in flight. The returned
// function takes the token out again.
func (r *Registry) Add(token string, cancel context.CancelFunc) (func(), bool) {
	r.lock.Lock()
	defer r.lock.Unlock()
	if _, taken := r.m[token]; taken {
		return nil, false
	}
	r.m[token] = cancel
	return func() { r.remove(token) }, true
}

func (r *Registry) remove(token string) {
	r.lock.Lock()
	defer r.lock.Unlock()
	delete(r.m, token)
}

// Cancel stops the transfer of token, and reports whether one was in flight.
func (r *Registry) Cancel(token string) bool {
	cancel := r.lookup(token)
	if cancel == nil {
		return false
	}
	cancel()
	return true
}

func (r *Registry) lookup(token string) context.CancelFunc {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.m[token]
}
