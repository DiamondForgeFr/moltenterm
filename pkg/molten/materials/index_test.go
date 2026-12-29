// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"bytes"
	"errors"
	"fmt"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

// FR-MAT-020: the metadata index of a material (its text, its keywords, its about line, its ticket's title), built on this
// computer from the copy, edited by the developer, and never made for a file refused for a secret.

func (h *harness) declare(rel string, content string, about string, tags ...string) molten.Material {
	h.t.Helper()
	path := h.write(rel, content)
	m, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, about, tags)
	if err != nil {
		h.t.Fatal(err)
	}
	return h.get(m.Id)
}

func (h *harness) get(id string) molten.Material {
	h.t.Helper()
	m, err := h.r.store.Get(h.key(), id)
	if err != nil {
		h.t.Fatal(err)
	}
	return m
}

func (h *harness) text(id string) string {
	h.t.Helper()
	text, err := h.r.store.Text(h.key(), id)
	if err != nil {
		h.t.Fatal(err)
	}
	return text
}

// smallPDF is a file of one page that shows the text, with the font and the page tree a reader expects.
func smallPDF(text string) string {
	var b bytes.Buffer
	b.WriteString("%PDF-1.4\n")
	obj := func(n int, body string) { fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", n, body) }
	obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>")
	content := "BT /F1 12 Tf 72 700 Td (" + text + ") Tj ET"
	fmt.Fprintf(&b, "4 0 obj\n<< /Length %d >>\nstream\n%s\nendstream\nendobj\n", len(content), content)
	obj(5, "<< /Type /Font /Subtype /Type1 >>")
	b.WriteString("trailer\n<< /Root 1 0 R >>\n%%EOF\n")
	return b.String()
}

const secretText = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----"

// AC3: the text of a Markdown file, the title and the headings of an HTML page, the text of a PDF; nothing for the other kinds.
func TestTheTextOfAMarkdownFileIsIndexed(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("audit.md", "# Audit of the sign-in page\n\nThe contrast of the button is too low.\n\n## Findings\n\n- the label wraps\n", "")
	if m.Index == nil || m.Index.Version != textIndexVersion || m.Index.Headings != 2 || m.Index.Lead != "Audit of the sign-in page" {
		t.Fatalf("index = %+v", m.Index)
	}
	if want := len(strings.Fields("# Audit of the sign-in page The contrast of the button is too low. ## Findings - the label wraps")); m.Index.Words != want {
		t.Errorf("words = %d, want %d", m.Index.Words, want)
	}
	if m.Index.Hash != m.Versions[len(m.Versions)-1].Hash {
		t.Errorf("the index says which version of the copy it read: %q", m.Index.Hash)
	}
	if text := h.text(m.Id); !strings.Contains(text, "The contrast of the button is too low.") || !strings.Contains(text, "## Findings") {
		t.Errorf("text = %q", text)
	}
}

func TestTheTitleAndHeadingsOfAnHTMLPageAreIndexed(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	page := `<!doctype html><html><head><title>Theme proposal &amp; palette</title><style>h1 { color: red }</style>
<script>var shown = "<h1>not a heading</h1>";</script></head>
<body><h1>Proposal <em>one</em></h1><p>Long paragraph text that is not indexed.</p><h2>Colours</h2><h3></h3><noscript><h2>hidden</h2></noscript></body></html>`
	m := h.declare("theme/index.html", page, "")
	if m.Index == nil || m.Index.Headings != 2 || m.Index.Lead != "Theme proposal & palette" {
		t.Fatalf("index = %+v", m.Index)
	}
	if text := h.text(m.Id); text != "Theme proposal & palette\nProposal one\nColours" {
		t.Errorf("text = %q", text)
	}
}

func TestTheTextOfAPDFIsIndexed(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("report.pdf", smallPDF("Quarterly cost report for the badge"), "")
	if m.Index == nil || m.Index.Pages != 1 || m.Index.Words != 6 {
		t.Fatalf("index = %+v", m.Index)
	}
	if text := h.text(m.Id); text != "Quarterly cost report for the badge" {
		t.Errorf("text = %q", text)
	}
}

func TestTheOtherKindsHaveNoText(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var ids []string
	for _, rel := range []string{"notes.txt", "shot.png", "deck.pptx"} {
		ids = append(ids, h.declare(rel, "plain words that are not read", "").Id)
	}
	link, err := h.r.AddDeclared("block-1", "", "https://docs.example.com/d/abc", "", "Spec", false, molten.MaterialSourceDeclared, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	ids = append(ids, link.Id)
	for _, id := range ids {
		if m := h.get(id); m.Index != nil {
			t.Errorf("%s has an index: %+v", m.Title, m.Index)
		}
		if text := h.text(id); text != "" {
			t.Errorf("text of a kind with none: %q", text)
		}
	}
}

func TestTheTextIsKeptWithTheMaterialAndNotInTheDrawersIndex(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("long.md", "# Long\n\n"+strings.Repeat("sentence of the document ", 200), "")
	item := filepath.Join(h.root, h.key(), itemsDir, m.Id)
	info, err := os.Stat(filepath.Join(item, textFile))
	if err != nil || info.Mode().Perm() != fileMode {
		t.Fatalf("the text is the item's own private file: %v %v", info, err)
	}
	index, err := os.ReadFile(filepath.Join(h.root, h.key(), indexFile))
	if err != nil {
		t.Fatal(err)
	}
	// The index of the list holds the words of the text, once each (the search reads them), never the text.
	if n := bytes.Count(index, []byte("sentence")); n != 1 {
		t.Errorf("the text is in the drawer's index, which every list reads: the word comes %d times", n)
	}

	trashId, err := h.r.store.DeleteCopy(h.key(), m.Id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(h.root, h.key(), deletedDir, trashId, textFile)); err != nil {
		t.Errorf("the text goes to the trash with its material: %v", err)
	}
	if _, err := h.r.store.Text(h.key(), m.Id); err == nil {
		t.Errorf("the text of a deleted material is still given")
	}
	if _, err := h.r.store.Restore(h.key(), trashId); err != nil {
		t.Fatal(err)
	}
	if text := h.text(m.Id); !strings.Contains(text, "sentence of the document") {
		t.Errorf("the text did not come back with the material")
	}
}

func TestTheTextIsLimitedAndAPartOfABigFileIsRead(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	big := "# Big\n\n" + strings.Repeat("word ", maxIndexText/5+5000)
	m := h.declare("big.md", big, "")
	if text := h.text(m.Id); len(text) > maxIndexText || !strings.HasPrefix(text, "# Big") {
		t.Errorf("text is %d bytes", len(text))
	}
}

func TestANewVersionOfTheFileIsReadAgain(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	path := h.write("living.md", "# Living\n\nfirst words\n")
	first, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	var reads []string
	var lock sync.Mutex
	h.r.indexRead = func(path string, max int64) ([]byte, bool, error) {
		lock.Lock()
		defer lock.Unlock()
		reads = append(reads, path)
		return readUpTo(path, max)
	}
	if _, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", nil); err != nil {
		t.Fatal(err)
	}
	if len(reads) != 0 {
		t.Errorf("a copy that was read is not read again: %v", reads)
	}
	h.write("living.md", "# Living\n\nsecond words, longer\n")
	second, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if second.Id != first.Id || len(h.get(first.Id).Versions) != 2 {
		t.Fatalf("one material, two versions: %+v", h.get(first.Id))
	}
	if len(reads) != 1 {
		t.Errorf("the new version is read once: %v", reads)
	}
	if text := h.text(first.Id); !strings.Contains(text, "second words") || strings.Contains(text, "first words") {
		t.Errorf("text = %q", text)
	}
	if got := h.get(first.Id); got.Index.Hash != got.Versions[len(got.Versions)-1].Hash {
		t.Errorf("the index follows the copy: %+v", got.Index)
	}
}

func TestACopyOfAnEarlierVersionIsIndexedAtStart(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("old.md", "# Kept before the index existed\n", "")
	if _, err := h.r.store.updateWith(h.key(), m.Id, false, func(m *molten.Material) bool {
		m.Index = nil
		return true
	}); err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(h.root, h.key(), itemsDir, m.Id, textFile))
	h.r.IndexAll()
	if got := h.get(m.Id); got.Index == nil || got.Index.Words == 0 || !strings.Contains(h.text(m.Id), "Kept before") {
		t.Errorf("not indexed: %+v", got.Index)
	}
}

