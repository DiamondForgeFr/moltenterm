// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package materials

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity/checkpoint"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/workfolder"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #2969 (FR-MAT-001 AC18, FR-MAT-003 AC5): the project's work folder, .molten/work, is a source of materials. A local
// file an agent shows is copied into it once and the registry points to that copy; every file in it is a material
// carrying its ticket; none of it is ever committed.

var workDay = time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

// repo makes the harness's project a git repository, with no configuration of the developer's own.
func (h *harness) repo() {
	h.t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		h.t.Skip("git not installed")
	}
	h.git("init", "-q")
	h.r.now = func() time.Time { return workDay }
	h.r.ticketTitle = func(string, int) string { return "Work folder in the project" }
}

func (h *harness) git(args ...string) string {
	h.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = h.project
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+filepath.Join(h.t.TempDir(), "gitconfig"), "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
	out, err := cmd.CombinedOutput()
	if err != nil {
		h.t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return string(out)
}

func (h *harness) workDir() string {
	return filepath.Join(h.project, ".molten", "work")
}

func (h *harness) writeAt(path string, content string) string {
	h.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		h.t.Fatal(err)
	}
	return path
}

// answer is the end of a turn of a session on a ticket: the agent's answer names these files.
func (h *harness) answer(ticket int, paths ...string) {
	h.feed(checkpoint.MaterialFeed{Batch: companion.MaterialBatch{
		Seq: 1, SessionId: "s1", Subject: "Work folder", Ticket: ticket,
		Signals: []companion.MaterialSignal{{Seq: 1, Kind: companion.SignalAnswer, Text: "Here it is: " + strings.Join(paths, " and ")}},
	}})
}

func realPath(t *testing.T, path string) string {
	t.Helper()
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return real
}

func entryNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	return names
}

func byOriginal(t *testing.T, list []molten.Material, path string) molten.Material {
	t.Helper()
	real := realPath(t, path)
	for _, m := range list {
		if m.Original == real {
			return m
		}
	}
	t.Fatalf("no material of %s in %d materials", path, len(list))
	return molten.Material{}
}

