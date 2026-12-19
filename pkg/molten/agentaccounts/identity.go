// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The identity of an account (FR-ACCT-015, #2906): a colour of the account palette, a label of 1 to 3 characters and an
// optional icon that replaces the label. It stays in the setting agent:accounts, on this computer, like the name. The
// window draws it as the account tag. must match frontend/moltenterm-shell/settings/agent-accounts-model.ts
const (
	// PaletteSize is how many colours the account palette holds: --mt-acct-1 to --mt-acct-8 in tokens.css. A colour is
	// stored as its number, "1" to "8"; no other value is a colour.
	PaletteSize   = 8
	MinLabelRunes = 1
	MaxLabelRunes = 3
)

// Icons are the icons an account may take in place of its label, in the order the editor lists them.
var Icons = []string{"briefcase", "house", "user", "building", "flask", "graduation", "heart", "star"}

// Colors are the keys of the account palette.
func Colors() []string {
	rtn := make([]string, PaletteSize)
	for i := range rtn {
		rtn[i] = fmt.Sprintf("%d", i+1)
	}
	return rtn
}

func ValidColor(color string) bool {
	return slices.Contains(Colors(), color)
}

func ValidIcon(icon string) bool {
	return slices.Contains(Icons, icon)
}

// CleanLabel is a label of 1 to 3 characters with no control character, its spaces trimmed and its case kept.
func CleanLabel(label string) (string, error) {
	label = strings.TrimSpace(label)
	n := utf8.RuneCountInString(label)
	if n < MinLabelRunes || n > MaxLabelRunes {
		return "", fmt.Errorf("an account label has %d to %d characters", MinLabelRunes, MaxLabelRunes)
	}
	for _, r := range label {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("an account label has no control character")
		}
	}
	return label, nil
}

// DefaultLabel is the first letter of the account's name, upper-cased.
func DefaultLabel(name string) string {
	name = strings.TrimSpace(name)
	r, size := utf8.DecodeRuneInString(name)
	if size == 0 || r == utf8.RuneError {
		return "?"
	}
	return string(unicode.ToUpper(r))
}

// DefaultColor is the first colour of the palette that no other account of the same agent uses; when all of them are
// used, the least used one, first in palette order. used holds the colour of each of the agent's other accounts.
func DefaultColor(used []string) string {
	counts := map[string]int{}
	for _, c := range used {
		counts[c]++
	}
	best := ""
	for _, c := range Colors() {
		if counts[c] == 0 {
			return c
		}
		if best == "" || counts[c] < counts[best] {
			best = c
		}
	}
	return best
}

// ResolveIdentities gives each account its effective identity, per agent and in the order of the list: what the entry
// holds when it is a colour of the palette, a label of 1 to 3 characters and an icon of the list, else the default (the
// first colour no other account of the agent uses, the first letter of the name). An entry made before accounts had an
// identity, or edited by hand with a value that is none, reads as its default; the file is not rewritten.
func ResolveIdentities(accounts []Account) []Account {
	rtn := slices.Clone(accounts)
	used := map[string][]string{}
	for i := range rtn {
		a := &rtn[i]
		if !ValidColor(a.Color) {
			a.Color = ""
		} else {
			used[a.Agent] = append(used[a.Agent], a.Color)
		}
		if label, err := CleanLabel(a.Label); err != nil {
			a.Label = DefaultLabel(a.Name)
		} else {
			a.Label = label
		}
		if !ValidIcon(a.Icon) {
			a.Icon = ""
		}
	}
	for i := range rtn {
		a := &rtn[i]
		if a.Color != "" {
			continue
		}
		a.Color = DefaultColor(used[a.Agent])
		used[a.Agent] = append(used[a.Agent], a.Color)
	}
	return rtn
}

// MaterializeIdentities writes the effective identity into the entries of one agent that lack a colour or a label, so a
// colour that was given by default stays with its account when another account is added or removed. Only the entries
// that are used are touched: the ones that are not stay as the developer wrote them.
func MaterializeIdentities(entries []Account, env Env, agent string) []Account {
	valid, _ := Validate(entries, env)
	resolved := map[string]Account{}
	for _, a := range ResolveIdentities(valid) {
		resolved[a.Id] = a
	}
	rtn := slices.Clone(entries)
	for i := range rtn {
		a := &rtn[i]
		r, ok := resolved[a.Id]
		if a.Agent != agent || !ok {
			continue
		}
		if !ValidColor(a.Color) {
			a.Color = r.Color
		}
		if _, err := CleanLabel(a.Label); err != nil {
			a.Label = r.Label
		}
	}
	return rtn
}