// AC4: an agent gives an about line and keywords, with the command or the front matter of a .md file; both are optional.
func TestAnAgentDeclaresAnAboutLineAndKeywords(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("mockup.html", "<title>Mockup</title>", "  Mockup of the groups\nby ticket.  ", "Maquette", "#Regroupement", "bad, tag", "", "maquette")
	if m.About != "Mockup of the groups by ticket." {
		t.Errorf("about = %q", m.About)
	}
	if want := []string{"maquette", "regroupement", "bad-tag"}; !slices.Equal(m.Tags, want) {
		t.Errorf("tags = %v, want %v", m.Tags, want)
	}
	plain := h.declare("plain.md", "# Plain\n\nwords\n", "")
	if plain.About != "" || len(plain.Tags) != 0 || plain.Index == nil || plain.Index.Words == 0 {
		t.Errorf("without them the text still makes it findable: %+v", plain)
	}
}

func TestTheFrontMatterOfAMarkdownFileGivesTheSameThings(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("fm.md", "---\nabout: The FRs that group the materials\ntags: [srs, work-folder, 2026]\n---\n# SRS draft\n\nBody words.\n", "")
	if m.About != "The FRs that group the materials" || !slices.Equal(m.Tags, []string{"srs", "work-folder", "2026"}) {
		t.Errorf("about %q tags %v", m.About, m.Tags)
	}
	text := h.text(m.Id)
	if strings.Contains(text, "about:") || !strings.HasPrefix(text, "# SRS draft") {
		t.Errorf("the front matter is not text: %q", text)
	}
	if m.Index.Lead != "SRS draft" || m.Index.Headings != 1 {
		t.Errorf("index = %+v", m.Index)
	}

	csv := h.declare("fm2.md", "---\r\ntags: alpha, beta;gamma\r\n---\r\n# Two\r\n", "")
	if !slices.Equal(csv.Tags, []string{"alpha", "beta", "gamma"}) {
		t.Errorf("tags of a list in one line: %v", csv.Tags)
	}
	notYaml := h.declare("fm3.md", "---\n: [broken\n---\n# Rule, not front matter\n", "")
	if len(notYaml.Tags) != 0 || !strings.Contains(h.text(notYaml.Id), "---") {
		t.Errorf("a rule that is not YAML is text: %+v", notYaml)
	}
	unclosed := h.declare("fm4.md", "---\nabout: never closed\n# Heading\n", "")
	if unclosed.About != "" {
		t.Errorf("an unclosed front matter is no front matter: %q", unclosed.About)
	}
}

