// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/pdftext"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
	"golang.org/x/net/html"
	"gopkg.in/yaml.v3"
)

// The metadata index of a material (FR-MAT-020): what the search reads beyond the title, and what the viewer's "To find it
// again" block shows. It is built from the material's copy, in the drawer, on this computer (AC7): this file and the
// readers it uses (pdftext) import nothing that reaches the network or starts a process, and
// TestTheIndexReachesNoNetworkAndStartsNoProcess fails when one does. The one exception is the ticket's title, which the
// registry's ticketTitle reads through gh, as the rest of the app does, and which is given the ticket's number only.
//
// A file refused for a possible secret has no copy and no index entry (AC8): nothing is read for it, neither its text nor
// its name, and the keywords and the about line it is declared with are not kept.

const (
	textFile         = "text.txt"
	textIndexVersion = 1
	// The text kept of one material, and how much of a file is read to get it.
	maxIndexText = 256 << 10
	maxTextRead  = 4 << 20
	maxPdfRead   = 32 << 20
	leadRunes    = 120
	// A word the search keeps of the text: at most this long (see termsOf).
	maxTermRunes = 40
	// A ticket whose title could not be read is not asked for again this soon.
	titleRetry = 10 * time.Minute
	// Front matter is read from the first lines of a file only.
	maxFrontMatter = 8 << 10
)

// titleSlots keeps a start with many tickets from running many gh at once.
var titleSlots = make(chan struct{}, 2)

// extracted is what a copy gave: its text, how it is made, and what the file says of itself.
type extracted struct {
	text     string
	headings int
	pages    int
	about    string
	tags     []string
	lead     string
}

// extractor reads a kind of file; the kinds are those of AC3, by the extension of the copy's main file. A file past limit
// is read as far as limit, unless whole is set (a PDF cut short is no PDF): it is then not read at all.
type extractor struct {
	limit int64
	whole bool
	fn    func(data []byte) extracted
}

var extractors = map[string]extractor{
	".md":       {limit: maxTextRead, fn: extractMarkdown},
	".markdown": {limit: maxTextRead, fn: extractMarkdown},
	".html":     {limit: maxTextRead, fn: extractHTML},
	".htm":      {limit: maxTextRead, fn: extractHTML},
	".pdf":      {limit: maxPdfRead, whole: true, fn: extractPDF},
}

// Indexable tells whether a kind of copy has a text to read: the others are never read.
func Indexable(file string) bool {
	_, ok := extractors[strings.ToLower(filepath.Ext(file))]
	return ok
}

func cutText(text string, max int) string {
	if len(text) <= max {
		return text
	}
	text = text[:max]
	for len(text) > 0 && !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return text
}

// termsOf is what the search reads of a text in the list: its first distinct words in the order they come, as many as
// maxTerms of them, lower case. A word is letters and digits, with the hyphens and underscores inside it (`sign-in` is one),
// two to maxTermRunes long. The rest of the text is found by opening it: it is read on demand.
func termsOf(text string) string {
	seen := map[string]bool{}
	var terms []string
	words := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '-' && r != '_'
	})
	for _, w := range words {
		w = strings.Trim(w, "-_")
		if n := utf8.RuneCountInString(w); n < 2 || n > maxTermRunes || seen[w] {
			continue
		}
		seen[w] = true
		terms = append(terms, w)
		if len(terms) == molten.MaxTerms {
			break
		}
	}
	return strings.Join(terms, " ")
}

func firstLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		if line = strings.Join(strings.Fields(line), " "); line != "" {
			return cutRunes(line, leadRunes)
		}
	}
	return ""
}

// ── Markdown ─────────────────────────────────────────────────────────────────────────────────────────────────────────

