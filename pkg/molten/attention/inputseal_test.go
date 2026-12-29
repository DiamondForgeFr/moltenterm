// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"
	"time"
)

// #3108 (second review, pile-up): at the orderly stop wavesrv seals the input of every terminal. The inputs being delivered
// finish and are seen by the observers first; each later one is refused.
func TestTheSealRefusesEveryInputAfterTheOnesBeingDelivered(t *testing.T) {
	t.Parallel()
	g := &inputGate{}
	if !g.begin() {
		t.Fatal("an input was refused before the seal")
	}
	g.end()
	if !g.seal(time.Minute) {
		t.Fatal("the gate could not be sealed with no input being delivered")
	}
	if g.begin() {
		g.end()
		t.Fatal("an input was accepted after the seal")
	}
}

// An input being delivered holds the seal back: nothing is said of what the terminals received until it is over, and the
// seal that did not come in time still closes the gate once it is.
func TestTheSealWaitsForAnInputBeingDelivered(t *testing.T) {
	t.Parallel()
	g := &inputGate{}
	if !g.begin() {
		t.Fatal("an input was refused before the seal")
	}
	if g.seal(time.Millisecond) {
		t.Fatal("the gate was sealed while an input was being delivered")
	}
	g.end()
	deadline := time.Now().Add(time.Minute)
	for g.begin() {
		g.end()
		if time.Now().After(deadline) {
			t.Fatal("the seal never took once the input was delivered")
		}
		time.Sleep(time.Millisecond)
	}
}