func TestADeclaredAboutLineIsNotUndoneByTheFile(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("both.md", "---\nabout: from the file\n---\n# Both\n", "from the command")
	if m.About != "from the command" {
		t.Errorf("about = %q", m.About)
	}
	empty := h.declare("empty.md", "---\nabout: from the file\n---\n# Empty\n", "")
	if empty.About != "from the file" {
		t.Errorf("the file fills an empty line: %q", empty.About)
	}
}

func TestTooManyKeywordsAreKeptToTheLimit(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var tags []string
	for i := 0; i < MaxTags+10; i++ {
		tags = append(tags, fmt.Sprintf("word%d", i))
	}
	m := h.declare("many.md", "# Many\n", "", tags...)
	if len(m.Tags) != MaxTags {
		t.Fatalf("%d keywords", len(m.Tags))
	}
	if _, err := h.r.store.EditTag(h.key(), m.Id, "one-more", false); err == nil {
		t.Errorf("a keyword past the limit was added")
	}
}

func TestACleanedKeyword(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"Maquette":                           "maquette",
		"  #Work Folder ":                    "work-folder",
		"aperçu-PDF":                         "aperçu-pdf",
		"c++":                                "c++",
		"v1.2":                               "v1.2",
		".hidden":                            "hidden",
		"a,b":                                "a-b",
		"--":                                 "",
		"":                                   "",
		"ghp_abcdefghijklmnopqrstuvwxyz0123": "",
		strings.Repeat("long", 20):           strings.Repeat("long", 8),
	}
	for in, want := range cases {
		if got := CleanTag(in); got != want {
			t.Errorf("CleanTag(%q) = %q, want %q", in, got, want)
		}
	}
	if CleanAbout("token ghp_abcdefghijklmnopqrstuvwxyz0123 here") != "" {
		t.Errorf("an about line with a secret is not kept")
	}
	if got := CleanAbout(strings.Repeat("a ", 300)); len([]rune(got)) != maxAboutRunes {
		t.Errorf("about of %d characters", len([]rune(got)))
	}
}