func extractMarkdown(data []byte) extracted {
	text := string(bytes.ToValidUTF8(data, nil))
	text = strings.TrimPrefix(text, string(rune(0xfeff)))
	about, tags, body := frontMatter(text)
	ex := extracted{about: about, tags: tags, text: cutText(strings.TrimSpace(body), maxIndexText)}
	for _, m := range mdHeadingRegex.FindAllStringSubmatch(ex.text, -1) {
		if cleanTitle(m[1]) != "" {
			ex.headings++
		}
	}
	if m := mdHeadingRegex.FindStringSubmatch(ex.text); m != nil {
		ex.lead = cutRunes(cleanTitle(m[1]), leadRunes)
	} else {
		ex.lead = firstLine(ex.text)
	}
	return ex
}

type frontMatterFields struct {
	About string `yaml:"about"`
	Tags  any    `yaml:"tags"`
}

// frontMatter splits a Markdown file into the about line and the keywords of its front matter (`---` ... `---`), and the
// rest. A file that opens with a rule that is not YAML is left whole.
func frontMatter(text string) (string, []string, string) {
	rest, ok := strings.CutPrefix(text, "---\n")
	if !ok {
		if rest, ok = strings.CutPrefix(text, "---\r\n"); !ok {
			return "", nil, text
		}
	}
	head := rest[:min(len(rest), maxFrontMatter)]
	offset, end := 0, -1
	for offset < len(head) {
		line := head[offset:]
		next := strings.IndexByte(line, '\n')
		if next >= 0 {
			line = line[:next]
		}
		if t := strings.TrimRight(line, " \t\r"); t == "---" || t == "..." {
			end = offset
			break
		}
		if next < 0 {
			break
		}
		offset += next + 1
	}
	if end < 0 {
		return "", nil, text
	}
	var fields frontMatterFields
	if err := yaml.Unmarshal([]byte(rest[:end]), &fields); err != nil {
		return "", nil, text
	}
	body := rest[end:]
	if i := strings.IndexByte(body, '\n'); i >= 0 {
		body = body[i+1:]
	} else {
		body = ""
	}
	return fields.About, tagsOfFrontMatter(fields.Tags), body
}

func tagsOfFrontMatter(v any) []string {
	switch t := v.(type) {
	case string:
		return strings.FieldsFunc(t, func(r rune) bool { return r == ',' || r == ';' })
	case []any:
		var out []string
		for _, e := range t {
			switch s := e.(type) {
			case string:
				out = append(out, s)
			case int, int64, float64:
				out = append(out, fmt.Sprint(s))
			}
		}
		return out
	}
	return nil
}

// ── HTML ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

func extractHTML(data []byte) extracted {
	z := html.NewTokenizer(bytes.NewReader(bytes.ToValidUTF8(data, nil)))
	var title strings.Builder
	var heading strings.Builder
	var headings []string
	inTitle, titleDone, inHeading, skip := false, false, false, 0
	finishHeading := func() {
		if text := strings.Join(strings.Fields(heading.String()), " "); text != "" {
			headings = append(headings, text)
		}
		heading.Reset()
		inHeading = false
	}
loop:
	for {
		switch z.Next() {
		case html.ErrorToken:
			break loop
		case html.StartTagToken:
			tag, _ := z.TagName()
			switch name := string(tag); {
			case name == "title" && !titleDone:
				inTitle = true
			case len(name) == 2 && name[0] == 'h' && name[1] >= '1' && name[1] <= '6':
				finishHeading()
				inHeading = true
			case name == "script" || name == "style" || name == "noscript" || name == "template":
				skip++
			}
		case html.EndTagToken:
			tag, _ := z.TagName()
			switch name := string(tag); {
			case name == "title":
				inTitle, titleDone = false, true
			case len(name) == 2 && name[0] == 'h' && name[1] >= '1' && name[1] <= '6':
				finishHeading()
			case name == "script" || name == "style" || name == "noscript" || name == "template":
				skip = max(0, skip-1)
			}
		case html.TextToken:
			if skip > 0 {
				continue
			}
			switch {
			case inTitle:
				title.Write(z.Text())
			case inHeading:
				heading.Write(z.Text())
				heading.WriteByte(' ')
			}
		}
		if title.Len()+heading.Len() > maxIndexText*2 {
			break
		}
	}
	finishHeading()
	pageTitle := cleanTitle(title.String())
	var lines []string
	if pageTitle != "" {
		lines = append(lines, pageTitle)
	}
	lines = append(lines, headings...)
	ex := extracted{text: cutText(strings.Join(lines, "\n"), maxIndexText), headings: len(headings)}
	ex.lead = firstLine(ex.text)
	return ex
}

