// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// The text of a terminal's draft (#3197), in the one form that the agent's prompt, the message field and wavesrv share: words,
// and a mark in the place of each image.

// DraftImage is an image of a draft. Id: the copy MoltenTerm keeps of it (convimage), "" for one that only the agent's prompt
// holds, which N names ("[Image #N]"). Gone: that prompt does not hold it any more, and nothing can bring it back. The rest is
// what the window that added it says of it, for the other ones.
type DraftImage struct {
	Id     string `json:"id,omitempty"`
	N      int    `json:"n,omitempty"`
	Gone   bool   `json:"gone,omitempty"`
	Mime   string `json:"mime,omitempty"`
	Bytes  int    `json:"bytes,omitempty"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
	Name   string `json:"name,omitempty"`
	Page   string `json:"page,omitempty"`
	// Refused: why the agent did not take it (InputReasonImage*). Only what a window is shown has it (draftState.Refused).
	Refused string `json:"refused,omitempty"`
}

// key tells an image from another. The number of one that is gone may be another image's since.
func (i DraftImage) key() string {
	switch {
	case i.Id != "":
		return i.Id
	case i.Gone:
		return "gone#" + strconv.Itoa(i.N)
	}
	return "#" + strconv.Itoa(i.N)
}

func (i DraftImage) inPromptOnly() bool {
	return i.Id == "" && !i.Gone
}

func sameImage(a DraftImage, b DraftImage) bool {
	return a.key() == b.key()
}

// draftText is a text with its images: one imageMark in Text for each of Images, in their order.
type draftText struct {
	Text   string       `json:"text,omitempty"`
	Images []DraftImage `json:"images,omitempty"`
}

// makeDraftText makes Text and Images agree, whatever a window or a file said: a mark with no image goes, and so does an image
// with no mark. A text may name an image more than once, as a person may in the prompt.
func makeDraftText(text string, images []DraftImage) draftText {
	return textOf(tokensOf(draftText{Text: strings.ToValidUTF8(text, ""), Images: slices.Clone(images)}))
}

func (d draftText) empty() bool {
	return len(d.Images) == 0 && strings.TrimSpace(d.Text) == ""
}

func (d draftText) same(o draftText) bool {
	return d.Text == o.Text && slices.EqualFunc(d.Images, o.Images, sameImage)
}

// alike: the same words in the same order and the same images, wherever these are. A message MoltenTerm types has its images
// before its words.
func (d draftText) alike(o draftText) bool {
	return slices.Equal(d.words(), o.words()) && len(d.Images) == len(o.Images) && d.holdsAll(o.Images) && o.holdsAll(d.Images)
}

// goesOn: all of o is in d, and its words come first. Somebody who types after a text may go on with its last word.
func (d draftText) goesOn(o draftText) bool {
	words, first := d.words(), o.words()
	last := len(first) - 1
	if last < 0 {
		return d.holdsAll(o.Images)
	}
	return len(words) > last && slices.Equal(words[:last], first[:last]) && strings.HasPrefix(words[last], first[last]) && d.holdsAll(o.Images)
}

func (d draftText) words() []string {
	return strings.Fields(strings.ReplaceAll(d.Text, imageMark, " "))
}

func (d draftText) holdsAll(images []DraftImage) bool {
	return !slices.ContainsFunc(images, func(i DraftImage) bool { return !d.holds(i) })
}

// without takes out the images drop names, each with the blank that follows it where one is left before it.
func (d draftText) without(drop func(DraftImage) bool) draftText {
	var out []draftToken
	dropped := false
	for _, t := range tokensOf(d) {
		if t.image != nil && drop(*t.image) {
			dropped = true
			continue
		}
		apart := len(out) == 0 || out[len(out)-1].blank()
		if dropped && apart && t.blank() && t.text != "\n" {
			continue
		}
		dropped = false
		out = append(out, t)
	}
	return textOf(out)
}

func (d draftText) holds(image DraftImage) bool {
	return slices.ContainsFunc(d.Images, func(i DraftImage) bool { return sameImage(i, image) })
}

// shellPrefix opens the agent's shell mode, and is no character of the prompt then.
const shellPrefix = "!"

// promptImage is the mark of an image in the prompt, as the agent writes it. One of another form stays a word of the text.
var promptImage = regexp.MustCompile(`\[Image #([1-9]\d{0,6})\]`)

// fromPrompt reads the text of the agent's prompt, as a window's text is read (plainText). known: the images of the prompt whose
// numbers are known. pasted: what MoltenTerm pasted for an image, which is nobody's text when the agent did not take it.
func fromPrompt(raw string, shell bool, known []DraftImage, pasted []string) draftText {
	text := strings.ReplaceAll(plainText(raw), imageMark, "")
	for _, p := range pasted {
		// What was typed on both sides of it is no one word.
		text = strings.ReplaceAll(strings.ReplaceAll(text, " "+p, " "), p, " ")
	}
	var images []DraftImage
	text = promptImage.ReplaceAllStringFunc(text, func(mark string) string {
		n, _ := strconv.Atoi(promptImage.FindStringSubmatch(mark)[1])
		image := DraftImage{N: n}
		if at := slices.IndexFunc(known, func(i DraftImage) bool { return i.N == n && !i.Gone }); at >= 0 {
			image = known[at]
		}
		images = append(images, image)
		return imageMark
	})
	if shell && text != "" {
		text = shellPrefix + text
	}
	return makeDraftText(text, images)
}

// toPrompt is d as the agent's prompt holds it. held: the images of the prompt, with their numbers; one that is not there
// leaves no mark.
func toPrompt(d draftText, held []DraftImage) string {
	var b strings.Builder
	for _, t := range tokensOf(d) {
		if t.image == nil {
			b.WriteString(t.text)
			continue
		}
		if i := slices.IndexFunc(held, func(h DraftImage) bool { return sameImage(h, *t.image) }); i >= 0 {
			b.WriteString("[Image #" + strconv.Itoa(held[i].N) + "]")
		}
	}
	return b.String()
}

// draftToken is a word, a run of blanks, a line break or an image.
type draftToken struct {
	text  string
	image *DraftImage
}

func (t draftToken) same(o draftToken) bool {
	if t.image != nil && o.image != nil {
		return sameImage(*t.image, *o.image)
	}
	return t.image == nil && o.image == nil && t.text == o.text
}

func (t draftToken) blank() bool {
	return t.image == nil && strings.TrimSpace(t.text) == ""
}

// tokensOf reads a text. A mark with no image left is nothing.
func tokensOf(d draftText) []draftToken {
	const (
		word = iota
		blank
		alone
	)
	kindOf := func(r rune) int {
		switch {
		case r == '\n' || string(r) == imageMark:
			return alone
		case unicode.IsSpace(r):
			return blank
		}
		return word
	}
	var out []draftToken
	images := d.Images
	add := func(text string) {
		switch {
		case text != imageMark:
			out = append(out, draftToken{text: text})
		case len(images) > 0:
			out, images = append(out, draftToken{text: text, image: &images[0]}), images[1:]
		}
	}
	from, last := 0, alone
	for i, r := range d.Text {
		kind := kindOf(r)
		if i > 0 && (kind != last || kind == alone) {
			add(d.Text[from:i])
			from = i
		}
		last = kind
	}
	if from < len(d.Text) {
		add(d.Text[from:])
	}
	return out
}

func textOf(tokens []draftToken) draftText {
	var b strings.Builder
	rtn := draftText{}
	for _, t := range tokens {
		b.WriteString(t.text)
		if t.image != nil {
			rtn.Images = append(rtn.Images, *t.image)
		}
	}
	rtn.Text = b.String()
	return rtn
}

// asOften keeps the first marks of each image, as many as the one of texts that names it most has.
func asOften(tokens []draftToken, texts ...draftText) []draftToken {
	left := map[string]int{}
	for _, text := range texts {
		often := map[string]int{}
		for _, image := range text.Images {
			often[image.key()]++
			left[image.key()] = max(left[image.key()], often[image.key()])
		}
	}
	return slices.DeleteFunc(tokens, func(t draftToken) bool {
		if t.image == nil {
			return false
		}
		left[t.image.key()]--
		return left[t.image.key()] < 0
	})
}

// eachOnce is the images of a text that names one of them more than once.
func eachOnce(images []DraftImage) (rtn []DraftImage) {
	for _, image := range images {
		if !slices.ContainsFunc(rtn, func(i DraftImage) bool { return sameImage(i, image) }) {
			rtn = append(rtn, image)
		}
	}
	return rtn
}