// AC5, AC6: the developer adds and removes keywords, and the edit wins over a later declaration.
func TestTheDevelopersKeywordsWinOverAnAgentsLaterDeclaration(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	path := h.write("keep.md", "# Keep\n")
	declare := func(tags ...string) molten.Material {
		m, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", tags)
		if err != nil {
			t.Fatal(err)
		}
		return h.get(m.Id)
	}
	m := declare("alpha", "beta")
	before := m.Updated

	m, err := h.r.store.EditTag(h.key(), m.Id, "Alpha", true)
	if err != nil || !slices.Equal(m.Tags, []string{"beta"}) || !slices.Equal(m.TagsRemoved, []string{"alpha"}) {
		t.Fatalf("remove: %+v %v", m, err)
	}
	if m, err = h.r.store.EditTag(h.key(), m.Id, "gamma", false); err != nil || !slices.Equal(m.Tags, []string{"beta", "gamma"}) {
		t.Fatalf("add: %+v %v", m, err)
	}
	if m.Updated != before {
		t.Errorf("a keyword edit moves the material in the list: %d -> %d", before, m.Updated)
	}

	m = declare("alpha", "beta", "delta")
	if want := []string{"beta", "gamma", "delta"}; !slices.Equal(m.Tags, want) {
		t.Errorf("the removed keyword came back, or the added one went: %v, want %v", m.Tags, want)
	}
	if !slices.Equal(m.TagsRemoved, []string{"alpha"}) {
		t.Errorf("removed = %v", m.TagsRemoved)
	}

	// The developer takes a keyword back: it is theirs again, and no longer one an agent may not bring.
	m, err = h.r.store.EditTag(h.key(), m.Id, "alpha", false)
	if err != nil || !slices.Contains(m.Tags, "alpha") || len(m.TagsRemoved) != 0 {
		t.Fatalf("add back: %+v %v", m, err)
	}
	// Removing what the material has not is no change.
	again, err := h.r.store.EditTag(h.key(), m.Id, "never-there", true)
	if err != nil || len(again.TagsRemoved) != 0 || !slices.Equal(again.Tags, m.Tags) {
		t.Errorf("remove of an absent keyword: %+v %v", again, err)
	}
	// What the developer removed is also kept from the front matter of a new version.
	h.write("keep.md", "---\ntags: [alpha, epsilon]\n---\n# Keep\n\nnew words\n")
	if got := declare(); !slices.Contains(got.Tags, "epsilon") {
		t.Fatalf("the front matter of the new version gives its keywords: %v", got.Tags)
	}
	if _, err := h.r.store.EditTag(h.key(), m.Id, "epsilon", true); err != nil {
		t.Fatal(err)
	}
	h.write("keep.md", "---\ntags: [alpha, epsilon]\n---\n# Keep\n\nnewer words\n")
	if got := declare(); slices.Contains(got.Tags, "epsilon") {
		t.Errorf("a front matter brought back a removed keyword: %v", got.Tags)
	}
	if _, err := h.r.store.EditTag(h.key(), m.Id, "", false); err == nil {
		t.Errorf("an empty keyword was accepted")
	}
	if _, err := h.r.store.EditTag(h.key(), "0123456789abcdef", "x", false); err == nil {
		t.Errorf("a keyword was added to a material that does not exist")
	}
}

func TestTheRemovedKeywordsRememberedAreLimited(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("churn.md", "# Churn\n", "")
	for i := 0; i < MaxTagsRemoved+5; i++ {
		tag := fmt.Sprintf("tag%d", i)
		if _, err := h.r.store.EditTag(h.key(), m.Id, tag, false); err != nil {
			t.Fatal(err)
		}
		if _, err := h.r.store.EditTag(h.key(), m.Id, tag, true); err != nil {
			t.Fatal(err)
		}
	}
	got := h.get(m.Id)
	if len(got.TagsRemoved) != MaxTagsRemoved || got.TagsRemoved[len(got.TagsRemoved)-1] != fmt.Sprintf("tag%d", MaxTagsRemoved+4) {
		t.Errorf("%d removed keywords kept, the newest last", len(got.TagsRemoved))
	}
}

// AC2: the ticket's title comes from the work folder's name, then from gh, and the row shows the number alone otherwise.
func TestTheTicketTitleIsReadFromTheNameOfTheWorkFolder(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	var asked int
	h.r.ticketTitle = func(string, int) string { asked++; return "Dossier de travail des agents" }
	page := h.write("mockup/index.html", "<title>Mockup</title>")
	h.answer(2969, page)
	m := h.list()[0]
	if m.WorkFolder != "2969-dossier-de-travail-des-agents" || m.TicketTitle != "Dossier de travail des agents" {
		t.Errorf("folder %q, title %q", m.WorkFolder, m.TicketTitle)
	}
	if asked != 1 {
		t.Errorf("gh was asked %d times: once to name the folder, never again to read it back", asked)
	}
}

func TestTheTicketTitleComesFromGhWhenTheFolderHasNone(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var asked []string
	h.r.ticketTitle = func(dir string, ticket int) string {
		asked = append(asked, fmt.Sprintf("%s#%d", filepath.Base(dir), ticket))
		return "A title from GitHub"
	}
	one := h.write("one.md", "# One\n")
	two := h.write("two.md", "# Two\n")
	for _, path := range []string{one, two} {
		if _, _, err := h.r.capture(Capture{Project: h.key(), Folder: h.project, Source: molten.MaterialSourceNamed, Path: path, Ticket: 77}); err != nil {
			t.Fatal(err)
		}
	}
	for _, m := range h.list() {
		if m.Ticket != 77 || m.TicketTitle != "A title from GitHub" {
			t.Errorf("%s: ticket %d title %q", m.Title, m.Ticket, m.TicketTitle)
		}
	}
	if !slices.Equal(asked, []string{"project#77"}) {
		t.Errorf("gh is asked once for a ticket, in the project's folder: %v", asked)
	}
}