// ── PDF ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

func extractPDF(data []byte) extracted {
	limits := pdftext.DefaultLimits()
	limits.MaxText = maxIndexText
	res, err := pdftext.Extract(data, limits)
	if err != nil {
		return extracted{}
	}
	ex := extracted{text: res.Text, pages: res.Pages}
	ex.lead = firstLine(ex.text)
	return ex
}

// readUpTo reads at most max bytes of a file; truncated says there was more.
func readUpTo(path string, max int64) ([]byte, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, false, err
	}
	if int64(len(data)) > max {
		return data[:max], true, nil
	}
	return data, false, nil
}

// ── The index of a material ──────────────────────────────────────────────────────────────────────────────────────────

// indexMaterial is what a capture does for a material's index: the ticket's title is looked for at once (a folder's name,
// or gh in the background), and the copy is read in the background, so that a capture never waits for a reader and a
// reader that takes a long time, or the process down, is none of the capture's. A copy whose version was read already
// costs a comparison. A material refused for a secret is not read, not even to be looked at.
func (r *Registry) indexMaterial(m molten.Material) {
	if m.Id == "" || !molten.MaterialIndexed(m) {
		return
	}
	r.indexTicket(m)
	if _, _, ok := readPlan(m); !ok {
		return
	}
	if r.spawnIndex == nil {
		r.readCopy(m)
		return
	}
	r.spawnIndex(func() { r.readCopy(m) })
}

// readPlan tells whether a material has a copy to read for the index: the kept copy of a kind that has a text, whose
// version was not read, nor begun to be read (Reading), already.
func readPlan(m molten.Material) (molten.MaterialVersion, extractor, bool) {
	if m.Copy != molten.MaterialCopyKept || len(m.Versions) == 0 {
		return molten.MaterialVersion{}, extractor{}, false
	}
	v := m.Versions[len(m.Versions)-1]
	ex, ok := extractors[strings.ToLower(filepath.Ext(v.Main))]
	if !ok {
		return v, ex, false
	}
	if m.Index != nil && m.Index.Version == textIndexVersion && m.Index.Hash == v.Hash {
		return v, ex, false
	}
	return v, ex, true
}

// readCopy reads a material's current copy for the index, one copy at a time. The reader is the one step of the app that
// handles bytes someone else made, and a file can make a reader take more memory than the process has, which no recover
// catches: so the version is marked as being read, and saved, before the reader runs. A start that finds the mark leaves
// the version as it is instead of reading it again, and a crash happens once.
func (r *Registry) readCopy(m molten.Material) {
	r.indexSlots <- struct{}{}
	defer func() { <-r.indexSlots }()
	// What the material is now, not when the read was asked for: it may have been read, held back or replaced since.
	cur, err := r.store.Get(m.Project, m.Id)
	if err != nil || !molten.MaterialIndexed(cur) {
		return
	}
	v, ex, ok := readPlan(cur)
	if !ok {
		return
	}
	path := filepath.Join(r.store.drawerDir(cur.Project), itemsDir, cur.Id, v.Dir, v.Main)
	read := r.indexRead
	if read == nil {
		read = readUpTo
	}
	data, truncated, err := read(path, ex.limit)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Printf("molten: material %s not indexed: %v\n", cur.Id, err)
		}
		return
	}
	got := extracted{}
	// A PDF cut short is no PDF: it is kept as a file with no text, not read again at each start.
	if !(truncated && ex.whole) {
		if !r.store.markReading(cur.Project, cur.Id, v.Hash) {
			return
		}
		extract := r.indexExtract
		if extract == nil {
			extract = func(ex extractor, data []byte) extracted { return ex.fn(data) }
		}
		got = extract(ex, data)
	}
	// The text is the copy's own, already checked for a secret when it was a text file; a PDF is not, and its text is
	// looked at before it is kept.
	if got.text != "" && hasSecret(got.text) {
		got.text, got.lead, got.headings = "", "", 0
	}
	r.store.setIndex(cur.Project, cur.Id, v.Hash, got)
}