func readText(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// The one copy rule: a file the agent names is copied into the work folder of its ticket once, and the material points
// to the copy, never to the file as shown.
func TestAFileAnAgentNamesIsCopiedOnceIntoTheWorkFolderOfItsTicket(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	page := h.write("mockup/index.html", "<title>Mockup</title><p>one</p>")
	h.answer(2969, page)
	list := h.list()
	if len(list) != 1 {
		t.Fatalf("want one material, got %+v", list)
	}
	folder := filepath.Join(h.workDir(), "2969-work-folder-in-the-project")
	m := list[0]
	if m.Original != realPath(t, filepath.Join(folder, "index.html")) || m.Shown != realPath(t, page) {
		t.Fatalf("the material points to the copy and remembers what was shown: original %q shown %q", m.Original, m.Shown)
	}
	if m.WorkFolder != "2969-work-folder-in-the-project" || m.Ticket != 2969 || m.Copy != molten.MaterialCopyKept || len(m.Versions) != 1 {
		t.Errorf("the ticket's folder and the kept copy: %+v", m)
	}
	if readText(t, filepath.Join(folder, "index.html")) != "<title>Mockup</title><p>one</p>" {
		t.Errorf("the copy is not the file")
	}
	if got := readText(t, filepath.Join(h.workDir(), ".gitignore")); got != "*\n" {
		t.Errorf("the work folder's own .gitignore: %q", got)
	}

	h.answer(2969, page)
	h.answer(2969, page)
	if again := h.list(); len(again) != 1 || len(again[0].Versions) != 1 {
		t.Errorf("the same file shown again is the same material: %+v", again)
	}
	if names := entryNames(t, folder); len(names) != 1 || names[0] != "index.html" {
		t.Errorf("the file was copied more than once: %v", names)
	}
}

// A page that needs files (styles, images) keeps its layout in the work folder, so the copy still shows.
func TestAPageIsCopiedWithTheFilesItNeeds(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	page := h.write("site/index.html", `<title>Site</title><link href="css/style.css" rel="stylesheet">`)
	h.write("site/css/style.css", "body{color:#333}")
	h.answer(2969, page)
	list := h.list()
	if len(list) != 1 || list[0].Files != 1 {
		t.Fatalf("want one page with its stylesheet: %+v", list)
	}
	folder := filepath.Join(h.workDir(), "2969-work-folder-in-the-project", "index")
	if got := readText(t, filepath.Join(folder, "css", "style.css")); got != "body{color:#333}" {
		t.Errorf("the stylesheet next to the copy: %q", got)
	}
	if list[0].Original != realPath(t, filepath.Join(folder, "index.html")) {
		t.Errorf("the page's copy: %q", list[0].Original)
	}
}

// A file already in the work folder is never copied again, and the folder it is in names its ticket.
func TestAFileAlreadyInTheWorkFolderIsNeverCopiedAgain(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, err := workfolder.Ensure(h.project, 2969, nil, workDay)
	if err != nil {
		t.Fatal(err)
	}
	report := h.writeAt(filepath.Join(folder.Path, "report.md"), "# Report")
	h.answer(2969, report)
	h.answer(2969, report)
	list := h.list()
	if len(list) != 1 || list[0].Original != realPath(t, report) || list[0].Shown != "" || list[0].WorkFolder != "2969" || list[0].Ticket != 2969 {
		t.Fatalf("the material is the file itself: %+v", list)
	}
	if names := entryNames(t, folder.Path); len(names) != 1 {
		t.Errorf("a copy was made beside the file: %v", names)
	}
}

// A file in the folder of another ticket than the session's belongs to the folder's ticket.
func TestTheFolderNamesTheTicketOfAFileWhateverTheSessionSays(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	other, err := workfolder.Ensure(h.project, 77, nil, workDay)
	if err != nil {
		t.Fatal(err)
	}
	misc, err := workfolder.Ensure(h.project, 0, nil, workDay)
	if err != nil {
		t.Fatal(err)
	}
	a := h.writeAt(filepath.Join(other.Path, "a.md"), "# A")
	b := h.writeAt(filepath.Join(misc.Path, "b.md"), "# B")
	h.answer(2969, a, b)
	list := h.list()
	if got := byOriginal(t, list, a); got.Ticket != 77 || got.WorkFolder != "77" {
		t.Errorf("a file of ticket 77's folder: %+v", got)
	}
	if got := byOriginal(t, list, b); got.Ticket != 0 || got.WorkFolder != "misc/2026-12-15" {
		t.Errorf("a file of the misc folder has no ticket: %+v", got)
	}
}

// A file shown again after it changed is refreshed in place at the end of the turn: still one copy, one material.
func TestTheShownFileIsRefreshedInPlaceAtTheEndOfTheTurn(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	page := h.write("mockup/index.html", "<title>Mockup</title><p>one</p>")
	h.answer(2969, page)
	folder := filepath.Join(h.workDir(), "2969-work-folder-in-the-project")
	h.write("mockup/index.html", "<title>Mockup</title><p>two, a longer text</p>")
	h.feed(checkpoint.MaterialFeed{TurnEnded: true})
	if got := readText(t, filepath.Join(folder, "index.html")); !strings.Contains(got, "two") {
		t.Fatalf("the copy was not refreshed: %q", got)
	}
	list := h.list()
	if len(list) != 1 || len(list[0].Versions) != 1 {
		t.Errorf("one material, one copy: %+v", list)
	}
	if names := entryNames(t, folder); len(names) != 1 {
		t.Errorf("a second file in the folder: %v", names)
	}
	if got, _ := h.r.store.Get("", list[0].Id); got.CopyPath == "" || !strings.Contains(readText(t, got.CopyPath), "two") {
		t.Errorf("the kept copy is the refreshed file: %+v", got)
	}
}

// Without a ticket the file goes to misc/<date>.
func TestAFileOfNoTicketGoesToTheMiscFolderOfTheDay(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	notes := h.write("scratch/notes.md", "# Notes")
	h.answer(0, notes)
	list := h.list()
	if len(list) != 1 || list[0].WorkFolder != "misc/2026-12-15" || list[0].Ticket != 0 {
		t.Fatalf("misc folder: %+v", list)
	}
	if got := readText(t, filepath.Join(h.workDir(), "misc", "2026-12-15", "notes.md")); got != "# Notes" {
		t.Errorf("the copy: %q", got)
	}
}

// A file that cannot be copied stays as the registry always kept it: a secret holds the copy, a file of the repository
// is no material, and neither is written into the work folder.
func TestWhatCannotBeCopiedIsNotPutInTheWorkFolder(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	leak := h.write("leak/report.md", "# Report\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n")
	tracked := h.writeAt(filepath.Join(h.project, "README.md"), "# Readme")
	h.git("add", "README.md")
	h.answer(2969, leak, tracked)
	list := h.list()
	if len(list) != 1 || list[0].Copy != molten.MaterialCopySecret || len(list[0].Versions) != 0 || list[0].Original != realPath(t, leak) {
		t.Fatalf("a secret holds the copy where it was seen: %+v", list)
	}
	if _, err := os.Stat(h.workDir()); err == nil {
		t.Errorf("the work folder was made for nothing: %v", entryNames(t, h.workDir()))
	}
}

// A project that is no git repository gets no work folder from a shown file.
func TestAShownFileOfAProjectWithoutGitIsNotCopiedIntoIt(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	page := h.write("mockup/index.html", "<title>Mockup</title>")
	h.answer(2969, page)
	if _, err := os.Stat(filepath.Join(h.project, ".molten")); err == nil {
		t.Errorf(".molten was made in a folder that is no project")
	}
	if list := h.list(); len(list) != 1 || list[0].Original != realPath(t, page) {
		t.Errorf("the file is kept where it was: %+v", list)
	}
}

// Signal 4: a local page an agent opened in MoltenTerm's browser is copied once and kept, and raises one quiet entry.
func TestAnOpenedLocalPageIsCopiedOnceAndKept(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.context("block-1")
	h.r.setSession("block-1", companion.MaterialBatch{SessionId: "s1", Subject: "Work folder", Ticket: 2969})
	page := h.write("preview/index.html", "<title>Preview</title>")
	m, err := h.r.OpenedPage("block-1", "file://"+page)
	if err != nil {
		t.Fatal(err)
	}
	if m.Source != molten.MaterialSourceOpened || m.Agent != "Adrien" || m.Ticket != 2969 || m.Shown != realPath(t, page) || m.WorkFolder != "2969-work-folder-in-the-project" {
		t.Errorf("an opened page: %+v", m)
	}
	again, err := h.r.OpenedPage("block-1", "file://"+page)
	if err != nil || again.Id != m.Id {
		t.Fatalf("opened twice is one material: %+v %v", again, err)
	}
	if list := h.list(); len(list) != 1 {
		t.Errorf("materials: %+v", list)
	}
	if names := entryNames(t, filepath.Join(h.workDir(), "2969-work-folder-in-the-project")); len(names) != 1 {
		t.Errorf("copied more than once: %v", names)
	}
	if notices := h.noticesSoFar(); len(notices) != 1 {
		t.Errorf("one entry for one file: %+v", notices)
	}
	// A page opened after it was copied by its answer finds the same material.
	h.answer(2969, page)
	if list := h.list(); len(list) != 1 {
		t.Errorf("named after being opened: %+v", list)
	}
}

func TestAnOpenedPageThatIsNotAMaterialIsRefused(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.context("block-1")
	data := h.write("data/config.json", "{}")
	env := h.write("data/.env", "TOKEN=1")
	tracked := h.writeAt(filepath.Join(h.project, "docs", "page.html"), "<title>Tracked</title>")
	h.git("add", "docs/page.html")
	for _, address := range []string{"https://example.com/page.html", "file://" + data, "file://" + env, "file://" + tracked, "file:///nowhere/page.html", "file://other-host/a/b.html"} {
		if m, err := h.r.OpenedPage("block-1", address); err == nil {
			t.Errorf("%s was kept: %+v", address, m)
		}
	}
	if len(h.list()) != 0 {
		t.Errorf("nothing was kept: %+v", h.list())
	}
	if _, err := os.Stat(h.workDir()); err == nil {
		t.Errorf("a work folder was made for nothing")
	}
	h.remote = true
	h.r.ForgetBlock("block-1")
	if _, err := h.r.OpenedPage("block-1", "file://"+h.write("a/b.html", "<title>B</title>")); err == nil {
		t.Errorf("a remote terminal's file was copied from this computer")
	}
}

func TestTheShownPageCommandNeedsTheTerminalAndIsItsOwn(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	l := &routeLink{r: h.r}
	term := localroute.Caller{IsLocalTerminal: true, BlockId: "block-1"}
	page := h.write("preview/index.html", "<title>Preview</title>")
	out, err := l.handle(molten.MaterialShownCommand, term, molten.MaterialsRequest{BlockId: "block-1", Target: "file://" + page})
	if err != nil {
		t.Fatal(err)
	}
	if m := out.(molten.Material); m.Source != molten.MaterialSourceOpened || m.Original == "" {
		t.Errorf("shown: %+v", m)
	}
	if _, err := l.handle(molten.MaterialShownCommand, term, molten.MaterialsRequest{BlockId: "block-2", Target: "file://" + page}); err == nil {
		t.Errorf("a terminal said a page for another terminal")
	}
	window := localroute.Caller{IsWindow: true, TabId: "tab-1"}
	if _, err := l.handle(molten.MaterialShownCommand, window, molten.MaterialsRequest{Target: "file://" + page}); err == nil {
		t.Errorf("a window said a page for no terminal")
	}
}

// What an agent declares with `molten material add` is copied into the work folder like what it names; what the
// developer brings is theirs and the project is not written for it.
func TestADeclaredFileIsCopiedIntoTheWorkFolderAndABroughtOneIsNot(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	declared := h.write("decl/report.md", "# Declared")
	brought := h.write("brought/other.md", "# Brought")
	m, err := h.r.Add("block-1", "", declared, "", "", false, molten.MaterialSourceDeclared)
	if err != nil || m.WorkFolder != "misc/2026-12-15" || m.Shown != realPath(t, declared) {
		t.Fatalf("declared: %+v %v", m, err)
	}
	b, err := h.r.Add("", "ws-1", brought, "", "", false, molten.MaterialSourceBrought)
	if err != nil || b.WorkFolder != "" || b.Original != realPath(t, brought) {
		t.Fatalf("brought: %+v %v", b, err)
	}
	if names := entryNames(t, filepath.Join(h.workDir(), "misc", "2026-12-15")); len(names) != 1 || names[0] != "report.md" {
		t.Errorf("the work folder holds only what the agent declared: %v", names)
	}
}

// Signal 7: a file an agent writes in the work folder is a material with the agent known, with no declaration.
func TestAFileAnAgentWritesInTheWorkFolderIsAMaterial(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, err := workfolder.Ensure(h.project, 2969, nil, workDay)
	if err != nil {
		t.Fatal(err)
	}
	shot := h.writeAt(filepath.Join(folder.Path, "after.png"), "PNG")
	config := h.writeAt(filepath.Join(folder.Path, "settings.json"), "{}")
	h.feed(checkpoint.MaterialFeed{Batch: companion.MaterialBatch{Seq: 2, SessionId: "s1", Ticket: 2969, Signals: []companion.MaterialSignal{
		{Seq: 1, Kind: companion.SignalWritten, Path: shot},
		{Seq: 2, Kind: companion.SignalWritten, Path: config},
	}}})
	list := h.list()
	if len(list) != 2 {
		t.Fatalf("both files are materials: %+v", list)
	}
	if m := byOriginal(t, list, shot); m.Source != molten.MaterialSourceWork || m.Agent != "Adrien" || m.Kind != molten.MaterialKindImage || m.Ticket != 2969 || m.Copy != molten.MaterialCopyKept {
		t.Errorf("the screenshot: %+v", m)
	}
	if m := byOriginal(t, list, config); m.Kind != molten.MaterialKindOther || m.Copy != molten.MaterialCopyType {
		t.Errorf("the settings file is listed, never copied: %+v", m)
	}
}

// The work folder as a source: every file is a material with its ticket; data files are listed as "Not copied: type";
// keys, secrets, hidden files and what git tracks are not materials.
func TestTheWorkFolderListsEveryFileGroupedByTicket(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	ticket, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	misc, _ := workfolder.Ensure(h.project, 0, nil, workDay)
	page := h.writeAt(filepath.Join(ticket.Path, "index.html"), `<title>Mockup</title><link href="style.css" rel="stylesheet">`)
	style := h.writeAt(filepath.Join(ticket.Path, "style.css"), "body{}")
	shot := h.writeAt(filepath.Join(ticket.Path, "shot.png"), "PNG")
	data := h.writeAt(filepath.Join(ticket.Path, "data.json"), "{}")
	conf := h.writeAt(filepath.Join(ticket.Path, "config.yaml"), "a: 1")
	toml := h.writeAt(filepath.Join(ticket.Path, "pyproject.toml"), "x = 1")
	notes := h.writeAt(filepath.Join(misc.Path, "notes.md"), "# Notes")
	loose := h.writeAt(filepath.Join(h.workDir(), "loose.md"), "# Loose")
	env := h.writeAt(filepath.Join(ticket.Path, ".env"), "TOKEN=1")
	key := h.writeAt(filepath.Join(ticket.Path, "server.pem"), "-----BEGIN PRIVATE KEY-----")
	hidden := h.writeAt(filepath.Join(ticket.Path, ".hidden.md"), "# Hidden")
	partial := h.writeAt(filepath.Join(ticket.Path, "shot2.png.tmp-123"), "PNG")
	tracked := h.writeAt(filepath.Join(ticket.Path, "tracked.md"), "# Tracked")
	h.git("add", "-f", "--", ".molten/work/2969/tracked.md")
	outside := h.write("outside/secret.md", "# Outside")
	if err := os.Symlink(outside, filepath.Join(ticket.Path, "link.md")); err != nil {
		t.Skip("no symbolic links")
	}

	changed, err := h.r.ScanWork(h.key(), h.project)
	if err != nil {
		t.Fatal(err)
	}
	list := h.list()
	if changed != 7 || len(list) != 7 {
		t.Fatalf("want 7 materials, got %d (%d changed): %+v", len(list), changed, list)
	}
	for _, path := range []string{env, key, hidden, partial, tracked, style, filepath.Join(ticket.Path, "link.md")} {
		for _, m := range list {
			if m.Original == realPath(t, path) {
				t.Errorf("%s is not a material: %+v", filepath.Base(path), m)
			}
		}
	}
	for _, m := range list {
		if m.Original == realPath(t, outside) {
			t.Errorf("a link out of the folder was followed: %+v", m)
		}
	}
	p := byOriginal(t, list, page)
	if p.Ticket != 2969 || p.WorkFolder != "2969" || p.Source != molten.MaterialSourceWork || p.Kind != molten.MaterialKindPage || p.Files != 1 || p.Copy != molten.MaterialCopyKept {
		t.Errorf("the page travels with its stylesheet: %+v", p)
	}
	if m := byOriginal(t, list, shot); m.Ticket != 2969 || m.Kind != molten.MaterialKindImage || m.Copy != molten.MaterialCopyKept {
		t.Errorf("the screenshot: %+v", m)
	}
	for _, path := range []string{data, conf, toml} {
		m := byOriginal(t, list, path)
		if m.Copy != molten.MaterialCopyType || m.Kind != molten.MaterialKindOther || len(m.Versions) != 0 || m.Ticket != 2969 || molten.MaterialForm(m) != "Not copied: type" {
			t.Errorf("%s is listed, never copied: %+v", filepath.Base(path), m)
		}
	}
	if m := byOriginal(t, list, notes); m.Ticket != 0 || m.WorkFolder != "misc/2026-12-15" || m.Copy != molten.MaterialCopyKept {
		t.Errorf("the misc folder has no ticket: %+v", m)
	}
	if m := byOriginal(t, list, loose); m.Ticket != 0 || m.WorkFolder != "" || m.Copy != molten.MaterialCopyKept {
		t.Errorf("a file at the root of the work folder: %+v", m)
	}
	if notices := h.noticesSoFar(); len(notices) != 7 {
		t.Errorf("one quiet entry for each file that arrived: %d", len(notices))
	}
}

// A pass reads only what changed: a file seen before and unchanged is not copied again and raises nothing.
func TestAWorkFolderReadAgainChangesOnlyWhatChanged(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	page := h.writeAt(filepath.Join(folder.Path, "index.html"), "<title>One</title>")
	h.writeAt(filepath.Join(folder.Path, "data.json"), "{}")
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 2 {
		t.Fatalf("first pass: %d %v", n, err)
	}
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 0 {
		t.Fatalf("second pass changes nothing: %d %v", n, err)
	}
	h.writeAt(page, "<title>One</title><p>and more</p>")
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 1 {
		t.Fatalf("third pass: %d %v", n, err)
	}
	list := h.list()
	if len(list) != 2 {
		t.Fatalf("still two materials: %+v", list)
	}
	if m := byOriginal(t, list, page); len(m.Versions) != 2 {
		t.Errorf("the changed page has a second version: %+v", m)
	}
	if notices := h.noticesSoFar(); len(notices) != 2 {
		t.Errorf("a change is no new file: %d entries", len(notices))
	}
}

// The files of the work folder count toward the limits, and nothing is evicted: a file that does not fit is kept as a
// reference.
func TestTheWorkFolderFilesCountTowardTheLimitsAndNothingIsEvicted(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.limits.ProjectCap = 3000
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	a := h.writeAt(filepath.Join(folder.Path, "a.md"), strings.Repeat("a", 2000))
	b := h.writeAt(filepath.Join(folder.Path, "b.md"), strings.Repeat("b", 2000))
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	list := h.list()
	ma, mb := byOriginal(t, list, a), byOriginal(t, list, b)
	if ma.Copy != molten.MaterialCopyKept || len(ma.Versions) != 1 || mb.Copy != molten.MaterialCopySpaceFull || len(mb.Versions) != 0 {
		t.Fatalf("the second file is kept as a reference: %+v / %+v", ma, mb)
	}
	if usage := h.r.store.Usage(h.key(), h.r.limits); usage.Project != 2000 {
		t.Errorf("usage: %+v", usage)
	}
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	if again := byOriginal(t, h.list(), a); len(again.Versions) != 1 || again.Copy != molten.MaterialCopyKept {
		t.Errorf("a pass evicted a copy: %+v", again)
	}
	// Files in the work folder are still files: they are on disk, and nothing was deleted from there.
	if _, err := os.Stat(b); err != nil {
		t.Errorf("a file of the work folder is gone: %v", err)
	}
}

// The secret detection and the forbidden names keep their rules in the work folder.
func TestTheSecretRulesHoldInTheWorkFolder(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	leak := h.writeAt(filepath.Join(folder.Path, "notes.md"), "# Notes\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n")
	h.writeAt(filepath.Join(folder.Path, ".env"), "TOKEN=1")
	h.writeAt(filepath.Join(folder.Path, "id_rsa"), "key")
	h.writeAt(filepath.Join(folder.Path, "deploy.key"), "key")
	h.writeAt(filepath.Join(folder.Path, ".env.md"), "# env")
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	list := h.list()
	if len(list) != 1 {
		t.Fatalf("only the note is listed, held back: %+v", list)
	}
	if m := byOriginal(t, list, leak); m.Copy != molten.MaterialCopySecret || len(m.Versions) != 0 {
		t.Errorf("a secret holds the copy: %+v", m)
	}
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 0 {
		t.Errorf("a secret file unchanged is not read again: %d %v", n, err)
	}
}

// A work folder that is a link out of the project is never read.
func TestAWorkFolderThatLeadsOutsideTheProjectIsNotRead(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	elsewhere := filepath.Join(t.TempDir(), "elsewhere")
	h.writeAt(filepath.Join(elsewhere, "work", "2969", "a.md"), "# A")
	if err := os.Symlink(elsewhere, filepath.Join(h.project, ".molten")); err != nil {
		t.Skip("no symbolic links")
	}
	if _, err := h.r.ScanWork(h.key(), h.project); err == nil {
		t.Errorf("the pass read a folder outside the project")
	}
	if len(h.list()) != 0 {
		t.Errorf("a file outside the project became a material: %+v", h.list())
	}
	if _, err := os.Stat(filepath.Join(elsewhere, "work", ".gitignore")); err == nil {
		t.Errorf("a .gitignore was written outside the project")
	}
	// The work folder itself a link: it is no folder of the project, and nothing is read through it.
	if err := os.Remove(filepath.Join(h.project, ".molten")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(h.project, ".molten"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(elsewhere, "work"), h.workDir()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.r.ScanWork(h.key(), h.project); err == nil || len(h.list()) != 0 {
		t.Errorf("nothing is read through a linked work folder: %v %+v", err, h.list())
	}
	if _, err := os.Stat(filepath.Join(elsewhere, "work", ".gitignore")); err == nil {
		t.Errorf("a .gitignore was written outside the project")
	}
}

// A work folder that is a link to another folder of the project is no work folder either: nothing is written into the
// folder it leads to, and nothing is read through it.
func TestAWorkFolderThatIsALinkInsideTheProjectIsNotReadOrWritten(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	src := filepath.Join(h.project, "src")
	h.writeAt(filepath.Join(src, "2969", "a.md"), "# A")
	if err := os.MkdirAll(filepath.Join(h.project, ".molten"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(src, h.workDir()); err != nil {
		t.Skip("no symbolic links")
	}
	if _, err := h.r.ScanWork(h.key(), h.project); err == nil {
		t.Errorf("the pass read a folder that is not the work folder")
	}
	if len(h.list()) != 0 {
		t.Errorf("a file of the project became a material: %+v", h.list())
	}
	if _, err := os.Stat(filepath.Join(src, ".gitignore")); err == nil {
		t.Errorf("a .gitignore was written into a folder of the project")
	}
	h.answer(2969, h.write("mockup/index.html", "<title>Mockup</title>"))
	if names := entryNames(t, src); len(names) != 1 || names[0] != "2969" {
		t.Errorf("a copy was written through the link: %v", names)
	}
	if got := entryNames(t, filepath.Join(src, "2969")); len(got) != 1 {
		t.Errorf("a copy was written through the link: %v", got)
	}
}

// A file that is not in a place where files get lost is the developer's own: it stays where it is, as a reference, and
// the repository's folder is not written for it. What sits in a temporary folder is copied; what an agent declares on
// purpose with `molten material add` is copied wherever it is.
func TestOnlyAFileThatMayBeLostIsCopiedIntoTheProject(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	lost := filepath.Join(filepath.Dir(h.dir), "lost")
	h.r.guard.temp = []string{lost, filepath.Join(realPath(t, filepath.Dir(h.dir)), "lost")}
	personal := h.write("docs/spec.md", "# Spec")
	scratch := h.writeAt(filepath.Join(lost, "mock.html"), "<title>Mock</title>")
	h.answer(2969, personal, scratch)
	list := h.list()
	if len(list) != 2 {
		t.Fatalf("both are materials: %+v", list)
	}
	kept := byOriginal(t, list, personal)
	if kept.Shown != "" || kept.WorkFolder != "" || kept.Original != realPath(t, personal) {
		t.Errorf("a file of the developer's own stays where it is: %+v", kept)
	}
	copied := false
	for _, m := range list {
		copied = copied || (m.Shown == realPath(t, scratch) && m.WorkFolder == "2969-work-folder-in-the-project")
	}
	if !copied {
		t.Errorf("a file in a temporary folder is copied into the work folder: %+v", list)
	}
	folder := filepath.Join(h.workDir(), "2969-work-folder-in-the-project")
	if names := entryNames(t, folder); len(names) != 1 || names[0] != "mock.html" {
		t.Errorf("only what may be lost is in the folder: %v", names)
	}

	declared, err := h.r.Add("block-1", "", personal, "", "", false, molten.MaterialSourceDeclared)
	if err != nil || declared.Shown != realPath(t, personal) || declared.WorkFolder == "" {
		t.Errorf("a file declared on purpose is copied wherever it is: %+v %v", declared, err)
	}
}

func TestAnOpenedPageOfTheDevelopersOwnFileIsAReferenceOnly(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.guard.temp = []string{filepath.Join(filepath.Dir(h.dir), "lost")}
	h.r.context("block-1")
	page := h.write("docs/page.html", "<title>Page</title>")
	m, err := h.r.OpenedPage("block-1", "file://"+page)
	if err != nil {
		t.Fatal(err)
	}
	if m.Shown != "" || m.WorkFolder != "" || m.Original != realPath(t, page) || m.Source != molten.MaterialSourceOpened {
		t.Errorf("kept where it is: %+v", m)
	}
	if _, err := os.Stat(filepath.Join(h.project, ".molten")); err == nil {
		t.Errorf("the project was written for a file of the developer's own")
	}
	if len(h.noticesSoFar()) != 0 {
		t.Errorf("nothing arrived in the work folder: %+v", h.noticesSoFar())
	}
}

// A pass that git does not answer reads nothing: a file it tracks must never be taken for a work file.
func TestAPassThatGitDoesNotAnswerReadsNothing(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	h.writeAt(filepath.Join(folder.Path, "a.md"), "# A")
	h.r.tracked = func(string) map[string]bool { return nil }
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 0 || len(h.list()) != 0 {
		t.Fatalf("git did not answer: %d %v %+v", n, err, h.list())
	}
	h.r.tracked = func(string) map[string]bool { return map[string]bool{} }
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 1 {
		t.Errorf("git answers: %d %v", n, err)
	}
}

// Every entry a pass looks at counts toward its limit, the hidden files and the folders it skips as well.
func TestEveryEntryAPassLooksAtCountsTowardItsLimit(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	for i := 0; i < 10; i++ {
		h.writeAt(filepath.Join(folder.Path, "aaa", fmt.Sprintf(".hidden-%d", i)), "x")
	}
	h.writeAt(filepath.Join(folder.Path, "zzz.md"), "# Last")
	h.r.scanLimit = 8
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 0 || len(h.list()) != 0 {
		t.Fatalf("the walk stopped at its limit, before the file: %d %v %+v", n, err, h.list())
	}
	h.r.scanLimit = 0
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 1 {
		t.Errorf("with the default limit the file is read: %d %v", n, err)
	}
	items := listWork(h.workDir(), map[string]bool{}, 3)
	if len(items) > 1 {
		t.Errorf("a limit of 3 entries lists at most one file here: %+v", items)
	}
}

// A file that found no room is not read again until it changes: a full registry would otherwise read every such file at
// each pass. Room is also checked before the files are read for secrets.
func TestAFileThatFoundNoRoomIsNotReadAgainUntilItChanges(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.limits.ProjectCap = 3000
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	a := h.writeAt(filepath.Join(folder.Path, "a.md"), strings.Repeat("a", 2000))
	b := h.writeAt(filepath.Join(folder.Path, "b.md"), strings.Repeat("b", 2000))
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	if byOriginal(t, h.list(), a).Copy != molten.MaterialCopyKept || byOriginal(t, h.list(), b).Copy != molten.MaterialCopySpaceFull {
		t.Fatalf("one fits and one does not: %+v", h.list())
	}
	h.r.limits.ProjectCap = 1 << 20
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 0 {
		t.Errorf("a file that did not change is not read again, whatever room there is now: %d %v", n, err)
	}
	if byOriginal(t, h.list(), b).Copy != molten.MaterialCopySpaceFull {
		t.Errorf("it stays a reference until the developer keeps it or it changes")
	}
	h.writeAt(b, strings.Repeat("b", 2100))
	if n, err := h.r.ScanWork(h.key(), h.project); err != nil || n != 1 {
		t.Fatalf("a changed file is read: %d %v", n, err)
	}
	if got := byOriginal(t, h.list(), b); got.Copy != molten.MaterialCopyKept || len(got.Versions) != 1 {
		t.Errorf("and kept when there is room: %+v", got)
	}
	if !settled(molten.Material{Copy: molten.MaterialCopySpaceFull}) || settled(molten.Material{Copy: molten.MaterialCopyFailed}) {
		t.Errorf("a full registry is settled, a failed copy is tried again")
	}
}

func TestRoomIsCheckedBeforeTheSecretScan(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.limits.ProjectCap = 50
	folder, _ := workfolder.Ensure(h.project, 2969, nil, workDay)
	leak := h.writeAt(filepath.Join(folder.Path, "notes.md"), "# Notes\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n")
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	m := byOriginal(t, h.list(), leak)
	if m.Copy != molten.MaterialCopySpaceFull || len(m.Versions) != 0 {
		t.Errorf("a full registry does not read the file to look for secrets: %+v", m)
	}
	h.r.limits.ProjectCap = 1 << 20
	h.writeAt(leak, "# Notes\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAAAAAAAAAAAAA\n-----END OPENSSH PRIVATE KEY-----\n")
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	if got := byOriginal(t, h.list(), leak); got.Copy != molten.MaterialCopySecret || len(got.Versions) != 0 {
		t.Errorf("with room, the secret rule holds: %+v", got)
	}
}

// Nothing the registry does touches the project's own .gitignore, and nothing of the work folder is ever committed.
func TestTheWorkFolderIsNeverCommitted(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	own := h.writeAt(filepath.Join(h.project, ".gitignore"), "node_modules/\n")
	h.git("add", ".gitignore")
	page := h.write("mockup/index.html", "<title>Mockup</title>")
	h.answer(2969, page)
	if _, err := h.r.ScanWork(h.key(), h.project); err != nil {
		t.Fatal(err)
	}
	if got := readText(t, own); got != "node_modules/\n" {
		t.Errorf("the project's .gitignore was touched: %q", got)
	}
	h.git("add", "-A")
	if staged := strings.TrimSpace(h.git("status", "--porcelain")); staged != "A  .gitignore" {
		t.Errorf("git sees more than the project's own file:\n%s", staged)
	}
}

// The notification of a file that arrives is quiet: stored already read, so it never opens a toast.
func TestTheEntryOfANewFileIsQuiet(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.answer(2969, h.write("mockup/index.html", "<title>Mockup</title>"))
	notices := h.noticesSoFar()
	if len(notices) != 1 {
		t.Fatalf("one entry: %+v", notices)
	}
	n := notices[0]
	if n.Source != NoticeSource || !n.Quiet || n.Kind == "error" || n.TitleText == nil || n.MessageText == nil || n.Title == "" || n.Message == "" {
		t.Fatalf("the entry: %+v", n)
	}
	if n.TitleText.Code != "materials.notice.title" || n.MessageText.Code != "materials.notice.workBy" || n.MessageText.Vars["agent"] != "Adrien" {
		t.Errorf("the words of the entry: %+v %+v", n.TitleText, n.MessageText)
	}
	update := molten.NotificationPublishUpdate(waveobj.MetaMapType{}, n, workDay, "n1")
	value, _ := update[molten.NotificationKeyPrefix+"n1"].(map[string]any)
	if value == nil || value["read"] != true {
		t.Errorf("the entry is stored already read, so no toast shows it: %+v", update)
	}
}

// A pass over the work folder is asked for no more than every few seconds by a window, once per request of the end of a
// turn, and one that comes while another runs makes it run again so no file written meanwhile is missed.
func TestAPassOverTheWorkFolderRunsOneAtATime(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	now := workDay
	h.r.now = func() time.Time { return now }
	var runs []func()
	h.r.spawn = func(fn func()) { runs = append(runs, fn) }
	passes := 0
	h.r.tracked = func(string) map[string]bool {
		passes++
		return map[string]bool{}
	}
	h.writeAt(filepath.Join(h.workDir(), "2969", "a.md"), "# A")

	h.r.scanSoon(h.key(), h.project, false)
	h.r.scanSoon(h.key(), h.project, false)
	h.r.scanSoon(h.key(), h.project, true)
	if len(runs) != 1 {
		t.Fatalf("one pass at a time: %d started", len(runs))
	}
	runs[0]()
	if passes != 2 {
		t.Errorf("a request that came while a pass ran made it run again: %d passes", passes)
	}
	if len(h.list()) != 1 {
		t.Errorf("the file was read: %+v", h.list())
	}
	h.r.scanSoon(h.key(), h.project, false)
	if len(runs) != 1 {
		t.Errorf("a window that asks again at once starts nothing: %d", len(runs))
	}
	now = now.Add(2 * workScanEvery)
	h.r.scanSoon(h.key(), h.project, false)
	if len(runs) != 2 {
		t.Errorf("a later look starts a pass: %d", len(runs))
	}
	runs[1]()
	h.r.scanSoon(h.key(), h.project, true)
	if len(runs) != 3 {
		t.Errorf("the end of a turn always asks: %d", len(runs))
	}
}

// The end of a turn reads the work folder: a file an agent wrote there without the registry being told is found.
func TestTheEndOfATurnReadsTheWorkFolder(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	h.r.context("block-1")
	h.writeAt(filepath.Join(h.workDir(), "2969", "found.md"), "# Found")
	h.feed(checkpoint.MaterialFeed{TurnEnded: true})
	if list := h.list(); len(list) != 1 || list[0].Ticket != 2969 {
		t.Errorf("the end of the turn read the folder: %+v", list)
	}
}

func TestStampOfAFileChangesWithItsSizeAndTime(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "a.md")
	if err := os.WriteFile(path, []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	files := []plannedFile{{src: path, rel: "a.md"}}
	first := stampOf(files)
	if first == "" || first != stampOf(files) {
		t.Fatalf("a stamp is stable: %q", first)
	}
	if err := os.WriteFile(path, []byte("one and more"), 0o644); err != nil {
		t.Fatal(err)
	}
	if stampOf(files) == first {
		t.Errorf("the stamp did not change with the file")
	}
}

// #2969, security review round 2. A stylesheet that moved on after its page was shown reaches the copy in the work folder
// and the version the app keeps at the end of the turn: an asset is replaced while it is still what MoltenTerm wrote.
func TestAShownPagesStylesheetFollowsItAtTheEndOfTheTurn(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	page := h.write("site/index.html", `<title>Site</title><link href="css/style.css" rel="stylesheet">`)
	h.write("site/css/style.css", "body{color:#333}")
	h.answer(2969, page)
	h.write("site/css/style.css", "body{color:#c00;margin:0}")
	h.feed(checkpoint.MaterialFeed{TurnEnded: true})
	copyDir := filepath.Join(h.workDir(), "2969-work-folder-in-the-project", "index")
	if got := readText(t, filepath.Join(copyDir, "css", "style.css")); got != "body{color:#c00;margin:0}" {
		t.Errorf("the copy's stylesheet is the current one: %q", got)
	}
	list := h.list()
	if len(list) != 1 {
		t.Fatalf("one page: %+v", list)
	}
	kept, err := h.r.store.Get("", list[0].Id)
	if err != nil || kept.CopyPath == "" {
		t.Fatalf("the kept version: %+v %v", kept, err)
	}
	if got := readText(t, filepath.Join(filepath.Dir(kept.CopyPath), "css", "style.css")); got != "body{color:#c00;margin:0}" {
		t.Errorf("the app's copy follows: %q", got)
	}
}

func TestAnAssetEditedInTheCopyIsKeptAtTheEndOfTheTurn(t *testing.T) {
	t.Parallel()
	h := makeHarness(t)
	h.repo()
	page := h.write("site/index.html", `<title>Site</title><link href="css/style.css" rel="stylesheet">`)
	h.write("site/css/style.css", "body{color:#333}")
	h.answer(2969, page)
	copied := filepath.Join(h.workDir(), "2969-work-folder-in-the-project", "index", "css", "style.css")
	h.writeAt(copied, "/* edited in the copy */")
	h.write("site/css/style.css", "body{color:#c00;margin:0}")
	h.feed(checkpoint.MaterialFeed{TurnEnded: true})
	if got := readText(t, copied); got != "/* edited in the copy */" {
		t.Errorf("an edit made in the copy is not written over: %q", got)
	}
}

// Not parallel: it sets the environment, as a hook of another repository does (Go runs the parallel tests once every
// serial one is over). The folders and their git are made first, since the helpers' own git would inherit what is set.
func TestAnInheritedGitDirNeverMakesGitAnswerForAnotherRepository(t *testing.T) {
	h := makeHarness(t)
	h.repo()
	tracked := h.writeAt(filepath.Join(h.workDir(), "9", "tracked.md"), "# tracked")
	h.git("add", "-f", "--", ".molten/work/9/tracked.md")
	h.git("commit", "-q", "-m", "track a work file")
	plain := h.writeAt(filepath.Join(h.project, "plain.md"), "# plain")
	other := makeHarness(t)
	other.repo()
	other.writeAt(filepath.Join(other.project, ".git", "info", "exclude"), "*.md\n")
	t.Setenv("GIT_DIR", filepath.Join(other.project, ".git"))
	t.Setenv("GIT_INDEX_FILE", filepath.Join(other.project, ".git", "index"))
	if got := gitTracked(h.project); !got[tracked] {
		t.Errorf("the project's own index says what it tracks, not another repository's: %v", got)
	}
	if gitOutside(plain) {
		t.Errorf("another repository's rules say nothing of this file")
	}
}