func TestATicketWithNoTitleShowsItsNumberAndIsAskedAgainLater(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	clock := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	var lock sync.Mutex
	h.r.now = func() time.Time { lock.Lock(); defer lock.Unlock(); return clock }
	var asked int
	h.r.ticketTitle = func(string, int) string { asked++; return "" }
	capture := func(rel string) {
		path := h.write(rel, "# Words\n")
		if _, _, err := h.r.capture(Capture{Project: h.key(), Folder: h.project, Source: molten.MaterialSourceNamed, Path: path, Ticket: 88}); err != nil {
			t.Fatal(err)
		}
	}
	capture("a.md")
	capture("b.md")
	if asked != 1 {
		t.Errorf("a ticket gh could not read is not asked again at once: %d", asked)
	}
	for _, m := range h.list() {
		if m.Ticket != 88 || m.TicketTitle != "" {
			t.Errorf("%s: ticket %d title %q", m.Title, m.Ticket, m.TicketTitle)
		}
	}
	lock.Lock()
	clock = clock.Add(titleRetry + time.Minute)
	lock.Unlock()
	capture("c.md")
	if asked != 2 {
		t.Errorf("asked %d times, once more after the wait", asked)
	}
}

func TestAFolderNameIsATitle(t *testing.T) {
	t.Parallel()
	cases := []struct {
		folder string
		ticket int
		want   string
	}{
		{"2969-work-folder", 2969, "Work folder"},
		{"2969-dossier-de-travail-des-agents", 2969, "Dossier de travail des agents"},
		{"2969-été", 2969, "Été"},
		{"2969", 2969, ""},
		{"2969-", 2969, ""},
		{"2969-work-folder", 2970, ""},
		{"12345-other", 2345, ""},
		{"misc/2026-12-15", 0, ""},
		{"", 5, ""},
	}
	for _, c := range cases {
		if got := titleOfFolder(c.folder, c.ticket); got != c.want {
			t.Errorf("titleOfFolder(%q, %d) = %q, want %q", c.folder, c.ticket, got, c.want)
		}
	}
}

// AC8: a file refused for secrets is never read for the index, and nothing of it enters it.
func TestAFileRefusedForSecretsIsNeverIndexed(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var reads []string
	var lock sync.Mutex
	h.r.indexRead = func(path string, max int64) ([]byte, bool, error) {
		lock.Lock()
		defer lock.Unlock()
		reads = append(reads, path)
		return readUpTo(path, max)
	}
	var asked int
	h.r.ticketTitle = func(string, int) string { asked++; return "A title" }

	path := h.write("leaked-credentials.md", "# Credentials\n\nThe words of a leak.\n\n"+secretText)
	m, _, err := h.r.capture(Capture{Project: h.key(), Folder: h.project, Source: molten.MaterialSourceDeclared, Path: path, Ticket: 41,
		About: "A line about the leak", Tags: []string{"leak", "credentials"}})
	if err != nil {
		t.Fatal(err)
	}
	m = h.get(m.Id)
	if m.Copy != molten.MaterialCopySecret || molten.MaterialIndexed(m) {
		t.Fatalf("the file was not held back: %+v", m)
	}
	if m.Index != nil || m.About != "" || len(m.Tags) != 0 || m.TicketTitle != "" {
		t.Errorf("an entry was made for a refused file: index %+v about %q tags %v title %q", m.Index, m.About, m.Tags, m.TicketTitle)
	}
	if len(reads) != 0 || asked != 0 {
		t.Errorf("a refused file was read for the index (%v) or its ticket looked up (%d)", reads, asked)
	}
	if _, err := h.r.store.Text(h.key(), m.Id); !errors.Is(err, ErrNotIndexed) {
		t.Errorf("text of a refused file: %v", err)
	}
	if _, err := h.r.store.EditTag(h.key(), m.Id, "leak", false); !errors.Is(err, ErrNotIndexed) {
		t.Errorf("a keyword was added to a refused file: %v", err)
	}
	h.r.IndexAll()
	if len(reads) != 0 {
		t.Errorf("the pass at start read a refused file: %v", reads)
	}
	filepath.WalkDir(h.root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if filepath.Base(p) == textFile {
			t.Errorf("a text file for a refused material: %s", p)
		}
		if data, _ := os.ReadFile(p); bytes.Contains(data, []byte("PRIVATE KEY")) || bytes.Contains(data, []byte("The words of a leak")) {
			t.Errorf("the refused file's text is in the store: %s", p)
		}
		return nil
	})
}

func TestAFileKeptAnywayHoldsNoTextThatShowsASecret(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	path := h.write("leak/report.md", "# Report\n\n"+secretText)
	m, _, err := h.r.capture(Capture{Project: h.key(), Folder: h.project, Source: molten.MaterialSourceNamed, Path: path})
	if err != nil || m.Copy != molten.MaterialCopySecret {
		t.Fatalf("held back: %+v %v", m, err)
	}
	kept, err := h.r.Copy(h.key(), m.Id, false, true)
	if err != nil || kept.Copy != molten.MaterialCopyKept {
		t.Fatalf("keep anyway: %+v %v", kept, err)
	}
	got := h.get(m.Id)
	if got.Index == nil || got.Index.Words != 0 || h.text(m.Id) != "" {
		t.Errorf("the text of a file the developer kept past the detection was indexed: %+v %q", got.Index, h.text(m.Id))
	}
}

