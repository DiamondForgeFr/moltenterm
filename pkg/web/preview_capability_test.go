// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/materials"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func previewFixture() (*previewCapabilities, *time.Time, *[]string) {
	now := time.Unix(100, 0)
	reads := []string{}
	p := newPreviewCapabilities(
		func(context.Context, string) (*wshrpc.FileInfo, error) {
			return &wshrpc.FileInfo{Path: "/fixture.pdf", MimeType: "application/pdf"}, nil
		},
		func(w http.ResponseWriter, r *http.Request, path string, mime string) error {
			if mime != "application/pdf" {
				return errors.New("unexpected kind")
			}
			reads = append(reads, path)
			w.Header().Set("Content-Type", "application/pdf")
			// Generated harmless fixture, served with actual standard HTTP Range and HEAD semantics.
			http.ServeContent(w, r, "fixture.pdf", time.Time{}, strings.NewReader("%PDF-1.7\nfixture\n%%EOF\n"))
			return nil
		},
		func(r *http.Request) error {
			if r.Header.Get("Fixture-App") != "trusted-main-frame" {
				return errors.New("untrusted")
			}
			return nil
		},
		nil,
	)
	p.now = func() time.Time { return now }
	return p, &now, &reads
}

func issuePreview(t *testing.T, p *previewCapabilities) string {
	t.Helper()
	r := httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(`{"path":"wsh://local/fixture.pdf"}`))
	r.Header.Set("Fixture-App", "trusted-main-frame")
	w := httptest.NewRecorder()
	p.issue(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("issue: %d %s", w.Code, w.Body.String())
	}
	var result struct{ Token string }
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || len(result.Token) != 64 {
		t.Fatalf("bad capability response: %s", w.Body.String())
	}
	return result.Token
}

func TestPreviewCapabilityReadsOnlyItsBoundPDF(t *testing.T) {
	p, _, reads := previewFixture()
	token := issuePreview(t, p)
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		r := httptest.NewRequest(method, previewResourcePrefix+token, nil)
		r.Header.Set("Range", "bytes=0-3")
		w := httptest.NewRecorder()
		p.resource(w, r)
		if w.Code != http.StatusPartialContent || w.Header().Get("Content-Type") != "application/pdf" || w.Header().Get("Content-Range") != "bytes 0-3/23" {
			t.Fatalf("range response: %d %+v", w.Code, w.Header())
		}
		if method == http.MethodGet && w.Body.String() != "%PDF" {
			t.Fatalf("range body: %q", w.Body.String())
		}
		if method == http.MethodHead && w.Body.Len() != 0 {
			t.Fatal("HEAD returned a body")
		}
		if w.Header().Get("Referrer-Policy") != "no-referrer" || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("capability disclosure/cache protections missing")
		}
	}
	for _, path := range *reads {
		if path != "wsh://local/fixture.pdf" {
			t.Fatalf("resource substituted: %q", path)
		}
	}
	for _, target := range []string{previewResourcePrefix + token + "?path=wsh://local/other.pdf", previewResourcePrefix + token + "/other.pdf", "/wave/service?token=" + token, previewResourcePrefix + strings.Repeat("0", 64)} {
		w := httptest.NewRecorder()
		p.resource(w, httptest.NewRequest("GET", target, nil))
		if w.Code != http.StatusNotFound {
			t.Fatalf("accepted substitution %q: %d", target, w.Code)
		}
	}
}

func TestPreviewCapabilityRequiresAppAuthorityToMintRenewAndRevoke(t *testing.T) {
	p, _, _ := previewFixture()
	token := issuePreview(t, p)
	for _, method := range []string{http.MethodPost, http.MethodDelete} {
		w := httptest.NewRecorder()
		p.resource(w, httptest.NewRequest(method, previewResourcePrefix+token, nil))
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("token alone authorized %s", method)
		}
	}
	w := httptest.NewRecorder()
	p.issue(w, httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(`{"path":"wsh://local/fixture.pdf"}`)))
	if w.Code != http.StatusUnauthorized {
		t.Fatal("untrusted mint accepted")
	}
	for _, method := range []string{"PUT", "PATCH", "OPTIONS", "CONNECT"} {
		w := httptest.NewRecorder()
		p.resource(w, httptest.NewRequest(method, previewResourcePrefix+token, nil))
		if w.Code != http.StatusMethodNotAllowed {
			t.Fatalf("unexpected method accepted: %s", method)
		}
	}
}

