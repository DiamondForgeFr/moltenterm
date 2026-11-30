// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// The guard of the accounts' security rule (#2687, FR-ACCT-001): MoltenTerm never reads, stores, copies, types or prints a
// credential. The agent's own sign-in keeps it in its folder or in a keychain item keyed to the folder; MoltenTerm keeps a
// record of its own (a date and how the sign-in was checked) and asks the agent's own status command. This test reads the
// code of every file that handles accounts, comments aside, and fails on:
//   - a string that names a credentials file or a keychain, or a keychain tool;
//   - a call that reads a file's content or lists a folder, or starts a process, where the code has no reason to;
//   - an import of a keychain library, or of a package that starts processes, in the packages that only hold accounts.

// The files of the accounts' code: the whole of the two packages, and the files of other packages that touch an account.
func accountSources(t *testing.T) (pure []string, shared []string) {
	t.Helper()
	for _, dir := range []string{".", "../agentconfig"} {
		files, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			if !strings.HasSuffix(f, "_test.go") {
				pure = append(pure, f)
			}
		}
	}
	shared = []string{
		"../onboarding/accountsignin.go",
		"../../blockcontroller/moltenterm_accountenv.go",
		"../../wcore/moltenterm_agentaccounts.go",
		"../attention/moltenterm_agentaccounts.go",
		"../../../cmd/wsh/cmd/wshcmd-molten-agentaccounts.go",
		"../contexts/accounts.go",
	}
	if len(pure) < 15 {
		t.Fatalf("found only %d files of the accounts' packages: the scan is broken", len(pure))
	}
	return pure, shared
}

var forbiddenWords = []string{
	".credentials.json", "credentials.json", "auth.json", "find-generic-password", "keyring", "keychain", "secret-tool",
	"credentials/", "credentials\\", "oauth", "access_token", "refresh_token", "api_key=",
}

// The calls that read what a file holds, or run a program.
var forbiddenCalls = map[string]bool{
	"os.ReadFile": true, "os.Open": true, "os.OpenFile": true, "os.ReadDir": true, "ioutil.ReadFile": true, "ioutil.ReadDir": true,
	"exec.Command": true, "exec.CommandContext": true, "os.StartProcess": true, "fs.ReadFile": true, "os.DirFS": true,
}

func callName(call *ast.CallExpr) string {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return ""
	}
	pkg, ok := sel.X.(*ast.Ident)
	if !ok {
		return ""
	}
	return pkg.Name + "." + sel.Sel.Name
}

type finding struct{ file, what string }

func scan(t *testing.T, files []string, calls bool, imports bool) []finding {
	t.Helper()
	var found []finding
	fset := token.NewFileSet()
	for _, path := range files {
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if imports {
			for _, imp := range file.Imports {
				p, _ := strconv.Unquote(imp.Path.Value)
				if p == "os/exec" || strings.Contains(p, "keyring") || strings.Contains(p, "keychain") {
					found = append(found, finding{path, "imports " + p})
				}
			}
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.BasicLit:
				if x.Kind != token.STRING {
					return true
				}
				text, err := strconv.Unquote(x.Value)
				if err != nil {
					return true
				}
				if filepath.Base(path) == "credvars.go" && slices.Contains(credentialVars, text) {
					return true
				}
				lower := strings.ToLower(text)
				for _, w := range forbiddenWords {
					if strings.Contains(lower, w) {
						found = append(found, finding{path, "names " + strconv.Quote(w) + " in " + x.Value})
					}
				}
			case *ast.CallExpr:
				if calls && forbiddenCalls[callName(x)] {
					found = append(found, finding{path, "calls " + callName(x)})
				}
			}
			return true
		})
	}
	sort.Slice(found, func(i, j int) bool { return found[i].file+found[i].what < found[j].file+found[j].what })
	return found
}

func TestNoAccountCodeTouchesACredential(t *testing.T) {
	t.Parallel()
	pure, shared := accountSources(t)
	for _, f := range scan(t, pure, true, true) {
		t.Errorf("%s %s: the accounts' packages never read a credential, a keychain or a file's content, and start no process", f.file, f.what)
	}
	// The files that sit in other packages touch accounts only through the account's folder and the vendor's status
	// command: they read no file, name no credential, and start no process of their own.
	for _, f := range scan(t, shared, true, false) {
		t.Errorf("%s %s", f.file, f.what)
	}
}

// The scan sees what it must: the guard itself fails when a file names a credential or reads one.
func TestTheGuardSeesACredentialRead(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.go")
	src := "package x\nimport (\"os\"\n\"os/exec\")\nfunc f() {\n_, _ = os.ReadFile(\"/home/me/.claude/.credentials.json\")\n_ = exec.Command(\"security\", \"find-generic-password\", \"-s\", \"Claude Code-credentials\")\n}\n"
	if err := os.WriteFile(bad, []byte(src), 0o600); err != nil {
		t.Fatal(err)
	}
	found := scan(t, []string{bad}, true, true)
	var what []string
	for _, f := range found {
		what = append(what, f.what)
	}
	joined := strings.Join(what, "\n")
	for _, want := range []string{"imports os/exec", "calls os.ReadFile", "calls exec.Command", ".credentials.json", "find-generic-password"} {
		if !strings.Contains(joined, want) {
			t.Errorf("the guard did not see %q in:\n%s", want, joined)
		}
	}
}

// The variables that outrank a folder's sign-in are looked up by name, and what they hold is dropped on the spot: the one
// file that names them has no Getenv, and no other file names them.
func TestCredentialVariablesAreOnlyAskedWhetherTheyAreSet(t *testing.T) {
	t.Parallel()
	pure, shared := accountSources(t)
	for _, path := range append(pure, shared...) {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range credentialVars {
			if strings.Contains(string(data), name) && filepath.Base(path) != "credvars.go" {
				t.Errorf("%s names %s", path, name)
			}
		}
		if filepath.Base(path) == "credvars.go" && strings.Contains(string(data), "Getenv") {
			t.Errorf("%s reads a value", path)
		}
	}
}

// Nothing in the accounts' code types into a terminal: the sign-in is the vendor's command in a terminal the developer
// sees, and the developer types what it asks.
func TestNoAccountCodeTypesIntoATerminal(t *testing.T) {
	t.Parallel()
	pure, shared := accountSources(t)
	for _, path := range append(pure, shared...) {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{"SendInput", "InputData", "TypeHandoffLine", "typeIntoTerminal", "BlockInputUnion"} {
			if strings.Contains(string(data), banned) {
				t.Errorf("%s uses %s: MoltenTerm types nothing on an account's behalf", path, banned)
			}
		}
	}
}
