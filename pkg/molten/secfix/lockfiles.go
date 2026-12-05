// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"encoding/json"
	"path"
	"sort"
	"strings"
)

// The version of a package the project holds now, read from its own lockfile (FR-REV-036 AC9): an advisory lists one fixed
// version for each affected line, and the agent picks the one of the line it is on. Only the files of the trunk are read, and
// nothing is run.

// LockFile is a file of the project's trunk: its path and its content.
type LockFile struct {
	Path string
	Data []byte
}

// The lockfiles MoltenTerm reads, by file name.
const (
	LockGoMod  = "go.mod"
	LockGoSum  = "go.sum"
	LockNpmPkg = "package-lock.json"
)

// IsLockFile tells whether a path of the trunk is one MoltenTerm reads the installed versions from.
func IsLockFile(file string) bool {
	switch path.Base(file) {
	case LockGoMod, LockGoSum, LockNpmPkg:
		return true
	}
	return false
}

// maxInstalled bounds the versions shown for one package: a package that the project holds in more lines is shown by its
// first ones.
const maxInstalled = 3

// InstalledVersions are the versions of a package the lockfiles hold, once each, in the order of the files given (the
// nearest to the root first). ecosystem is the advisory's ("go", "npm"), empty when the source gave none.
func InstalledVersions(files []LockFile, ecosystem string, pkg string) []string {
	var found []string
	add := func(versions ...string) {
		for _, version := range versions {
			if version = cleanVersion(version); version != "" {
				found = unionVersionsMax(found, version, maxInstalled)
			}
		}
	}
	goPackage := ecosystem == "go" || (ecosystem == "" && strings.Contains(pkg, "."))
	npmPackage := ecosystem == "npm" || ecosystem == ""
	var sums []string
	for _, file := range files {
		switch path.Base(file.Path) {
		case LockGoMod:
			if goPackage {
				add(goModVersions(file.Data)[pkg]...)
			}
		case LockGoSum:
			if goPackage {
				sums = append(sums, goSumVersions(file.Data)[pkg]...)
			}
		case LockNpmPkg:
			if npmPackage {
				add(npmLockVersions(file.Data)[pkg]...)
			}
		}
	}
	// go.sum also lists the versions the project held before: it only answers for a module go.mod does not name.
	if len(found) == 0 {
		add(sums...)
	}
	return found
}

func unionVersionsMax(list []string, version string, limit int) []string {
	for _, existing := range list {
		if existing == version {
			return list
		}
	}
	if len(list) >= limit {
		return list
	}
	return append(list, version)
}

// goModVersions reads the modules a go.mod requires: `require path version` and the lines of a require block.
func goModVersions(data []byte) map[string][]string {
	versions := map[string][]string{}
	inBlock := false
	for _, line := range strings.Split(string(data), "\n") {
		if i := strings.Index(line, "//"); i >= 0 {
			line = line[:i]
		}
		fields := strings.Fields(line)
		switch {
		case len(fields) == 0:
		case inBlock && fields[0] == ")":
			inBlock = false
		case inBlock && len(fields) >= 2:
			versions[fields[0]] = unionVersionsMax(versions[fields[0]], fields[1], maxInstalled)
		case fields[0] == "require" && len(fields) == 2 && fields[1] == "(":
			inBlock = true
		case fields[0] == "require" && len(fields) >= 3:
			versions[fields[1]] = unionVersionsMax(versions[fields[1]], fields[2], maxInstalled)
		}
	}
	return versions
}

// goSumVersions reads the versions go.sum lists for each module, the `/go.mod` hash lines included.
func goSumVersions(data []byte) map[string][]string {
	versions := map[string][]string{}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		version := strings.TrimSuffix(fields[1], "/go.mod")
		versions[fields[0]] = unionVersionsMax(versions[fields[0]], version, maxInstalled)
	}
	return versions
}

type npmLockEntry struct {
	Version      string                  `json:"version"`
	Dependencies map[string]npmLockEntry `json:"dependencies"`
}

// npmLockVersions reads package-lock.json: `packages` (lockfile versions 2 and 3, keyed by the path of the package in
// node_modules) and `dependencies` (version 1, nested).
func npmLockVersions(data []byte) map[string][]string {
	var lock struct {
		Packages     map[string]npmLockEntry `json:"packages"`
		Dependencies map[string]npmLockEntry `json:"dependencies"`
	}
	versions := map[string][]string{}
	if json.Unmarshal(data, &lock) != nil {
		return versions
	}
	keys := make([]string, 0, len(lock.Packages))
	for key := range lock.Packages {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if i := strings.LastIndex(key, "node_modules/"); i >= 0 {
			name := key[i+len("node_modules/"):]
			versions[name] = unionVersionsMax(versions[name], lock.Packages[key].Version, maxInstalled)
		}
	}
	var walk func(deps map[string]npmLockEntry)
	walk = func(deps map[string]npmLockEntry) {
		names := make([]string, 0, len(deps))
		for name := range deps {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			versions[name] = unionVersionsMax(versions[name], deps[name].Version, maxInstalled)
			walk(deps[name].Dependencies)
		}
	}
	walk(lock.Dependencies)
	return versions
}
