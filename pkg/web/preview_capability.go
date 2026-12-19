// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/remote/connparse"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

const previewResourcePrefix = "/wave/preview-resource/"
const previewResourceTTL = 10 * time.Minute
const previewResourceLimit = 512

// A resource is one file of one kind: a PDF for the native viewer, or an HTML page a material keeps (#3004), which only
// ever leaves the backend with the policy below.
const previewKindPDF = "pdf"
const previewKindPage = "page"

const previewMimePDF = "application/pdf"
const previewMimePage = "text/html"

// The policy of a material's HTML page (FR-MAT-019 AC1). The frame that shows it also carries `sandbox="allow-scripts"`;
// the header says the same again so that the page is sandboxed whoever frames it or opens its address: scripts may run, but
// in an origin of their own, with no cookie, no storage, no form, no pop-up and no navigation of the application. Nothing
// is fetched from the network: every directive that could name an address is closed, a page's own images, styles and
// fonts are the ones it carries inline or as data.
const previewPagePolicy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; " +
	"worker-src 'none'; form-action 'none'; base-uri 'none'"

const previewPagePermissions = "accelerometer=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), " +
	"geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), " +
	"screen-wake-lock=(), serial=(), usb=(), xr-spatial-tracking=()"

type previewResource struct {
	path    string
	local   string
	kind    string
	expires time.Time
}

// Tokens authorize only reading one file of the kind they were minted for. They are not caller proofs and never identify
// an application window. Only the authenticated app renews/revokes them; an iframe cannot keep a leaked token alive by
// reading it.
type previewCapabilities struct {
	mu        sync.Mutex
	resources map[string]previewResource
	now       func() time.Time
	limit     int
	stat      func(context.Context, string) (*wshrpc.FileInfo, error)
	stream    func(http.ResponseWriter, *http.Request, string, string) error
	authorize func(*http.Request) error
	// vet judges the local file of a page each time a capability is minted and each time it is read: a file is named by
	// its path and typed by its extension, so one that was a page when it was kept may have become a link to a secret.
	// With no vet no page is served.
	vet func(path string) error
}

func newPreviewCapabilities(stat func(context.Context, string) (*wshrpc.FileInfo, error), stream func(http.ResponseWriter, *http.Request, string, string) error, authorize func(*http.Request) error, vet func(path string) error) *previewCapabilities {
	return &previewCapabilities{
		resources: make(map[string]previewResource), now: time.Now, limit: previewResourceLimit,
		stat: stat, stream: stream, authorize: authorize, vet: vet,
	}
}

// vetPage tells whether the page at a local path may be served. A page of another connection than this computer never is
// (issue refuses it): no rule here can judge a file that is not on this computer.
func (p *previewCapabilities) vetPage(local string) error {
	if p.vet == nil {
		return errors.New("no rule to serve a page by")
	}
	return p.vet(local)
}

func previewHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}

func previewKindMime(kind string) string {
	switch kind {
	case "", previewKindPDF:
		return previewMimePDF
	case previewKindPage:
		return previewMimePage
	}
	return ""
}

func previewPageHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Security-Policy", previewPagePolicy)
	w.Header().Set("Permissions-Policy", previewPagePermissions)
}

func (p *previewCapabilities) issue(w http.ResponseWriter, r *http.Request) {
	previewHeaders(w)
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if err := p.authorize(r); err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var request struct {
		Path string `json:"path"`
		Kind string `json:"kind"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&request); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	mime := previewKindMime(request.Kind)
	if mime == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	conn, err := connparse.ParseURI(request.Path)
	if err != nil || !strings.HasPrefix(request.Path, "wsh://") || conn.Scheme != "wsh" || conn.Host == "current" || conn.Path == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	info, err := p.stat(r.Context(), conn.GetFullURI())
	if err != nil || info == nil || info.NotFound || info.IsDir || info.StatError != "" || info.MimeType != mime || info.Path == "" {
		w.WriteHeader(http.StatusUnsupportedMediaType)
		return
	}
	// Freeze the resolved connection and cleaned file path; later requests cannot supply another path/host.
	conn.Path = info.Path
	local := ""
	if request.Kind == previewKindPage {
		if conn.Host != wshrpc.LocalConnName || p.vetPage(conn.Path) != nil {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		local = conn.Path
	}
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	token := hex.EncodeToString(random[:])
	p.mu.Lock()
	now := p.now()
	for token, resource := range p.resources {
		if !resource.expires.After(now) {
			delete(p.resources, token)
		}
	}
	if len(p.resources) >= p.limit {
		p.mu.Unlock()
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	expires := now.Add(previewResourceTTL)
	p.resources[token] = previewResource{path: conn.GetFullURI(), local: local, kind: request.Kind, expires: expires}
	p.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"token": token, "expiresat": expires.UnixMilli()})
}

func previewToken(r *http.Request) string {
	if r.URL.RawQuery != "" || !strings.HasPrefix(r.URL.Path, previewResourcePrefix) {
		return ""
	}
	token := strings.TrimPrefix(r.URL.Path, previewResourcePrefix)
	decoded, err := hex.DecodeString(token)
	if err != nil || len(decoded) != 32 || len(token) != 64 {
		return ""
	}
	return token
}

func (p *previewCapabilities) resource(w http.ResponseWriter, r *http.Request) {
	previewHeaders(w)
	if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodPost && r.Method != http.MethodDelete {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	mutating := r.Method == http.MethodPost || r.Method == http.MethodDelete
	if mutating {
		if err := p.authorize(r); err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
	}
	token := previewToken(r)
	p.mu.Lock()
	resource, exists := p.resources[token]
	if exists && !resource.expires.After(p.now()) {
		delete(p.resources, token)
		exists = false
	}
	if exists && r.Method == http.MethodPost {
		resource.expires = p.now().Add(previewResourceTTL)
		p.resources[token] = resource
	} else if exists && r.Method == http.MethodDelete {
		delete(p.resources, token)
	}
	p.mu.Unlock()
	if !exists {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if mutating {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if resource.kind == previewKindPage {
		// Again at every read: the file may have been replaced since the capability was minted.
		if p.vetPage(resource.local) != nil {
			http.Error(w, "Preview unavailable", http.StatusForbidden)
			return
		}
		previewPageHeaders(w)
	}
	// The streaming function enforces the kind's MIME before sending headers/body, including after file changes.
	if err := p.stream(w, r, resource.path, previewKindMime(resource.kind)); err != nil {
		// Do not log the capability URL or disclose the bound path to the iframe.
		http.Error(w, "Preview unavailable", http.StatusBadGateway)
	}
}