func TestTheTextOfAPDFThatHoldsASecretIsNotKept(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("keys.pdf", smallPDF("deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789 on friday"), "")
	if m.Copy != molten.MaterialCopyKept {
		t.Fatalf("a binary file passes the path guard only: %+v", m)
	}
	if m.Index == nil || m.Index.Words != 0 || m.Index.Lead != "" {
		t.Errorf("index = %+v", m.Index)
	}
	if text := h.text(m.Id); text != "" {
		t.Errorf("text = %q", text)
	}
	data, _ := os.ReadFile(filepath.Join(h.root, h.key(), indexFile))
	if bytes.Contains(data, []byte("ghp_")) {
		t.Errorf("the token is in the drawer's index")
	}
}

// AC7: the index is made on this computer. The code that makes it imports nothing that reaches the network or starts a process.
func TestTheIndexReachesNoNetworkAndStartsNoProcess(t *testing.T) {
	t.Parallel()
	forbidden := []string{"net", "net/http", "net/rpc", "net/smtp", "os/exec", "plugin", "syscall",
		"github.com/wavetermdev/waveterm/pkg/molten/spawns", "github.com/wavetermdev/waveterm/pkg/wshrpc", "github.com/wavetermdev/waveterm/pkg/wshutil"}
	for _, file := range []string{"index.go", "tags.go"} {
		parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range parsed.Imports {
			path := strings.Trim(imp.Path.Value, `"`)
			if slices.Contains(forbidden, path) {
				t.Errorf("%s imports %s", file, path)
			}
		}
	}
}

// The ticket's title is the one thing read from the network, through gh, given the ticket's number only.
func TestOnlyTheTicketNumberIsGivenToGh(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var got []any
	h.r.ticketTitle = func(dir string, ticket int) string {
		got = append(got, dir, ticket)
		return "Title"
	}
	path := h.write("private/plan.md", "# Plan with words nobody sends\n\nSecret-looking business words.\n")
	if _, _, err := h.r.capture(Capture{Project: h.key(), Folder: h.project, Source: molten.MaterialSourceNamed, Path: path, Ticket: 12,
		About: "an about line", Tags: []string{"a-keyword"}}); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != h.project || got[1] != 12 {
		t.Errorf("gh was given %v", got)
	}
}

// The window's commands: keywords and text are the developer's, from a window; an agent declares with the add command.
func TestTheKeywordAndTextCommands(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	l := &routeLink{r: h.r}
	term := localroute.Caller{IsLocalTerminal: true, BlockId: "block-1"}
	window := localroute.Caller{IsWindow: true, TabId: "tab-1"}
	path := h.write("cmd.md", "# Command\n\nwords to read\n")

	out, err := l.handle(molten.MaterialAddCommand, term, molten.MaterialsRequest{BlockId: "block-1", Target: path, About: "from the terminal", Tags: []string{"one", "two"}})
	if err != nil {
		t.Fatal(err)
	}
	m := out.(molten.Material)
	if got := h.get(m.Id); got.About != "from the terminal" || !slices.Equal(got.Tags, []string{"one", "two"}) {
		t.Errorf("declared: %+v", got)
	}
	out, err = l.handle(molten.MaterialTagCommand, window, molten.MaterialsRequest{Id: m.Id, Tag: "one", Remove: true})
	if err != nil || !slices.Equal(out.(molten.Material).Tags, []string{"two"}) {
		t.Errorf("remove: %+v %v", out, err)
	}
	out, err = l.handle(molten.MaterialTagCommand, window, molten.MaterialsRequest{Project: h.key(), Id: m.Id, Tag: "Three"})
	if err != nil || !slices.Equal(out.(molten.Material).Tags, []string{"two", "three"}) {
		t.Errorf("add: %+v %v", out, err)
	}
	out, err = l.handle(molten.MaterialTextCommand, window, molten.MaterialsRequest{Id: m.Id})
	if err != nil || !strings.Contains(out.(molten.MaterialText).Text, "words to read") {
		t.Errorf("text: %+v %v", out, err)
	}
	policy := l.route().Policy
	for _, cmd := range []string{molten.MaterialTagCommand, molten.MaterialTextCommand} {
		if policy.Admits(cmd, term) || !policy.Admits(cmd, window) {
			t.Errorf("policy of %s: a terminal sends it, or a window cannot", cmd)
		}
	}

	brought, err := l.handle(molten.MaterialAddCommand, window, molten.MaterialsRequest{WorkspaceId: "ws-1", Target: h.write("brought.md", "# Brought\n"), About: "not an agent", Tags: []string{"nope"}})
	if err != nil {
		t.Fatal(err)
	}
	if got := h.get(brought.(molten.Material).Id); got.About != "" || len(got.Tags) != 0 {
		t.Errorf("what the developer brings carries no declaration: %+v", got)
	}
}