func TestPreviewCapabilityExpiryRevocationAndCapacity(t *testing.T) {
	p, now, _ := previewFixture()
	p.limit = 1
	token := issuePreview(t, p)
	*now = now.Add(previewResourceTTL - time.Second)
	r := httptest.NewRequest("POST", previewResourcePrefix+token, nil)
	r.Header.Set("Fixture-App", "trusted-main-frame")
	w := httptest.NewRecorder()
	p.resource(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatal("authenticated renewal failed")
	}
	*now = now.Add(2 * time.Second)
	w = httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("HEAD", previewResourcePrefix+token, nil))
	if w.Code != http.StatusOK {
		t.Fatal("renewed capability expired prematurely")
	}
	r = httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(`{"path":"wsh://local/fixture.pdf"}`))
	r.Header.Set("Fixture-App", "trusted-main-frame")
	w = httptest.NewRecorder()
	p.issue(w, r)
	if w.Code != http.StatusTooManyRequests || len(p.resources) != 1 {
		t.Fatal("capability storage was not bounded")
	}
	r = httptest.NewRequest("DELETE", previewResourcePrefix+token, nil)
	r.Header.Set("Fixture-App", "trusted-main-frame")
	p.resource(httptest.NewRecorder(), r)
	w = httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusNotFound {
		t.Fatal("revoked capability still works")
	}
	token = issuePreview(t, p)
	*now = now.Add(previewResourceTTL)
	w = httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusNotFound {
		t.Fatal("expired capability still works")
	}
	issuePreview(t, p)
}

func TestPreviewCapabilityRejectsNonPDFAndAmbiguousConnections(t *testing.T) {
	p, _, _ := previewFixture()
	for _, path := range []string{"http://example.test/x.pdf", "wsh://current/x.pdf", "/x.pdf", "wsh://local"} {
		body, _ := json.Marshal(map[string]string{"path": path})
		r := httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(string(body)))
		r.Header.Set("Fixture-App", "trusted-main-frame")
		w := httptest.NewRecorder()
		p.issue(w, r)
		if w.Code == http.StatusOK {
			t.Errorf("ambiguous resource accepted: %s", path)
		}
	}
	p.stat = func(context.Context, string) (*wshrpc.FileInfo, error) {
		return &wshrpc.FileInfo{Path: "/fixture.html", MimeType: "text/html"}, nil
	}
	r := httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(`{"path":"wsh://local/fixture.html"}`))
	r.Header.Set("Fixture-App", "trusted-main-frame")
	w := httptest.NewRecorder()
	p.issue(w, r)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatal("non-PDF content accepted")
	}
}

const pageFixtureHTML = "<!doctype html><title>Fixture</title><script>document.title='ran'</script>"

// pageFixture is a capability whose file is an HTML page, and which records the MIME each stream asked for.
func pageFixture() (*previewCapabilities, *[]string) {
	mimes := []string{}
	p := newPreviewCapabilities(
		func(_ context.Context, uri string) (*wshrpc.FileInfo, error) {
			if strings.HasSuffix(uri, ".pdf") {
				return &wshrpc.FileInfo{Path: "/fixture.pdf", MimeType: "application/pdf"}, nil
			}
			return &wshrpc.FileInfo{Path: "/fixture.html", MimeType: "text/html"}, nil
		},
		func(w http.ResponseWriter, r *http.Request, path string, mime string) error {
			mimes = append(mimes, mime)
			w.Header().Set("Content-Type", mime)
			http.ServeContent(w, r, "fixture", time.Time{}, strings.NewReader(pageFixtureHTML))
			return nil
		},
		func(r *http.Request) error {
			if r.Header.Get("Fixture-App") != "trusted-main-frame" {
				return errors.New("untrusted")
			}
			return nil
		},
		func(string) error { return nil },
	)
	return p, &mimes
}

func issueKind(t *testing.T, p *previewCapabilities, path string, kind string) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"path": path, "kind": kind})
	r := httptest.NewRequest("POST", "/wave/preview-resource", strings.NewReader(string(body)))
	r.Header.Set("Fixture-App", "trusted-main-frame")
	w := httptest.NewRecorder()
	p.issue(w, r)
	var result struct{ Token string }
	_ = json.Unmarshal(w.Body.Bytes(), &result)
	return w.Code, result.Token
}

