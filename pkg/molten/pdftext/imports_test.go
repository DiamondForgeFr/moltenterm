// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	goparser "go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// FR-MAT-020 AC7: the text of a PDF is read on this computer and from the bytes given. The package reads no file, opens no
// connection and starts no process: nothing it imports can.
func TestThePDFReaderReachesNoFileNoNetworkAndStartsNoProcess(t *testing.T) {
	t.Parallel()
	forbidden := []string{"os", "os/exec", "net", "net/http", "net/rpc", "net/smtp", "io/ioutil", "plugin", "syscall", "unsafe", "reflect",
		"github.com/wavetermdev/waveterm/pkg/molten/spawns", "github.com/wavetermdev/waveterm/pkg/wshrpc", "github.com/wavetermdev/waveterm/pkg/wshutil"}
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("no source file found: %v", err)
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := goparser.ParseFile(token.NewFileSet(), file, nil, goparser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range parsed.Imports {
			path := strings.Trim(imp.Path.Value, `"`)
			if slices.Contains(forbidden, path) {
				t.Errorf("%s imports %s", file, path)
			}
		}
	}
}
