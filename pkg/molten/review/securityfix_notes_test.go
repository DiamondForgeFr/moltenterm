// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"strings"
	"testing"
)

// The Integration panel reads what the advisory database said of an id (#2748), and only that: it never asks. The answers
// are the launcher's, kept for an hour, so a panel that shows an advisory's date costs no call and sends no id.
func TestTheAdvisoryNotesAreWhatALaunchAlreadyAskedAndNothingMore(t *testing.T) {
	t.Parallel()
	f := makeSecurityFixture(t)
	if entries, known := f.r.cachedAdvisory("GHSA-aaaa-bbbb-cccc"); known || len(entries) != 0 {
		t.Fatalf("before any launch, no id was asked: %+v %v", entries, known)
	}
	if len(f.lookups) != 0 {
		t.Fatalf("reading the notes asks nothing: %v", f.lookups)
	}

	res := f.ask(securityBlock())
	if res.Status != RestartStarted {
		t.Fatalf("result: %+v", res)
	}
	asked := strings.Join(f.lookups, " ")
	if asked != "GHSA-aaaa-bbbb-cccc GO-2026-1" {
		t.Fatalf("the launch asked each id: %v", f.lookups)
	}

	entries, known := f.r.cachedAdvisory("GHSA-aaaa-bbbb-cccc")
	if !known || len(entries) == 0 || entries[0].Package != "left-pad" {
		t.Fatalf("the answer of the launch: %+v %v", entries, known)
	}
	if _, known := f.r.cachedAdvisory("GHSA-zzzz-zzzz-zzzz"); known {
		t.Fatal("an id the launch did not ask is not known")
	}
	if _, known := f.r.cachedAdvisory("not an id"); known {
		t.Fatal("an id that is no identifier is not known")
	}
	if strings.Join(f.lookups, " ") != asked {
		t.Fatalf("reading the notes asked nothing more: %v", f.lookups)
	}

	// The panel shows what a launch learned even when the hour of the cache is over: the day an advisory came out and the
	// version that fixes it do not go back to unknown.
	f.advance(securityAdvisoryTtl * 3)
	if entries, known := f.r.cachedAdvisory("GHSA-aaaa-bbbb-cccc"); !known || len(entries) == 0 {
		t.Fatalf("an old answer is still the answer: %+v %v", entries, known)
	}
}