func TestPreviewCapabilityServesAMaterialPageUnderItsOwnPolicy(t *testing.T) {
	p, mimes := pageFixture()
	code, token := issueKind(t, p, "wsh://local/fixture.html", "page")
	if code != http.StatusOK || len(token) != 64 {
		t.Fatalf("page capability refused: %d", code)
	}
	w := httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusOK || w.Body.String() != pageFixtureHTML {
		t.Fatalf("page not served: %d %q", w.Code, w.Body.String())
	}
	if len(*mimes) != 1 || (*mimes)[0] != "text/html" {
		t.Fatalf("page streamed as %v", *mimes)
	}
	policy := w.Header().Get("Content-Security-Policy")
	for _, want := range []string{
		"sandbox allow-scripts;", "default-src 'none'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'",
		"worker-src 'none'", "form-action 'none'", "base-uri 'none'", "img-src data: blob:", "font-src data:",
	} {
		if !strings.Contains(policy, want) {
			t.Errorf("policy lacks %q: %s", want, policy)
		}
	}
	// The page is an opaque origin: allow-same-origin would hand it the origin of the backend, and with it every
	// request the application makes; a network source in any fetch directive would let it send what it reads.
	for _, banned := range []string{"allow-same-origin", "allow-top-navigation", "allow-popups", "allow-forms", "http:", "https:", "ws:", "wss:", " *"} {
		if strings.Contains(policy, banned) {
			t.Errorf("policy allows %q: %s", banned, policy)
		}
	}
	if w.Header().Get("Referrer-Policy") != "no-referrer" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("capability protections missing on a page")
	}
	permissions := w.Header().Get("Permissions-Policy")
	for _, feature := range []string{"camera=()", "microphone=()", "geolocation=()", "clipboard-read=()", "clipboard-write=()", "usb=()"} {
		if !strings.Contains(permissions, feature) {
			t.Errorf("permissions policy lacks %q: %s", feature, permissions)
		}
	}
}

func TestPreviewCapabilityPolicyBelongsToPagesOnly(t *testing.T) {
	p, _ := pageFixture()
	_, token := issueKind(t, p, "wsh://local/fixture.pdf", "")
	w := httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusOK || w.Header().Get("Content-Security-Policy") != "" {
		t.Fatalf("a PDF carries the page policy: %d %q", w.Code, w.Header().Get("Content-Security-Policy"))
	}
	_, token = issueKind(t, p, "wsh://local/fixture.pdf", "pdf")
	w = httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusOK || w.Header().Get("Content-Security-Policy") != "" {
		t.Fatal("an explicit PDF kind carries the page policy")
	}
}

func TestPreviewCapabilityKindMustMatchTheFile(t *testing.T) {
	p, _ := pageFixture()
	if code, _ := issueKind(t, p, "wsh://local/fixture.pdf", "page"); code != http.StatusUnsupportedMediaType {
		t.Fatalf("a PDF was minted as a page: %d", code)
	}
	if code, _ := issueKind(t, p, "wsh://local/fixture.html", "pdf"); code != http.StatusUnsupportedMediaType {
		t.Fatalf("a page was minted as a PDF: %d", code)
	}
	if code, _ := issueKind(t, p, "wsh://local/fixture.html", ""); code != http.StatusUnsupportedMediaType {
		t.Fatalf("a page was minted with no kind: %d", code)
	}
	for _, kind := range []string{"script", "HTML", "text/html", "Page", "page "} {
		if code, _ := issueKind(t, p, "wsh://local/fixture.html", kind); code != http.StatusBadRequest {
			t.Errorf("unknown kind %q accepted: %d", kind, code)
		}
	}
}

func TestPreviewCapabilityPageKeepsTheCapabilityRules(t *testing.T) {
	p, _ := pageFixture()
	p.limit = 1
	now := time.Unix(100, 0)
	p.now = func() time.Time { return now }
	_, token := issueKind(t, p, "wsh://local/fixture.html", "page")
	for _, method := range []string{http.MethodPost, http.MethodDelete} {
		w := httptest.NewRecorder()
		p.resource(w, httptest.NewRequest(method, previewResourcePrefix+token, nil))
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("a page token alone authorized %s", method)
		}
	}
	if code, _ := issueKind(t, p, "wsh://local/fixture.html", "page"); code != http.StatusTooManyRequests {
		t.Fatal("pages escaped the capability bound")
	}
	r := httptest.NewRequest("DELETE", previewResourcePrefix+token, nil)
	r.Header.Set("Fixture-App", "trusted-main-frame")
	p.resource(httptest.NewRecorder(), r)
	w := httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusNotFound {
		t.Fatal("a revoked page still loads")
	}
	_, token = issueKind(t, p, "wsh://local/fixture.html", "page")
	now = now.Add(previewResourceTTL)
	w = httptest.NewRecorder()
	p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	if w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "<script>") {
		t.Fatal("an expired page still loads")
	}
}

// servedFiles is a page capability over real files: a page of the drawer, a secret beside the materials, and the check
// the backend serves pages by.
type servedFiles struct {
	p       *previewCapabilities
	page    string
	secret  string
	streams int
	vets    int
}