// AC4: the search reads the words of the text, in the list, with no more than a bounded part of it.
func TestTheIndexKeepsTheFirstDistinctWordsOfTheTextForTheSearch(t *testing.T) {
	t.Parallel()
	got := termsOf("The contrast of the button; THE Contrast again, in the sign-in page: a UI of 3 colours, été.")
	if want := "the contrast of button again in sign-in page ui colours été"; got != want {
		t.Errorf("terms = %q, want %q", got, want)
	}
	var text strings.Builder
	for i := 0; i < molten.MaxTerms*2; i++ {
		fmt.Fprintf(&text, "word%d ", i)
	}
	text.WriteString(strings.Repeat("x", maxTermRunes+1))
	words := strings.Fields(termsOf(text.String()))
	if len(words) != molten.MaxTerms || words[0] != "word0" || words[len(words)-1] != fmt.Sprintf("word%d", molten.MaxTerms-1) {
		t.Errorf("%d terms, from %q to %q", len(words), words[0], words[len(words)-1])
	}
	if long := termsOf(strings.Repeat("x", maxTermRunes+1) + " kept"); long != "kept" {
		t.Errorf("a word that is not one is kept: %q", long)
	}
}

func TestTheWordsOfTheTextAreInTheIndexOfTheList(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	m := h.declare("body.md", "# Plain title\n\nThe contrast of the badge is too low on the sign-in page.\n", "")
	if m.Index == nil || !strings.Contains(" "+m.Index.Terms+" ", " contrast ") || !strings.Contains(" "+m.Index.Terms+" ", " sign-in ") {
		t.Errorf("index = %+v", m.Index)
	}
	none := h.declare("keys.pdf", smallPDF("deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789 on friday"), "")
	if none.Index == nil || none.Index.Terms != "" {
		t.Errorf("the words of a text that holds a secret are in the list: %+v", none.Index)
	}
}

// ── The read of a copy: in the background, one at a time, marked before the reader runs ─────────────────────────────────

// holdReads keeps the reads a capture asks for, instead of running them where they are asked: it is what the app does,
// with a goroutine, and the test chooses when they run.
func (h *harness) holdReads() *[]func() {
	held := &[]func(){}
	h.r.spawnIndex = func(fn func()) { *held = append(*held, fn) }
	return held
}

// runHeld runs the one read a capture asked for.
func runHeld(t *testing.T, held *[]func()) {
	t.Helper()
	if len(*held) != 1 {
		t.Fatalf("%d reads were asked for, one is expected", len(*held))
	}
	(*held)[0]()
}

// A capture does not wait for a reader (a PDF may take seconds, and a hostile one the process down).
func TestACaptureDoesNotWaitForTheReaderOfTheCopy(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	held := h.holdReads()
	var ran int
	h.r.indexExtract = func(ex extractor, data []byte) extracted { ran++; return ex.fn(data) }
	m := h.declare("later.md", "# Later\n\nwords read in the background\n", "")
	if ran != 0 || m.Index != nil || len(*held) != 1 {
		t.Fatalf("the capture read the copy itself: %d reads, index %+v, %d held", ran, m.Index, len(*held))
	}
	runHeld(t, held)
	if got := h.get(m.Id); ran != 1 || got.Index == nil || got.Index.Reading || got.Index.Words == 0 {
		t.Errorf("after the background read: %d reads, index %+v", ran, got.Index)
	}
}

func TestOnlyOneCopyIsReadAtATime(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var inside, probed int
	h.r.indexExtract = func(ex extractor, data []byte) extracted {
		inside++
		select {
		case h.r.indexSlots <- struct{}{}:
			t.Error("a second copy could be read while one was")
			<-h.r.indexSlots
		default:
			probed++
		}
		return ex.fn(data)
	}
	h.declare("one.md", "# One\n\nfirst words\n", "")
	h.declare("two.md", "# Two\n\nsecond words\n", "")
	if inside != 2 || probed != 2 {
		t.Errorf("%d reads, %d saw the slot taken", inside, probed)
	}
	if len(h.r.indexSlots) != 0 {
		t.Errorf("a read kept its slot")
	}
}

// The version is marked, and the mark saved, before the reader runs: a crash in the reader leaves the mark behind.
func TestTheReadIsMarkedBeforeTheReaderRuns(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var seen *molten.MaterialIndex
	h.r.indexExtract = func(ex extractor, data []byte) extracted {
		list, err := h.r.store.List(h.key())
		if err != nil || len(list) != 1 {
			t.Errorf("list: %v %v", list, err)
			return ex.fn(data)
		}
		seen = list[0].Index
		return ex.fn(data)
	}
	m := h.declare("marked.md", "# Marked\n\nwords\n", "")
	if seen == nil || !seen.Reading || seen.Hash != m.Versions[0].Hash || seen.Version != textIndexVersion {
		t.Errorf("index while the reader ran: %+v", seen)
	}
	if m.Index == nil || m.Index.Reading || m.Index.Words == 0 {
		t.Errorf("index after: %+v", m.Index)
	}
}

