// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type localFilePad struct {
	Text  string `json:"text"`
	Times int    `json:"times"`
}

type localFileRow struct {
	Why     string        `json:"why"`
	Address string        `json:"address"`
	Path    string        `json:"path"`
	Url     string        `json:"url"`
	Trimmed bool          `json:"trimmed"`
	Pad     *localFilePad `json:"pad"`
}

type localFileCases struct {
	Accepted []localFileRow `json:"accepted"`
	Refused  []localFileRow `json:"refused"`
}

func (r localFileRow) padded(text string) string {
	if r.Pad == nil {
		return text
	}
	return text + strings.Repeat(r.Pad.Text, r.Pad.Times)
}

// The addresses the panel's localFileOf (frontend/moltenterm-shell/browser/local-page.ts) reads too: the file is the one
// source of what both accept and refuse, so the window and wavesrv never read an address two ways.
func readLocalFileCases(t *testing.T) localFileCases {
	t.Helper()
	data, err := os.ReadFile("testdata/localfile-cases.json")
	if err != nil {
		t.Fatalf("the shared cases: %v", err)
	}
	var cases localFileCases
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatalf("the shared cases: %v", err)
	}
	if len(cases.Accepted) < 15 || len(cases.Refused) < 50 {
		t.Fatalf("the shared cases are cut: %d accepted, %d refused", len(cases.Accepted), len(cases.Refused))
	}
	return cases
}

func TestLocalFileReadsAFileOfThisComputer(t *testing.T) {
	t.Parallel()
	for _, c := range readLocalFileCases(t).Accepted {
		address := c.padded(c.Address)
		got, ok := LocalFile(address)
		if !ok {
			t.Errorf("%s: %q was refused", c.Why, address)
			continue
		}
		if got.Url != c.padded(c.Url) || got.Path != c.padded(c.Path) || got.Trimmed != c.Trimmed {
			t.Errorf("%s: %q gave %+v, want url %q path %q trimmed %v", c.Why, address, got, c.padded(c.Url), c.padded(c.Path), c.Trimmed)
		}
	}
}

// Each refusal is a way to make this computer reach what the developer did not open: another computer, a path that is not
// the one written, a spelling a parser reads differently from the text, or text that hides what it says.
func TestLocalFileRefuses(t *testing.T) {
	t.Parallel()
	for _, c := range readLocalFileCases(t).Refused {
		address := c.padded(c.Address)
		if got, ok := LocalFile(address); ok {
			t.Errorf("%s: %q was read as %+v", c.Why, address, got)
		}
	}
}

// A refusal is a refusal at its own cost: the limit is in bytes, whatever the characters are.
func TestLocalFileLimitIsInBytes(t *testing.T) {
	t.Parallel()
	if _, ok := LocalFile("file:///" + strings.Repeat("a", localFileMaxAddress-len("file:///"))); !ok {
		t.Errorf("an address of %d bytes was refused", localFileMaxAddress)
	}
	if _, ok := LocalFile("file:///" + strings.Repeat("a", localFileMaxAddress-len("file:///")+1)); ok {
		t.Errorf("an address of %d bytes was read", localFileMaxAddress+1)
	}
	if _, ok := LocalFile("file:///" + strings.Repeat("\u00e9", 1100)); ok {
		t.Error("1100 two-byte letters were read: they are 2200 bytes")
	}
}

// What an agent is given has no query and no fragment: the fragment may hold a token, and the page never needed either.
func TestLocalFileGivesNoQueryAndNoFragment(t *testing.T) {
	t.Parallel()
	got, ok := LocalFile("file:///home/dev/report.html?access_token=SECRET#id_token=SECRET2")
	if !ok {
		t.Fatal("refused")
	}
	if strings.Contains(got.Url+got.Path, "SECRET") || strings.ContainsAny(got.Url, "?#") || !got.Trimmed {
		t.Errorf("%+v", got)
	}
}

func TestLocalAddressNameIsTheLastNameOfThePath(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"file:///home/dev/report.html":  "report.html",
		"file:///home/dev/folder/":      "folder",
		"file:///home/dev/my%20doc.pdf": "my doc.pdf",
		"file:///":                      "",
		"file:///C:/Users/dev/a.svg":    "a.svg",
	}
	for raw, want := range cases {
		got, ok := LocalFile(raw)
		if !ok {
			t.Errorf("%q: refused", raw)
			continue
		}
		if got.Name() != want {
			t.Errorf("%q: name %q, want %q", raw, got.Name(), want)
		}
	}
}
