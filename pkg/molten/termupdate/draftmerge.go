// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import "slices"

// How two versions of a draft are joined (#3197). The developer writes in two places, the agent's prompt and the message
// field, and both may have changed since they last held the same text. What is compared is words, blanks, line breaks and
// images, never characters, so that no word is made of two halves.

// draftChange: to takes the place of the base's tokens from..until.
type draftChange struct {
	from, until int
	to          []draftToken
}

// maxDraftEdits bounds the search for the words two texts share. Two texts that differ by more are one change.
const maxDraftEdits = 1000

// changesOf is what turns base into side, in the order of base. Two changes never touch.
func changesOf(base []draftToken, side []draftToken) []draftChange {
	head := 0
	for head < len(base) && head < len(side) && base[head].same(side[head]) {
		head++
	}
	tail := 0
	for tail < len(base)-head && tail < len(side)-head && base[len(base)-1-tail].same(side[len(side)-1-tail]) {
		tail++
	}
	b, s := base[head:len(base)-tail], side[head:len(side)-tail]
	if len(b) == 0 && len(s) == 0 {
		return nil
	}
	pairs, ok := sharedWords(b, s)
	if !ok {
		return []draftChange{{from: head, until: head + len(b), to: s}}
	}
	var out []draftChange
	i, j := 0, 0
	for _, p := range append(pairs, [2]int{len(b), len(s)}) {
		from, until, to := i, p[0], s[j:p[1]]
		for from < until && len(to) > 0 && b[from].same(to[0]) {
			from, to = from+1, to[1:]
		}
		for from < until && len(to) > 0 && b[until-1].same(to[len(to)-1]) {
			until, to = until-1, to[:len(to)-1]
		}
		if until > from || len(to) > 0 {
			out = append(out, draftChange{from: head + from, until: head + until, to: to})
		}
		i, j = p[0]+1, p[1]+1
	}
	return out
}

// sharedWords pairs the words and the images that b and s share. A blank is no reason to pair anything: two texts that share
// only blanks would be taken for versions of one another, word for word.
func sharedWords(b []draftToken, s []draftToken) ([][2]int, bool) {
	words := func(tokens []draftToken) ([]draftToken, []int) {
		var out []draftToken
		var at []int
		for i, t := range tokens {
			if !t.blank() {
				out, at = append(out, t), append(at, i)
			}
		}
		return out, at
	}
	bw, bAt := words(b)
	sw, sAt := words(s)
	pairs, ok := sharedTokens(bw, sw)
	for i, p := range pairs {
		pairs[i] = [2]int{bAt[p[0]], sAt[p[1]]}
	}
	return pairs, ok
}

// sharedTokens pairs the tokens that b and s share, in order, by the shortest edit script (Myers); false when they differ by
// more than maxDraftEdits.
func sharedTokens(b []draftToken, s []draftToken) ([][2]int, bool) {
	most := min(len(b)+len(s), maxDraftEdits)
	// far[most+k] is how far in b the best path on the diagonal k goes; steps[d] is what it was before the step d, for the
	// diagonals 1-d to d-1.
	far := make([]int, 2*most+2)
	steps := [][]int{nil}
	for d := 0; d <= most; d++ {
		if d > 0 {
			steps = append(steps, slices.Clone(far[most-d+1:most+d]))
		}
		for k := -d; k <= d; k += 2 {
			x := 0
			switch {
			case d == 0:
			case k == -d || (k != d && far[most+k-1] < far[most+k+1]):
				x = far[most+k+1]
			default:
				x = far[most+k-1] + 1
			}
			for x < len(b) && x-k < len(s) && b[x].same(s[x-k]) {
				x++
			}
			far[most+k] = x
			if x >= len(b) && x-k >= len(s) {
				return pathOf(steps, len(b), len(s)), true
			}
		}
	}
	return nil, false
}

// pathOf walks the search back from the end of both texts and gives the pairs it went through.
func pathOf(steps [][]int, x int, y int) [][2]int {
	var out [][2]int
	pair := func(untilX int, untilY int) {
		for x > untilX && y > untilY {
			x, y = x-1, y-1
			out = append(out, [2]int{x, y})
		}
	}
	for d := len(steps) - 1; d > 0; d-- {
		far := func(k int) int { return steps[d][k+d-1] }
		k := x - y
		before := k - 1
		if k == -d || (k != d && far(k-1) < far(k+1)) {
			before = k + 1
		}
		fromX := far(before)
		pair(fromX, fromX-before)
		x, y = fromX, fromX-before
	}
	pair(0, 0)
	slices.Reverse(out)
	return out
}