func TestACopyThatTookTheProcessDownIsNotReadAgainAtStart(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	held := h.holdReads()
	h.r.indexExtract = func(extractor, []byte) extracted { panic("out of memory, as far as the test can tell") }
	m := h.declare("hostile.md", "# Hostile\n\nwords\n", "")
	if len(*held) != 1 {
		t.Fatalf("%d reads were asked for, one is expected", len(*held))
	}
	func() {
		defer func() { recover() }()
		(*held)[0]()
	}()
	if len(h.r.indexSlots) != 0 {
		t.Fatalf("a read that failed kept its slot")
	}
	if got := h.get(m.Id); got.Index == nil || !got.Index.Reading || got.Index.Words != 0 {
		t.Fatalf("the mark was not left behind: %+v", got.Index)
	}

	// The next start: a new registry over the same folder.
	var again int
	next := MakeRegistry(MakeStore(h.root), h.home, nil)
	next.spawnIndex = func(fn func()) { fn() }
	next.indexExtract = func(ex extractor, data []byte) extracted { again++; return ex.fn(data) }
	next.IndexAll()
	if again != 0 {
		t.Errorf("the copy that took the process down was read again at start: %d reads", again)
	}
	if text, err := next.store.Text(h.key(), m.Id); err != nil || text != "" {
		t.Errorf("text %q, %v", text, err)
	}

	// A new version of the file is a new copy, read as any other.
	h.r.indexExtract = nil
	h.r.spawnIndex = func(fn func()) { fn() }
	h.write("hostile.md", "# Hostile, rewritten\n\nsafe words\n")
	if _, err := h.r.AddDeclared("block-1", "", filepath.Join(h.dir, "hostile.md"), "", "", false, molten.MaterialSourceDeclared, "", nil); err != nil {
		t.Fatal(err)
	}
	if got := h.get(m.Id); got.Index == nil || got.Index.Reading || got.Index.Words == 0 || !strings.Contains(h.text(m.Id), "safe words") {
		t.Errorf("the new version was not read: %+v", got.Index)
	}
}

// A PDF too big to be read whole is no PDF: it is kept with no text, once, not read again at every start.
func TestAPDFTooBigToBeReadIsNotReadAgainAtStart(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	var reads int
	h.r.indexRead = func(path string, max int64) ([]byte, bool, error) {
		reads++
		data, _, err := readUpTo(path, max)
		return data, true, err
	}
	m := h.declare("huge.pdf", smallPDF("words that are never read"), "")
	if m.Index == nil || m.Index.Words != 0 || m.Index.Hash != m.Versions[0].Hash {
		t.Fatalf("index = %+v", m.Index)
	}
	h.r.IndexAll()
	if reads != 1 {
		t.Errorf("the file was read %d times", reads)
	}
}

// A read of an earlier version that ends after a later one does not put its text in the later one's place.
func TestASlowReadOfAnEarlierVersionDoesNotReplaceTheLaterText(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	path := h.write("moving.md", "# Moving\n\nfirst words\n")
	first, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	oldHash := h.get(first.Id).Versions[0].Hash
	h.write("moving.md", "# Moving\n\nsecond words\n")
	if _, err := h.r.AddDeclared("block-1", "", path, "", "", false, molten.MaterialSourceDeclared, "", nil); err != nil {
		t.Fatal(err)
	}
	now := h.get(first.Id)
	if len(now.Versions) != 2 || !strings.Contains(h.text(first.Id), "second words") {
		t.Fatalf("setup: %+v", now.Versions)
	}

	h.r.store.setIndex(h.key(), first.Id, oldHash, extracted{text: "stale text of the first version", lead: "stale"})

	if text := h.text(first.Id); !strings.Contains(text, "second words") || strings.Contains(text, "stale") {
		t.Errorf("text = %q", text)
	}
	if got := h.get(first.Id); got.Index == nil || got.Index.Hash != now.Versions[1].Hash || got.Index.Lead == "stale" {
		t.Errorf("index = %+v", got.Index)
	}
}

// The text could not be kept: the mark is taken off, so that the next start reads the copy again.
func TestACopyWhoseTextCouldNotBeKeptIsReadAgainAtStart(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("a folder that cannot be written is written by root")
	}
	h := makeHarness(t)
	held := h.holdReads()
	m := h.declare("full-disk.md", "# Disk\n\nwords\n", "")
	item := filepath.Join(h.root, h.key(), itemsDir, m.Id)
	if err := os.Chmod(item, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(item, 0o755) })
	runHeld(t, held)
	if got := h.get(m.Id); got.Index != nil {
		t.Fatalf("an index for a text that was not kept: %+v", got.Index)
	}
	os.Chmod(item, 0o755)
	h.r.IndexAll()
	if got := h.get(m.Id); got.Index == nil || got.Index.Words == 0 {
		t.Errorf("not read again: %+v", got.Index)
	}
}
