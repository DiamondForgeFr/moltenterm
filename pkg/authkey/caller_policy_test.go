// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package authkey

import (
	"encoding/hex"
	"net/http/httptest"
	"testing"
)

func TestCallerPolicy(t *testing.T) {
	for _, configured := range []string{"", "http://localhost:5173", AppSchemeOrigin} {
		p, err := NewCallerPolicy("a separate random proof secret, not the renderer auth key", configured)
		if err != nil {
			t.Fatal(err)
		}
		for _, caller := range []string{"renderer", "main"} {
			for _, origin := range []string{"<missing>", "", "null", "file://", "http://localhost:5173", "http://localhost:5174", "http://127.0.0.1:5173", "https://example.test", AppSchemeOrigin, "molten-app://other", "molten-app://app:1", "molten-app://app/"} {
				t.Run(configured+"/"+caller+"/"+origin, func(t *testing.T) {
					r := httptest.NewRequest("GET", "http://127.0.0.1/info", nil)
					r.Header.Set(CallerHeader, caller)
					r.Header.Set(CallerProofHeader, hex.EncodeToString(p.proofs[caller]))
					if origin != "<missing>" {
						r.Header.Set("Origin", origin)
					}
					want := origin == "<missing>"
					if caller == "renderer" {
						// A page that is a file names file:// or null; the page the app scheme serves names its own origin and no other.
						asFile := configured == "" && (origin == "null" || origin == "file://")
						want = want || (configured == "http://localhost:5173" && origin == configured) || asFile || (configured == AppSchemeOrigin && origin == configured)
					}
					if got := p.Validate(r) == nil; got != want {
						t.Fatalf("allowed=%t, want %t", got, want)
					}
					r.Header.Del(CallerProofHeader)
					if p.Validate(r) == nil {
						t.Fatal("origin without proof was trusted")
					}
				})
			}
		}
	}
}

func TestCallerProofCannotBeReusedAsAnotherClass(t *testing.T) {
	p, _ := NewCallerPolicy("a separate random proof secret, not the renderer auth key", "")
	// Shared Node/Go vector guards the process boundary's encoding and domain separator.
	if got := hex.EncodeToString(p.proofs["renderer"]); got != "7af68741fcf61f4332f27be8bfa71b6c9edd8d043be94ea8721db625518d8d62" {
		t.Fatalf("cross-process proof mismatch: %s", got)
	}
	r := httptest.NewRequest("GET", "http://127.0.0.1/info", nil)
	r.Header.Set(CallerHeader, "main")
	r.Header.Set(CallerProofHeader, hex.EncodeToString(p.proofs["renderer"]))
	if p.Validate(r) == nil {
		t.Fatal("renderer proof granted native caller authority")
	}
	other, _ := NewCallerPolicy("a different startup secret of at least thirty two bytes", "")
	r.Header.Set(CallerProofHeader, hex.EncodeToString(other.proofs["main"]))
	if p.Validate(r) == nil {
		t.Fatal("proof survived a different application startup")
	}
	r.Header.Set(CallerProofHeader, hex.EncodeToString(p.proofs["main"]))
	r.Header.Add(CallerHeader, "renderer")
	if p.Validate(r) == nil {
		t.Fatal("ambiguous caller headers accepted")
	}
}

func TestCallerPolicyPreflightAndConfiguration(t *testing.T) {
	secret := "a separate random proof secret, not the renderer auth key"
	for _, origin := range []string{"null", "file://", "http://localhost:5173/index.html", "http://user@localhost:5173", "http://localhost:5173?x=1", "molten-app://other", "molten-app://app/", "molten-app://app/index.html", "molten-app://user@app", "molten-app://app?x=1", "molten-app:", "MOLTEN-APP://app", "other-app://app"} {
		if _, err := NewCallerPolicy(secret, origin); err == nil {
			t.Errorf("accepted invalid configured origin %q", origin)
		}
	}
	if _, err := NewCallerPolicy("", ""); err == nil {
		t.Fatal("accepted missing secret")
	}
	p, _ := NewCallerPolicy(secret, "http://localhost:5173")
	for _, origin := range []string{"", "null", "http://127.0.0.1:5173", "http://localhost:5173.evil.test", "http://localhost:5173"} {
		if got := p.AllowsPreflight(origin); got != (origin == "http://localhost:5173") {
			t.Errorf("preflight %q allowed=%t", origin, got)
		}
	}
}

func TestCallerPolicyAppSchemeOrigin(t *testing.T) {
	secret := "a separate random proof secret, not the renderer auth key"
	app, err := NewCallerPolicy(secret, AppSchemeOrigin)
	if err != nil {
		t.Fatal(err)
	}
	asFile, _ := NewCallerPolicy(secret, "")
	dev, _ := NewCallerPolicy(secret, "http://localhost:5173")
	for _, tc := range []struct {
		origin        string
		app, asFile bool
	}{
		{AppSchemeOrigin, true, false},
		{"null", false, true},
		{"file://", false, true},
		{"molten-app://other", false, false},
		{"molten-app://app:1", false, false},
		{"http://localhost:5173", false, false},
		{"", false, false},
	} {
		if got := app.allowsPackagedOrigin(tc.origin); got != tc.app {
			t.Errorf("app scheme policy, origin %q: allowed=%t", tc.origin, got)
		}
		if got := asFile.allowsPackagedOrigin(tc.origin); got != tc.asFile {
			t.Errorf("file page policy, origin %q: allowed=%t", tc.origin, got)
		}
		if dev.allowsPackagedOrigin(tc.origin) {
			t.Errorf("development policy took packaged origin %q", tc.origin)
		}
		// A preflight is answered for the development server only: a packaged page's needs the renderer proof as well.
		if app.AllowsPreflight(tc.origin) {
			t.Errorf("app scheme preflight %q allowed without proof", tc.origin)
		}
	}
	var none *CallerPolicy
	if none.allowsPackagedOrigin(AppSchemeOrigin) {
		t.Error("a missing policy allowed an origin")
	}
}