// draftRegion is a place of the base that one side changed, or both.
type draftRegion struct {
	from, until   int
	first, second []draftChange
}

// nearWords: two changes of one side with fewer words than this between them go together: two versions of a sentence are read
// one after the other, never word by word.
const nearWords = 4

func gathered(base []draftToken, changes []draftChange, first bool) []draftRegion {
	var words, blanks []draftRegion
	for _, c := range changes {
		if wordsIn(base[c.from:c.until])+wordsIn(c.to) == 0 {
			blanks = append(blanks, alone([]draftChange{c}, first)...)
			continue
		}
		if len(words) == 0 || wordsIn(base[words[len(words)-1].until:c.from]) >= nearWords {
			words = append(words, draftRegion{from: c.from})
		}
		last := &words[len(words)-1]
		last.until = c.until
		if first {
			last.first = append(last.first, c)
		} else {
			last.second = append(last.second, c)
		}
	}
	return append(words, blanks...)
}

func wordsIn(tokens []draftToken) int {
	n := 0
	for _, t := range tokens {
		if !t.blank() {
			n++
		}
	}
	return n
}

// regionsOf joins the regions of both sides that meet: they share a word of the base, or both are the same place between two
// words. Two that only touch stay apart, one after the other.
func regionsOf(first []draftRegion, second []draftRegion) []draftRegion {
	all := append(slices.Clone(first), second...)
	slices.SortStableFunc(all, func(a, b draftRegion) int {
		if a.from != b.from {
			return a.from - b.from
		}
		return a.until - b.until
	})
	var out []draftRegion
	for _, r := range all {
		if len(out) > 0 {
			last := &out[len(out)-1]
			if r.from < last.until || (r.from == last.from && r.until == last.until) {
				last.until = max(last.until, r.until)
				last.first, last.second = append(last.first, r.first...), append(last.second, r.second...)
				continue
			}
		}
		out = append(out, r)
	}
	inOrder := func(a, b draftChange) int { return a.from - b.from }
	for i := range out {
		slices.SortStableFunc(out[i].first, inOrder)
		slices.SortStableFunc(out[i].second, inOrder)
	}
	return out
}

// mergeDrafts joins two versions of base. A side that changed nothing leaves the other one's text exactly. Nothing that either
// side wrote is lost: where both wrote, both versions are there, first's before second's, on lines of their own.
func mergeDrafts(base draftText, first draftText, second draftText) draftText {
	switch {
	case first.same(base):
		return second
	case second.same(base), first.same(second):
		return first
	}
	b := tokensOf(base)
	var out []draftToken
	at := 0
	for _, r := range regionsOf(gathered(b, changesOf(b, tokensOf(first)), true), gathered(b, changesOf(b, tokensOf(second)), false)) {
		out = append(out, b[at:r.from]...)
		out = append(out, mergeRegion(b, r)...)
		at = r.until
	}
	return textOf(spaced(asOften(append(out, b[at:]...), first, second)))
}

// spaced: a word never follows a word in a text, nor a blank a blank. Where a merge puts two side by side, the words stay two
// and the blanks become one.
func spaced(tokens []draftToken) []draftToken {
	var out []draftToken
	for _, t := range tokens {
		if len(out) == 0 || t.image != nil || t.text == "\n" {
			out = append(out, t)
			continue
		}
		last := &out[len(out)-1]
		switch {
		case last.image != nil || last.text == "\n" || last.blank() != t.blank():
			out = append(out, t)
		case !t.blank():
			out = append(out, draftToken{text: " "}, t)
		case len(t.text) > len(last.text):
			last.text = t.text
		}
	}
	return out
}

