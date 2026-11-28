// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"reflect"
	"testing"
)

const testGoMod = `module example.com/app

go 1.26

require golang.org/x/net v0.40.0 // indirect

require (
	golang.org/x/crypto v0.58.0
	github.com/other/lib v1.2.3 // indirect
)
`

const testGoSum = `golang.org/x/crypto v0.50.0 h1:aaa=
golang.org/x/crypto v0.50.0/go.mod h1:bbb=
golang.org/x/crypto v0.58.0 h1:ccc=
example.com/only/in-sum v1.9.0/go.mod h1:ddd=
example.com/only/in-sum v1.8.0 h1:eee=
`

const testNpmLockV3 = `{"lockfileVersion":3,"packages":{
	"":{"name":"app"},
	"node_modules/left-pad":{"version":"1.3.0"},
	"node_modules/foo/node_modules/left-pad":{"version":"0.9.1"},
	"node_modules/@scope/pkg":{"version":"4.5.6"}}}`

const testNpmLockV1 = `{"lockfileVersion":1,"dependencies":{"left-pad":{"version":"1.0.0","dependencies":{"nested":{"version":"2.2.2"}}}}}`

func TestInstalledVersionsReadTheTrunksLockfiles(t *testing.T) {
	t.Parallel()
	files := []LockFile{{Path: "go.mod", Data: []byte(testGoMod)}, {Path: "go.sum", Data: []byte(testGoSum)},
		{Path: "web/package-lock.json", Data: []byte(testNpmLockV3)}}
	cases := []struct {
		ecosystem, pkg string
		want           []string
	}{
		{"go", "golang.org/x/crypto", []string{"0.58.0"}},
		{"go", "golang.org/x/net", []string{"0.40.0"}},
		{"go", "github.com/other/lib", []string{"1.2.3"}},
		// go.sum answers only for a module go.mod does not name, and lists the versions held before as well.
		{"go", "example.com/only/in-sum", []string{"1.9.0", "1.8.0"}},
		{"npm", "left-pad", []string{"0.9.1", "1.3.0"}},
		{"npm", "@scope/pkg", []string{"4.5.6"}},
		{"npm", "not-there", nil},
		{"go", "left-pad", nil},
	}
	for _, c := range cases {
		if got := InstalledVersions(files, c.ecosystem, c.pkg); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s %s = %v, want %v", c.ecosystem, c.pkg, got, c.want)
		}
	}
	v1 := []LockFile{{Path: "package-lock.json", Data: []byte(testNpmLockV1)}}
	if got := InstalledVersions(v1, "npm", "nested"); !reflect.DeepEqual(got, []string{"2.2.2"}) {
		t.Errorf("a version 1 lockfile nests its dependencies: %v", got)
	}
	if got := InstalledVersions([]LockFile{{Path: "package-lock.json", Data: []byte("not json")}}, "npm", "left-pad"); got != nil {
		t.Errorf("an unreadable lockfile says nothing: %v", got)
	}
}

func TestIsLockFile(t *testing.T) {
	t.Parallel()
	for file, want := range map[string]bool{"go.mod": true, "svc/go.sum": true, "web/package-lock.json": true, "package.json": false, "yarn.lock": false} {
		if got := IsLockFile(file); got != want {
			t.Errorf("IsLockFile(%q) = %v", file, got)
		}
	}
}
