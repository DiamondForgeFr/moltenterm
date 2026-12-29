// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The keywords and the about line of a material (FR-MAT-020 AC4 to AC6). An agent declares them, the developer edits the
// keywords, and the developer's edit wins: a keyword the developer removed is remembered in TagsRemoved, so the agent that
// declares the file again cannot bring it back, and a keyword the developer added stays, since a declaration only adds.

const (
	// MaxTags is how many keywords a material holds; MaxTagsRemoved how many removed ones are remembered (the oldest go).
	MaxTags        = 20
	MaxTagsRemoved = 100
	maxTagRunes    = 32
	maxAboutRunes  = 240
)

// ErrNotIndexed is a material whose file was refused for a possible secret: nothing of it is indexed (FR-MAT-020 AC8).
var ErrNotIndexed = errors.New("this material is not indexed: its file was refused because it may hold a secret")

// CleanTag is a keyword as it is kept: lower case, one word (the spaces and the signs that are not part of a word become
// a dash), at most 32 characters. "" for a text with nothing to keep, or one that holds a secret.
func CleanTag(raw string) string {
	raw = strings.TrimLeft(strings.TrimSpace(raw), "#")
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(raw) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) || r == '_' || r == '+':
			b.WriteRune(r)
			dash = false
		case r == '.' && b.Len() > 0 && !dash:
			b.WriteRune(r)
		default:
			if !dash && b.Len() > 0 {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	tag := strings.Trim(b.String(), "-.")
	if utf8.RuneCountInString(tag) > maxTagRunes {
		tag = strings.Trim(string([]rune(tag)[:maxTagRunes]), "-.")
	}
	if tag == "" || hasSecret(tag) {
		return ""
	}
	return tag
}

// CleanAbout is the about line as it is kept: one line, at most 240 characters; "" when it holds a secret.
func CleanAbout(raw string) string {
	text := strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, raw)), " ")
	if text == "" || hasSecret(text) {
		return ""
	}
	return cutRunes(text, maxAboutRunes)
}

// mergeDeclared brings what an agent declared into a material, and tells whether anything changed. The about line is the
// latest one given with `molten material add --about`; the one in a file's front matter (replace is false) fills an empty
// line only, so a declaration made on purpose is not undone by the file. The keywords are only added, never those the
// developer removed. A material refused for a secret takes nothing: it is not indexed.
func mergeDeclared(m *molten.Material, about string, tags []string, replace bool) bool {
	if !molten.MaterialIndexed(*m) {
		return false
	}
	changed := false
	if line := CleanAbout(about); line != "" && line != m.About && (replace || m.About == "") {
		m.About = line
		changed = true
	}
	for _, raw := range tags {
		tag := CleanTag(raw)
		if tag == "" || slices.Contains(m.Tags, tag) || slices.Contains(m.TagsRemoved, tag) || len(m.Tags) >= MaxTags {
			continue
		}
		m.Tags = append(m.Tags, tag)
		changed = true
	}
	return changed
}

// EditTag is the developer's edit of one keyword: it adds it (and forgets that it was removed), or removes it (and
// remembers it, so no agent brings it back). The edit does not move the material in the list.
func (s *Store) EditTag(key string, id string, tag string, remove bool) (molten.Material, error) {
	tag = CleanTag(tag)
	if tag == "" {
		return molten.Material{}, errors.New("give a keyword")
	}
	var refused error
	out, err := s.updateWith(key, id, false, func(m *molten.Material) bool {
		if !molten.MaterialIndexed(*m) {
			refused = ErrNotIndexed
			return false
		}
		if remove {
			i := slices.Index(m.Tags, tag)
			if i < 0 {
				return false
			}
			m.Tags = slices.Delete(slices.Clone(m.Tags), i, i+1)
			if len(m.Tags) == 0 {
				m.Tags = nil
			}
			if !slices.Contains(m.TagsRemoved, tag) {
				m.TagsRemoved = append(m.TagsRemoved, tag)
				if len(m.TagsRemoved) > MaxTagsRemoved {
					m.TagsRemoved = slices.Clone(m.TagsRemoved[len(m.TagsRemoved)-MaxTagsRemoved:])
				}
			}
			return true
		}
		if slices.Contains(m.Tags, tag) {
			return false
		}
		if len(m.Tags) >= MaxTags {
			refused = fmt.Errorf("a material has at most %d keywords", MaxTags)
			return false
		}
		m.Tags = append(slices.Clone(m.Tags), tag)
		if i := slices.Index(m.TagsRemoved, tag); i >= 0 {
			m.TagsRemoved = slices.Delete(slices.Clone(m.TagsRemoved), i, i+1)
			if len(m.TagsRemoved) == 0 {
				m.TagsRemoved = nil
			}
		}
		return true
	})
	if err != nil {
		return molten.Material{}, err
	}
	if refused != nil {
		return molten.Material{}, refused
	}
	return out, nil
}