// mergeRegion joins what both sides did in one place. Their changes are made one by one. Only from the first to the last words
// over which both sides wrote something else are the two versions there whole, one after the other, to be read.
func mergeRegion(base []draftToken, r draftRegion) []draftToken {
	if len(r.first) == 0 || len(r.second) == 0 {
		return versionOf(base, r, append(r.first, r.second...))
	}
	if slices.EqualFunc(versionOf(base, r, r.first), versionOf(base, r, r.second), draftToken.same) {
		return versionOf(base, r, r.first)
	}
	var places []draftRegion
	parted := -1
	for _, p := range regionsOf(alone(r.first, true), alone(r.second, false)) {
		places = append(places, p)
		if !writes(p.first) || !writes(p.second) || !bothErased(base, p) {
			continue
		}
		if parted < 0 {
			parted = len(places) - 1
			continue
		}
		whole := &places[parted]
		for _, next := range places[parted+1:] {
			whole.until = max(whole.until, next.until)
			whole.first, whole.second = append(whole.first, next.first...), append(whole.second, next.second...)
		}
		places = places[:parted+1]
	}
	var out []draftToken
	at := r.from
	for _, p := range places {
		out = append(out, base[at:p.from]...)
		if writes(p.first) && writes(p.second) {
			out = append(out, bothVersions(base, p)...)
		} else if writes(p.second) {
			out = append(out, keptBy(base, p, p.second, p.first)...)
		} else {
			out = append(out, keptBy(base, p, p.first, p.second)...)
		}
		at = p.until
	}
	return append(out, base[at:r.until]...)
}

func alone(changes []draftChange, first bool) []draftRegion {
	var out []draftRegion
	for _, c := range changes {
		r := draftRegion{from: c.from, until: c.until, first: []draftChange{c}}
		if !first {
			r.first, r.second = nil, r.first
		}
		out = append(out, r)
	}
	return out
}

func bothVersions(base []draftToken, r draftRegion) []draftToken {
	first, second := keptBy(base, r, r.first, r.second), keptBy(base, r, r.second, r.first)
	if slices.EqualFunc(first, second, draftToken.same) {
		return first
	}
	if last := len(first) - 1; last >= 0 && first[last].text != "\n" {
		first = append(first, draftToken{text: "\n"})
	}
	return append(first, second...)
}

func versionOf(base []draftToken, r draftRegion, changes []draftChange) []draftToken {
	var out []draftToken
	at := r.from
	for _, c := range changes {
		out = append(out, base[at:c.from]...)
		out = append(out, c.to...)
		at = c.until
	}
	return append(out, base[at:r.until]...)
}

func writes(changes []draftChange) bool {
	return slices.ContainsFunc(changes, func(c draftChange) bool { return wordsIn(c.to) > 0 })
}

// erasedBy is the tokens of the base that the changes took out.
func erasedBy(changes []draftChange) map[int]bool {
	erased := map[int]bool{}
	for _, c := range changes {
		for i := c.from; i < c.until; i++ {
			erased[i] = true
		}
	}
	return erased
}

// bothErased: a word of the base is gone from both sides.
func bothErased(base []draftToken, r draftRegion) bool {
	first, second := erasedBy(r.first), erasedBy(r.second)
	for i := range first {
		if second[i] && !base[i].blank() {
			return true
		}
	}
	return false
}

// keptBy is the version of writer without what eraser deleted of the base.
func keptBy(base []draftToken, r draftRegion, writer []draftChange, eraser []draftChange) []draftToken {
	erased := erasedBy(eraser)
	var out []draftToken
	at := r.from
	keep := func(until int) {
		for ; at < until; at++ {
			if !erased[at] {
				out = append(out, base[at])
			}
		}
	}
	for _, c := range writer {
		keep(c.from)
		out = append(out, c.to...)
		at = c.until
	}
	keep(r.until)
	return out
}

// splitText parts the text a. shared: the words that b holds too, in the same order, and the images b holds wherever they are;
// it is a base of both from which neither deleted anything. rest: what only a holds. An image is told from every other one, so
// it is no reason to pair one word rather than another.
func splitText(a draftText, b draftText) (shared draftText, rest draftText) {
	words := func(d draftText) []draftToken {
		return slices.DeleteFunc(tokensOf(d), func(t draftToken) bool { return t.image != nil })
	}
	onlyA := erasedBy(changesOf(words(a), words(b)))
	var both, one []draftToken
	at := 0
	for _, t := range tokensOf(a) {
		only := onlyA[at]
		if t.image != nil {
			only = !b.holds(*t.image)
		} else {
			at++
		}
		if only {
			one = append(one, t)
		} else {
			both = append(both, t)
		}
	}
	return textOf(spaced(both)), textOf(spaced(one))
}
