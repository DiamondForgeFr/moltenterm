// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobcontroller

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

func TestTheStartedSignalIsGivenOnceAndStaysGiven(t *testing.T) {
	t.Parallel()
	s := makeStartedSignal()
	if s.given() {
		t.Fatal("the signal is given before anything gave it")
	}
	s.give()
	s.give()
	if !s.given() {
		t.Error("the signal is not given after it was")
	}
}

// The signal means the listeners are in: it is the last thing InitJobController does, so that a subscription added after it
// cannot be missed by a surface that waited for it (Brokk's sweep, #3108).
func TestInitJobControllerGivesTheStartedSignalLast(t *testing.T) {
	t.Parallel()
	file, err := parser.ParseFile(token.NewFileSet(), "jobcontroller.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var body *ast.BlockStmt
	for _, decl := range file.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Recv == nil && fn.Name.Name == "InitJobController" {
			body = fn.Body
		}
	}
	if body == nil || len(body.List) == 0 {
		t.Fatal("InitJobController is not found")
	}
	last, ok := body.List[len(body.List)-1].(*ast.ExprStmt)
	if !ok {
		t.Fatalf("the last statement of InitJobController is %T, want the call that gives the started signal", body.List[len(body.List)-1])
	}
	call, ok := last.X.(*ast.CallExpr)
	if !ok {
		t.Fatalf("the last statement of InitJobController is not a call")
	}
	selector, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || selector.Sel.Name != "give" {
		t.Fatalf("the last statement of InitJobController is %v, want started.give()", call.Fun)
	}
	if ident, ok := selector.X.(*ast.Ident); !ok || ident.Name != "started" {
		t.Errorf("the signal given is %v, want the package's own started", selector.X)
	}
}