// markReading saves that the read of a version of the copy began; false when it did not (the material is gone or
// changed, or the mark could not be saved: then nothing is read).
func (s *Store) markReading(key string, id string, hash string) bool {
	marked := false
	_, err := s.updateWith(key, id, false, func(m *molten.Material) bool {
		if !molten.MaterialIndexed(*m) || len(m.Versions) == 0 || m.Versions[len(m.Versions)-1].Hash != hash {
			return false
		}
		m.Index = &molten.MaterialIndex{Version: textIndexVersion, Hash: hash, Reading: true}
		marked = true
		return true
	})
	if err != nil {
		if !strings.Contains(err.Error(), "no such material") {
			log.Printf("molten: read of material %s not marked: %v\n", id, err)
		}
		return false
	}
	return marked
}

// setIndex keeps a material's index: the text in the item's own file, the figures in the drawer's index. The text is
// written once the index is known to be for the material's current version, and under the store's lock: a slow read of
// an earlier version that ends after a later one must not replace the later one's text.
func (s *Store) setIndex(key string, id string, hash string, ex extracted) {
	words := len(strings.Fields(ex.text))
	path := filepath.Join(s.drawerDir(key), itemsDir, id, textFile)
	_, err := s.updateWith(key, id, false, func(m *molten.Material) bool {
		if !molten.MaterialIndexed(*m) || len(m.Versions) == 0 || m.Versions[len(m.Versions)-1].Hash != hash {
			return false
		}
		if ex.text == "" {
			os.Remove(path)
		} else if err := s.writeAtomic(path, []byte(ex.text)); err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				log.Printf("molten: text of material %s not kept: %v\n", id, err)
			}
			// The read is over without a result: the mark is taken off so that the next start reads the copy again.
			if m.Index != nil && m.Index.Reading && m.Index.Hash == hash {
				m.Index = nil
				return true
			}
			return false
		}
		changed := mergeDeclared(m, ex.about, ex.tags, false)
		idx := &molten.MaterialIndex{Version: textIndexVersion, Hash: hash, Words: words, Headings: ex.headings, Pages: ex.pages, Lead: ex.lead, Terms: termsOf(ex.text)}
		if m.Index == nil || *m.Index != *idx {
			m.Index = idx
			changed = true
		}
		return changed
	})
	if err != nil && !strings.Contains(err.Error(), "no such material") {
		log.Printf("molten: index of material %s not kept: %v\n", id, err)
	}
}

// Text is the text read out of a material's copy; "" when it has none. A material refused for a secret has no text to give.
func (s *Store) Text(key string, id string) (string, error) {
	m, err := s.Get(key, id)
	if err != nil {
		return "", err
	}
	if !molten.MaterialIndexed(m) {
		return "", ErrNotIndexed
	}
	if m.Index == nil || m.Index.Words == 0 {
		return "", nil
	}
	data, err := os.ReadFile(filepath.Join(s.drawerDir(m.Project), itemsDir, m.Id, textFile))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return string(bytes.ToValidUTF8(data, nil)), nil
}

// ── The ticket's title ───────────────────────────────────────────────────────────────────────────────────────────────

