// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wconfig

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #3128: the Validate window's technical summary stays open or folded for the next pull requests, in a hidden boolean
// setting the summary's header writes.
func TestValidateTechIsABooleanSetting(t *testing.T) {
	ctype := getConfigKeyType("moltenterm:validatetech")
	if ctype == nil || ctype.Kind().String() != "bool" {
		t.Fatalf("moltenterm:validatetech has type %v, want a bool", ctype)
	}
	useConfigDir(t, `{}`)
	if ReadFullConfig().Settings.MoltentermValidateTech {
		t.Fatalf("the summary must be folded until the developer opens it")
	}
	if err := SetBaseConfigValue(waveobj.MetaMapType{"moltenterm:validatetech": true}); err != nil {
		t.Fatalf("set: %v", err)
	}
	if !ReadFullConfig().Settings.MoltentermValidateTech {
		t.Fatalf("the open summary was not stored")
	}
	if err := SetBaseConfigValue(waveobj.MetaMapType{"moltenterm:validatetech": false}); err != nil {
		t.Fatalf("set false: %v", err)
	}
	if ReadFullConfig().Settings.MoltentermValidateTech {
		t.Fatalf("folding the summary did not store it")
	}
	if err := SetBaseConfigValue(waveobj.MetaMapType{"moltenterm:validatetech": "yes"}); err == nil {
		t.Fatalf("a text was accepted for a boolean setting")
	}
}
