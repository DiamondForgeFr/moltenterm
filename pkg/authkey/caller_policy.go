// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package authkey

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
)

const CallerHeader = "X-Molten-Caller"
const CallerProofHeader = "X-Molten-Proof"
const CallerSecretEnv = "WAVETERM_CALLER_SECRET"
const AppOriginEnv = "WAVETERM_APP_ORIGIN"

// AppSchemeOrigin is the origin of the packaged app page, served by the app's own scheme (#2847). It must match
// AppSchemeOrigin in emain/moltenterm-app-scheme.ts, which a test of that file reads back from this one.
const AppSchemeOrigin = "molten-app://app"

// CallerPolicy supplements the legacy auth key with authority that is never returned to renderer IPC.
// The renderer proof is injected only for registered app main frames by Electron main's session hook.
type CallerPolicy struct {
	proofs map[string][]byte
	// devOrigin is the origin of the Vite dev server, when the app runs from it.
	devOrigin string
	// appOrigin is the origin of the packaged page. When it is set, no other origin is a packaged renderer's.
	appOrigin string
}

// NewCallerPolicy takes the origin of the app page: the development server's (http or https), the packaged page's
// (AppSchemeOrigin), or none, which is the policy of a packaged page that was a file.
func NewCallerPolicy(secret, origin string) (*CallerPolicy, error) {
	if len(secret) < 32 {
		return nil, fmt.Errorf("missing or short application caller secret")
	}
	p := &CallerPolicy{proofs: make(map[string][]byte)}
	if origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
			return nil, fmt.Errorf("invalid application origin")
		}
		switch {
		case u.Scheme == "http" || u.Scheme == "https":
			p.devOrigin = origin
		case origin == AppSchemeOrigin:
			p.appOrigin = origin
		default:
			return nil, fmt.Errorf("invalid application origin")
		}
	}
	for _, caller := range []string{"renderer", "main"} {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte("moltenterm-app-caller:v1:" + caller))
		p.proofs[caller] = mac.Sum(nil)
	}
	return p, nil
}

func (p *CallerPolicy) Validate(r *http.Request) error {
	if p == nil || len(r.Header.Values(CallerHeader)) != 1 || len(r.Header.Values(CallerProofHeader)) != 1 {
		return fmt.Errorf("application caller proof required")
	}
	caller := r.Header.Get(CallerHeader)
	expected, exists := p.proofs[caller]
	proof, err := hex.DecodeString(r.Header.Get(CallerProofHeader))
	if !exists || err != nil || !hmac.Equal(proof, expected) {
		return fmt.Errorf("invalid application caller proof")
	}
	origins := r.Header.Values("Origin")
	if len(origins) > 1 {
		return fmt.Errorf("multiple application origins")
	}
	origin := r.Header.Get("Origin")
	if caller == "main" {
		if len(origins) != 0 {
			return fmt.Errorf("native application caller must not supply a browser origin")
		}
		return nil
	}
	if p.devOrigin != "" {
		// Same-origin GET/media requests omit Origin. They still need the private injected renderer proof.
		if len(origins) == 0 || origin == p.devOrigin {
			return nil
		}
	} else if len(origins) == 0 || p.allowsPackagedOrigin(origin) {
		// Same-origin GET/media requests omit Origin. An origin alone confers no authority: only a verified renderer
		// proof permits it.
		return nil
	}
	return fmt.Errorf("application origin is not allowed")
}

// allowsPackagedOrigin says which origin a packaged renderer names. The page the app scheme serves has its own
// origin, and then it is the only one: neither a file page's `file://` (WebSocket) nor its `null` (CORS) is accepted.
// Without a configured origin the policy is the one of a file page, which Chromium gives `file://` for a WebSocket and
// `null` for CORS.
func (p *CallerPolicy) allowsPackagedOrigin(origin string) bool {
	if p == nil || p.devOrigin != "" {
		return false
	}
	if p.appOrigin != "" {
		return origin == p.appOrigin
	}
	return origin == "null" || origin == "file://"
}

func (p *CallerPolicy) AllowsPreflight(origin string) bool {
	return p != nil && p.devOrigin != "" && origin == p.devOrigin
}