// titleOfFolder reads a ticket's title from the name of its work folder, <N>-<title> (the title is its words joined by
// dashes: "dossier-de-travail" is "Dossier de travail"); "" for a folder that has none.
func titleOfFolder(folder string, ticket int) string {
	if ticket <= 0 || workfolder.TicketOfName(folder) != ticket {
		return ""
	}
	rest := strings.TrimPrefix(folder, fmt.Sprint(ticket))
	rest = strings.TrimPrefix(rest, "-")
	words := strings.Join(strings.Fields(strings.ReplaceAll(rest, "-", " ")), " ")
	if words == "" {
		return ""
	}
	r, size := utf8.DecodeRuneInString(words)
	return cleanTitle(string(unicode.ToUpper(r)) + words[size:])
}

// indexTicket gives the material its ticket's title: from the name of the folder, else one already read for another
// material of the ticket, else from GitHub with gh, in the background and once for a while per ticket.
func (r *Registry) indexTicket(m molten.Material) {
	if m.Ticket <= 0 || m.TicketTitle != "" {
		return
	}
	if title := titleOfFolder(m.WorkFolder, m.Ticket); title != "" {
		r.store.setTicketTitle(m.Project, m.Ticket, title)
		return
	}
	if known := r.store.ticketTitleOf(m.Project, m.Ticket); known != "" {
		r.store.setTicketTitle(m.Project, m.Ticket, known)
		return
	}
	folder := r.store.folderOf(m.Project)
	if folder == "" || r.ticketTitle == nil || r.spawnTitle == nil {
		return
	}
	key := fmt.Sprintf("%s#%d", m.Project, m.Ticket)
	r.lock.Lock()
	if r.titleTried == nil {
		r.titleTried = map[string]time.Time{}
	}
	if at, ok := r.titleTried[key]; ok && r.now().Sub(at) < titleRetry {
		r.lock.Unlock()
		return
	}
	r.titleTried[key] = r.now()
	r.lock.Unlock()
	project, ticket := m.Project, m.Ticket
	r.spawnTitle(func() {
		titleSlots <- struct{}{}
		defer func() { <-titleSlots }()
		if title := cleanTitle(r.ticketTitle(folder, ticket)); title != "" {
			r.store.setTicketTitle(project, ticket, title)
		}
	})
}

// ticketTitleOf is a title already known for a ticket of the drawer.
func (s *Store) ticketTitleOf(key string, ticket int) string {
	s.lock.Lock()
	defer s.lock.Unlock()
	d, err := s.loadLocked(key)
	if err != nil {
		return ""
	}
	for _, m := range d.index.Materials {
		if m.Ticket == ticket && m.TicketTitle != "" && molten.MaterialIndexed(m) {
			return m.TicketTitle
		}
	}
	return ""
}

// setTicketTitle gives the title to each material of the ticket that has none; a material refused for a secret takes none.
func (s *Store) setTicketTitle(key string, ticket int, title string) {
	s.lock.Lock()
	d, err := s.loadLocked(key)
	if err != nil {
		s.lock.Unlock()
		return
	}
	var ids []string
	for i := range d.index.Materials {
		m := &d.index.Materials[i]
		if m.Ticket == ticket && m.TicketTitle == "" && molten.MaterialIndexed(*m) {
			m.TicketTitle = title
			ids = append(ids, m.Id)
		}
	}
	if len(ids) == 0 {
		s.lock.Unlock()
		return
	}
	err = s.saveLocked(d, "")
	s.lock.Unlock()
	if err != nil {
		log.Printf("molten: ticket title not kept: %v\n", err)
		return
	}
	s.changed(key, ids...)
}

// IndexAll reads again the copies that were never indexed (the registry of an earlier version), in the background at
// start, one after the other. A copy whose version was read, or whose read began and never ended, costs a comparison.
func (r *Registry) IndexAll() {
	for _, p := range r.store.Projects() {
		list, err := r.store.List(p.Key)
		if err != nil {
			continue
		}
		for _, m := range list {
			if m.Id == "" || !molten.MaterialIndexed(m) {
				continue
			}
			r.indexTicket(m)
			if _, _, ok := readPlan(m); ok {
				r.readCopy(m)
			}
		}
	}
}