func makeServedFiles(t *testing.T) *servedFiles {
	t.Helper()
	base := t.TempDir()
	data := filepath.Join(base, "data")
	drawer := filepath.Join(data, "molten", "materials")
	f := &servedFiles{
		page:   filepath.Join(drawer, "items", "m1", "v1", "page.html"),
		secret: filepath.Join(base, "work", ".env"),
	}
	for path, text := range map[string]string{f.page: pageFixtureHTML, f.secret: "TOKEN=hunter2"} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	check := materials.MakeServedCheck(filepath.Join(base, "home"), []string{data}, drawer)
	f.p = newPreviewCapabilities(
		func(context.Context, string) (*wshrpc.FileInfo, error) {
			return &wshrpc.FileInfo{Path: f.page, MimeType: "text/html"}, nil
		},
		func(w http.ResponseWriter, r *http.Request, path string, mime string) error {
			f.streams++
			content, err := os.ReadFile(f.page)
			if err != nil {
				return err
			}
			w.Header().Set("Content-Type", mime)
			http.ServeContent(w, r, "page", time.Time{}, strings.NewReader(string(content)))
			return nil
		},
		func(r *http.Request) error {
			if r.Header.Get("Fixture-App") != "trusted-main-frame" {
				return errors.New("untrusted")
			}
			return nil
		},
		func(path string) error {
			f.vets++
			return check(path)
		},
	)
	return f
}

func (f *servedFiles) replacePageWithALinkToTheSecret(t *testing.T) {
	t.Helper()
	if err := os.Remove(f.page); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(f.secret, f.page); err != nil {
		t.Skipf("symbolic links are not available here: %v", err)
	}
}

func (f *servedFiles) read(token string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f.p.resource(w, httptest.NewRequest("GET", previewResourcePrefix+token, nil))
	return w
}

func TestPreviewCapabilityServesAPageOfTheDrawerThroughTheCheck(t *testing.T) {
	f := makeServedFiles(t)
	code, token := issueKind(t, f.p, "wsh://local/page.html", "page")
	if code != http.StatusOK {
		t.Fatalf("a page of the drawer was refused: %d", code)
	}
	w := f.read(token)
	if w.Code != http.StatusOK || w.Body.String() != pageFixtureHTML || f.streams != 1 {
		t.Fatalf("page not served: %d %q streams=%d", w.Code, w.Body.String(), f.streams)
	}
	if f.vets != 2 {
		t.Fatalf("the check ran %d times, want once at the mint and once at the read", f.vets)
	}
}

func TestPreviewCapabilityRefusesAPageReplacedByALinkToASecretAfterTheMint(t *testing.T) {
	f := makeServedFiles(t)
	_, token := issueKind(t, f.p, "wsh://local/page.html", "page")
	if w := f.read(token); w.Code != http.StatusOK {
		t.Fatalf("page refused before it was replaced: %d", w.Code)
	}
	f.replacePageWithALinkToTheSecret(t)
	w := f.read(token)
	if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "hunter2") || w.Header().Get("Content-Security-Policy") != "" {
		t.Fatalf("a link to a secret was served: %d %q", w.Code, w.Body.String())
	}
	if f.streams != 1 {
		t.Fatalf("the replaced file was opened: %d streams", f.streams)
	}
}

func TestPreviewCapabilityRefusesAPageThatIsALinkToASecretAtTheMint(t *testing.T) {
	f := makeServedFiles(t)
	f.replacePageWithALinkToTheSecret(t)
	code, token := issueKind(t, f.p, "wsh://local/page.html", "page")
	if code != http.StatusForbidden || token != "" || len(f.p.resources) != 0 {
		t.Fatalf("a capability was minted for a link to a secret: %d %q", code, token)
	}
}

func TestPreviewCapabilityServesNoPageItCannotJudge(t *testing.T) {
	f := makeServedFiles(t)
	if code, _ := issueKind(t, f.p, "wsh://devbox/page.html", "page"); code == http.StatusOK {
		t.Fatal("a page of another connection was minted")
	}
	if f.vets != 0 || len(f.p.resources) != 0 {
		t.Fatalf("a page of another connection reached the check or the table: vets=%d", f.vets)
	}
	f.p.vet = nil
	if code, _ := issueKind(t, f.p, "wsh://local/page.html", "page"); code != http.StatusForbidden {
		t.Fatalf("a page was minted with no rule to judge it by: %d", code)
	}
}

func TestPreviewCapabilityKeepsPDFsOutOfThePageCheck(t *testing.T) {
	f := makeServedFiles(t)
	f.p.vet = func(string) error { return errors.New("never") }
	f.p.stat = func(context.Context, string) (*wshrpc.FileInfo, error) {
		return &wshrpc.FileInfo{Path: "/fixture.pdf", MimeType: "application/pdf"}, nil
	}
	if code, _ := issueKind(t, f.p, "wsh://local/fixture.pdf", "pdf"); code != http.StatusOK {
		t.Fatalf("a PDF went through the page check: %d", code)
	}
}
