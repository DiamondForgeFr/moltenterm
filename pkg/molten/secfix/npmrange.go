// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"regexp"
	"strconv"
	"strings"
)

// Where an npm advisory's vulnerable range ends (#2748): npm audit's report gives no fixed version of its own for the
// package an advisory is about. Its range ("<2.0.0", ">=1.0.0 <1.4.2 || >=2.0.0 <2.1.1") says which versions are
// vulnerable, so the version that ends it is the lowest one that is clear. Mirrors npmFixedVersion of
// scripts/security/policy.mjs, which the scan runs on its own findings.

var (
	semverRe     = regexp.MustCompile(`^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$`)
	rangeBoundRe = regexp.MustCompile(`^(<=|>=|<|>|=)?(v?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$`)
	rangeGapRe   = regexp.MustCompile(`(<=|>=|<|>|=)\s+`)
	numericTagRe = regexp.MustCompile(`^\d+$`)
)

type semver struct {
	numbers [3]int
	tags    []string
}

func parseSemver(text string) (semver, bool) {
	match := semverRe.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return semver{}, false
	}
	var version semver
	for i := 0; i < 3; i++ {
		if match[i+1] == "" {
			continue
		}
		number, err := strconv.Atoi(match[i+1])
		if err != nil {
			return semver{}, false
		}
		version.numbers[i] = number
	}
	if match[4] != "" {
		version.tags = strings.Split(match[4], ".")
	}
	return version, true
}

func (v semver) String() string {
	text := strconv.Itoa(v.numbers[0]) + "." + strconv.Itoa(v.numbers[1]) + "." + strconv.Itoa(v.numbers[2])
	if len(v.tags) > 0 {
		text += "-" + strings.Join(v.tags, ".")
	}
	return text
}

// compare orders two versions as semver does: the numbers first, then a release over its own prereleases, then the
// prerelease tags one by one (numbers before words).
func (v semver) compare(other semver) int {
	for i := 0; i < 3; i++ {
		if v.numbers[i] != other.numbers[i] {
			if v.numbers[i] < other.numbers[i] {
				return -1
			}
			return 1
		}
	}
	if len(v.tags) == 0 || len(other.tags) == 0 {
		switch {
		case len(v.tags) == len(other.tags):
			return 0
		case len(v.tags) > 0:
			return -1
		}
		return 1
	}
	for i := 0; i < len(v.tags) || i < len(other.tags); i++ {
		if i >= len(v.tags) {
			return -1
		}
		if i >= len(other.tags) {
			return 1
		}
		a, b := v.tags[i], other.tags[i]
		if a == b {
			continue
		}
		aNumeric, bNumeric := numericTagRe.MatchString(a), numericTagRe.MatchString(b)
		switch {
		case aNumeric && bNumeric:
			x, _ := strconv.Atoi(a)
			y, _ := strconv.Atoi(b)
			if x < y {
				return -1
			}
			return 1
		case aNumeric != bNumeric:
			if aNumeric {
				return -1
			}
			return 1
		case a < b:
			return -1
		}
		return 1
	}
	return 0
}

// rangeFixedVersion is the version that ends the clause of a vulnerable range that holds the installed version. With no
// installed version (npm audit's own report names none) it is the end of the range's one clause, when it has only one. An
// inclusive end ("<=1.0.0"), no end, an installed version outside the range and a text that is no range give "".
func rangeFixedVersion(rangeText string, installed string) string {
	var version semver
	if installed != "" {
		var ok bool
		if version, ok = parseSemver(installed); !ok {
			return ""
		}
	}
	clauses := strings.Split(rangeText, "||")
	if installed == "" && len(clauses) != 1 {
		return ""
	}
	for _, clause := range clauses {
		if fixed, holds := clauseFixedVersion(clause, version, installed != ""); holds {
			return fixed
		}
	}
	return ""
}

// clauseFixedVersion reads one clause of a range ("<2.0.0", ">=1.0.0 <1.4.2"): the version that ends it, and whether the
// installed version is in it (always, when none is given). The version is "" for a clause that has no exclusive end.
func clauseFixedVersion(clause string, installed semver, known bool) (string, bool) {
	var upper *semver
	inclusive := false
	holds := true
	for _, token := range strings.Fields(rangeGapRe.ReplaceAllString(strings.TrimSpace(clause), "$1")) {
		match := rangeBoundRe.FindStringSubmatch(token)
		if match == nil {
			return "", false
		}
		limit, ok := parseSemver(match[2])
		if !ok {
			return "", false
		}
		operator := match[1]
		if operator == "" {
			operator = "="
		}
		order := installed.compare(limit)
		switch operator {
		case "<":
			holds = holds && order < 0
			if upper == nil || limit.compare(*upper) < 0 {
				bound := limit
				upper = &bound
			}
		case "<=":
			holds = holds && order <= 0
			inclusive = true
		case ">":
			holds = holds && order > 0
		case ">=":
			holds = holds && order >= 0
		default:
			holds = holds && order == 0
		}
	}
	if (known && !holds) || inclusive || upper == nil {
		return "", false
	}
	return upper.String(), true
}
