// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package convimage

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// FR-CONV-003 (#3070), AC-8: no path, name or content of an image or a message goes to a log or an event. The files that
// handle them import no logger and no event bus, and print nothing: what they know leaves only in the result a caller asked
// for, which the window shows and no log keeps.
var imageHandlingFiles = []string{
	"convimage.go",
	"../termupdate/conversationimages.go",
	"../termupdate/conversationattach.go",
	"../termupdate/placeholders.go",
	"../companion/imagemax.go",
	"../agenttoolkit/commands.go",
	"../filesearch/conversation.go",
}

var forbiddenImports = []string{"log", "log/slog", "github.com/wavetermdev/waveterm/pkg/wps", "github.com/wavetermdev/waveterm/pkg/panichandler"}

func TestTheImageCodeNeverLogsOrPublishes(t *testing.T) {
	t.Parallel()
	for _, file := range imageHandlingFiles {
		fset := token.NewFileSet()
		parsed, err := parser.ParseFile(fset, filepath.FromSlash(file), nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		for _, imp := range parsed.Imports {
			path := strings.Trim(imp.Path.Value, `"`)
			for _, bad := range forbiddenImports {
				if path == bad {
					t.Errorf("%s imports %s", file, path)
				}
			}
		}
		ast.Inspect(parsed, func(n ast.Node) bool {
			sel, ok := n.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			pkg, ok := sel.X.(*ast.Ident)
			if !ok {
				return true
			}
			switch {
			case pkg.Name == "fmt" && (sel.Sel.Name == "Print" || sel.Sel.Name == "Printf" || sel.Sel.Name == "Println" || strings.HasPrefix(sel.Sel.Name, "Fprint")):
				t.Errorf("%s: fmt.%s at %v", file, sel.Sel.Name, fset.Position(sel.Pos()))
			case pkg.Name == "os" && (sel.Sel.Name == "Stderr" || sel.Sel.Name == "Stdout"):
				t.Errorf("%s: os.%s at %v", file, sel.Sel.Name, fset.Position(sel.Pos()))
			}
			return true
		})
	}
}
