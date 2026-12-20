// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentlinkwire"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// The pictures of `molten browser` (#3044): a screenshot or a zoom is a PNG file in a folder MoltenTerm keeps for the
// session, never bytes on the terminal and never a file of the project. They never pile up: the agent forgets them, or
// MoltenTerm deletes them 10 minutes after they were written, when the session ends, and at start. Every deletion path
// is tested on an injected clock: nothing here waits, and nothing compares a duration with the time a call took.

type pictureClock struct {
	lock sync.Mutex
	at   time.Time
}

func (c *pictureClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *pictureClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

// encodedPicture is a real JPEG or PNG of the size given, as base64 the way emain sends it.
func encodedPicture(mime string, width int, height int) string {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for x := 0; x < width; x++ {
		for y := 0; y < height; y++ {
			img.Set(x, y, color.RGBA{R: uint8(x * 4), G: uint8(y * 6), B: 90, A: 255})
		}
	}
	var out bytes.Buffer
	if mime == mimePng {
		png.Encode(&out, img)
	} else {
		jpeg.Encode(&out, img, nil)
	}
	return base64.StdEncoding.EncodeToString(out.Bytes())
}

type pictureWorld struct {
	*cliTerm
	env   *fakeEnv
	page  *fakePage
	root  string
	clock *pictureClock
	tab   int64
}

// makePictureWorld: the terminal term-a holds one tab on an allowed site, and MoltenTerm keeps its pictures in a folder
// of the test's, on a clock of the test's.
func makePictureWorld(t *testing.T) *pictureWorld {
	t.Helper()
	m, env, page := cliWorld(t)
	// Starts at the real time: the wait for the developer's answer measures its deadline from m.now with the real clock.
	clock := &pictureClock{at: time.Now()}
	m.now = clock.now
	env.cdpFn = func(key TabKey, method string, params any) (json.RawMessage, error) {
		if method != opCapture {
			return page.cdp(key, method, params)
		}
		args, _ := params.(map[string]any)
		mime := mimeJpeg
		if args["format"] == "png" {
			mime = mimePng
		}
		return json.Marshal(map[string]any{"data": encodedPicture(mime, 64, 40), "mimetype": mime, "width": 64, "height": 40})
	}
	root := filepath.Join(t.TempDir(), CaptureDirName)
	if err := m.UseCaptureDir(root); err != nil {
		t.Fatal(err)
	}
	term := &cliTerm{m: m, blockId: "term-a", token: "tok-a"}
	tab := createdTabId(t, term.call(mcpbrowser.ToolTabsCreate, `{"url":"https://docs.example/guide"}`))
	return &pictureWorld{cliTerm: term, env: env, page: page, root: root, clock: clock, tab: tab}
}

func (w *pictureWorld) args(extra string) string {
	return fmt.Sprintf(`{"tabId":%d,%s}`, w.tab, extra)
}

func (w *pictureWorld) shot(t *testing.T, forgetAfterRead bool) mcpbrowser.CliFile {
	t.Helper()
	r := w.m.CliCall(context.Background(), cliCaller(w.blockId), mcpbrowser.CliRequest{Token: w.token, Tool: mcpbrowser.ToolComputer,
		Args: json.RawMessage(w.args(`"action":"screenshot"`)), ForgetAfterRead: forgetAfterRead})
	if r.IsError || len(r.Files) != 1 {
		t.Fatalf("screenshot: %s %+v", text(r), r.Files)
	}
	return r.Files[0]
}

func (w *pictureWorld) forget(blockId string, token string, req mcpbrowser.CliForgetRequest) (mcpbrowser.CliForgetResult, error) {
	req.Token = token
	return w.m.CliForget(context.Background(), cliCaller(blockId), req)
}

func (w *pictureWorld) sessionId() string {
	info, _, _ := w.m.newestSessionOf(w.blockId)
	return info.id
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func filesUnder(t *testing.T, root string) []string {
	t.Helper()
	var rtn []string
	filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rtn = append(rtn, path)
		}
		return nil
	})
	return rtn
}

func TestScreenshotIsAPngFileOfTheSessionAndNeverBytesOnTheTerminal(t *testing.T) {
	w := makePictureWorld(t)
	r := w.call(mcpbrowser.ToolComputer, w.args(`"action":"screenshot"`))
	if r.IsError || len(r.Files) != 1 {
		t.Fatalf("screenshot: %s %+v", text(r), r.Files)
	}
	for _, c := range r.Content {
		if c.Type == mcpbrowser.ContentImage || c.Data != "" {
			t.Fatalf("the picture's bytes never go to the terminal: %+v", c)
		}
	}
	file := r.Files[0]
	if file.Mimetype != mimePng || filepath.Ext(file.Path) != ".png" || filepath.Dir(file.Path) != filepath.Join(w.root, w.sessionId()) {
		t.Fatalf("a PNG in the folder of the session: %+v", file)
	}
	data, err := os.ReadFile(file.Path)
	if err != nil || len(data) != file.Bytes {
		t.Fatalf("the file holds the %d bytes it says: %d %v", file.Bytes, len(data), err)
	}
	if cfg, err := png.DecodeConfig(bytes.NewReader(data)); err != nil || cfg.Width != 64 || cfg.Height != 40 {
		t.Fatalf("a JPEG capture is written as a real PNG: %+v %v", cfg, err)
	}
	if !strings.Contains(text(r), file.Path) || !strings.Contains(text(r), "molten browser forget") || !strings.Contains(text(r), "10 minutes") {
		t.Fatalf("the agent is told where the file is and how it goes: %s", text(r))
	}
	if runtime.GOOS != "windows" {
		fileInfo, _ := os.Stat(file.Path)
		dirInfo, _ := os.Stat(filepath.Dir(file.Path))
		if fileInfo.Mode().Perm() != 0o600 || dirInfo.Mode().Perm() != 0o700 {
			t.Fatalf("the developer alone reads a picture of a page: %v %v", fileInfo.Mode().Perm(), dirInfo.Mode().Perm())
		}
	}
	second := w.shot(t, false)
	if second.Path == file.Path || len(filesUnder(t, w.root)) != 2 {
		t.Fatalf("every picture is a file of its own: %v", filesUnder(t, w.root))
	}
}

func TestZoomIsAPngFileToo(t *testing.T) {
	w := makePictureWorld(t)
	r := w.call(mcpbrowser.ToolComputer, w.args(`"action":"zoom","region":[100,50,300,250]`))
	if r.IsError || len(r.Files) != 1 || r.Files[0].Mimetype != mimePng || filepath.Ext(r.Files[0].Path) != ".png" {
		t.Fatalf("zoom: %s %+v", text(r), r.Files)
	}
	if !strings.Contains(text(r), "(100, 50)-(300, 250)") {
		t.Fatalf("the zoom says which region it shows: %s", text(r))
	}
}

func TestABatchThatTakesPicturesKeepsThemAsFilesAndAFailedOneKeepsNone(t *testing.T) {
	w := makePictureWorld(t)
	ok := w.call(mcpbrowser.ToolBatch, fmt.Sprintf(`{"actions":[{"name":"computer","input":{"tabId":%d,"action":"screenshot"}},{"name":"computer","input":{"tabId":%d,"action":"screenshot"}}]}`, w.tab, w.tab))
	if ok.IsError || len(ok.Files) != 2 || len(filesUnder(t, w.root)) != 2 {
		t.Fatalf("both pictures of the batch are files: %s %+v", text(ok), ok.Files)
	}
	for _, c := range ok.Content {
		if c.Type == mcpbrowser.ContentImage {
			t.Fatalf("a batch prints no picture either: %+v", c)
		}
	}
	failed := w.call(mcpbrowser.ToolBatch, fmt.Sprintf(`{"actions":[{"name":"computer","input":{"tabId":%d,"action":"screenshot"}},{"name":"computer","input":{"tabId":%d,"action":"left_click","ref":"ref_999"}}]}`, w.tab, w.tab))
	if !failed.IsError || len(failed.Files) != 0 || len(filesUnder(t, w.root)) != 2 {
		t.Fatalf("a batch that failed leaves no file behind: %s %+v", text(failed), filesUnder(t, w.root))
	}
	if !strings.Contains(text(failed), mcpbrowser.ErrRefUnknown) {
		t.Fatalf("the failure is the tool's own: %s", text(failed))
	}
}

func TestWithoutAFolderAPictureIsRefusedAndNothingIsWritten(t *testing.T) {
	m, env, page := cliWorld(t)
	env.cdpFn = func(key TabKey, method string, params any) (json.RawMessage, error) {
		if method == opCapture {
			return json.Marshal(map[string]any{"data": encodedPicture(mimeJpeg, 8, 8), "mimetype": mimeJpeg, "width": 8, "height": 8})
		}
		return page.cdp(key, method, params)
	}
	term := &cliTerm{m: m, blockId: "term-a", token: "tok-a"}
	tab := createdTabId(t, term.call(mcpbrowser.ToolTabsCreate, `{"url":"https://docs.example/guide"}`))
	r := term.call(mcpbrowser.ToolComputer, fmt.Sprintf(`{"tabId":%d,"action":"screenshot"}`, tab))
	expectError(t, r, mcpbrowser.ErrPictureNotSaved)
	if len(r.Files) != 0 {
		t.Fatalf("no file: %+v", r.Files)
	}
}

func TestForgetDeletesThePicturesTheTerminalNames(t *testing.T) {
	w := makePictureWorld(t)
	one, two, three := w.shot(t, false), w.shot(t, false), w.shot(t, false)
	got, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{one.Path}})
	if err != nil || got.Forgotten != 1 || got.Gone != 0 || exists(one.Path) || !exists(two.Path) || !exists(three.Path) {
		t.Fatalf("one file goes: %+v %v", got, err)
	}
	got, err = w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{one.Path, two.Path}})
	if err != nil || got.Forgotten != 1 || got.Gone != 1 || exists(two.Path) || !exists(three.Path) {
		t.Fatalf("a file already gone is no error: %+v %v", got, err)
	}
	got, err = w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{All: true})
	if err != nil || got.Forgotten != 1 || exists(three.Path) || len(filesUnder(t, w.root)) != 0 {
		t.Fatalf("--all forgets what is left: %+v %v", got, err)
	}
	if _, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{}); err == nil || err.Error() != mcpbrowser.ErrForgetWhatNeeded {
		t.Fatalf("forgetting nothing says what to name: %v", err)
	}
}

func TestForgetNeverDeletesAFileThatIsNotAPictureOfTheTerminal(t *testing.T) {
	w := makePictureWorld(t)
	mine := w.shot(t, false)
	other := &cliTerm{m: w.m, blockId: "term-b", token: "tok-b"}
	tabB := createdTabId(t, other.call(mcpbrowser.ToolTabsCreate, `{"url":"https://docs.example/guide"}`))
	theirs := w.m.CliCall(context.Background(), cliCaller("term-b"), mcpbrowser.CliRequest{Token: "tok-b", Tool: mcpbrowser.ToolComputer,
		Args: json.RawMessage(fmt.Sprintf(`{"tabId":%d,"action":"screenshot"}`, tabB))})
	if theirs.IsError || len(theirs.Files) != 1 {
		t.Fatalf("the other terminal's picture: %s", text(theirs))
	}
	secret := filepath.Join(t.TempDir(), "PLANTED-SECRET.txt")
	if err := os.WriteFile(secret, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	inRoot := filepath.Join(w.root, "somebody-else", "PLANTED-OTHER.png")
	os.MkdirAll(filepath.Dir(inRoot), 0o700)
	os.WriteFile(inRoot, []byte("x"), 0o600)
	for _, path := range []string{secret, theirs.Files[0].Path, filepath.Join(w.root, "..", "..", "PLANTED-SECRET.txt"), w.root, filepath.Dir(mine.Path), "", "/"} {
		_, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{path}})
		if err == nil || err.Error() != mcpbrowser.ErrNotAPicture {
			t.Errorf("%q must be refused with the fixed sentence, which names no path: %v", path, err)
		}
	}
	if !exists(secret) || !exists(theirs.Files[0].Path) || !exists(mine.Path) || !exists(inRoot) {
		t.Fatalf("nothing was deleted by a refused forget")
	}
	if _, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{mine.Path, secret}}); err == nil || !exists(mine.Path) {
		t.Fatalf("a list holding a file that is not a picture is refused as a whole")
	}
}

func TestForgetAnswersOnlyTheTerminalsOwnToken(t *testing.T) {
	w := makePictureWorld(t)
	file := w.shot(t, false)
	for _, c := range []struct{ blockId, token string }{{"term-a", ""}, {"term-a", "forged"}, {"term-b", "tok-a"}, {"term-a", "tok-web"}} {
		if _, err := w.forget(c.blockId, c.token, mcpbrowser.CliForgetRequest{Files: []string{file.Path}}); err == nil || err.Error() != mcpbrowser.ErrNotInMoltenTerm {
			t.Errorf("%+v: %v", c, err)
		}
	}
	notLocal := cliCaller("term-a")
	notLocal.IsLocalTerminal = false
	if _, err := w.m.CliForget(context.Background(), notLocal, mcpbrowser.CliForgetRequest{Token: "tok-a", Files: []string{file.Path}}); err == nil {
		t.Errorf("a caller that is not a local terminal forgets nothing")
	}
	if !exists(file.Path) {
		t.Fatalf("the picture stayed")
	}
}

func TestForgetAfterReadDeletesThePictureAtACommandOnceItIsAMinuteOld(t *testing.T) {
	w := makePictureWorld(t)
	kept := w.shot(t, false)
	once := w.shot(t, true)
	if !exists(once.Path) {
		t.Fatalf("the picture is there to be read")
	}
	w.clock.advance(captureReadAge)
	other := &cliTerm{m: w.m, blockId: "term-b", token: "tok-b"}
	other.call(mcpbrowser.ToolTabsContext, `{}`)
	if !exists(once.Path) {
		t.Fatalf("another terminal's command is not the reading of it")
	}
	if r := w.call(mcpbrowser.ToolTabsContext, `{}`); r.IsError {
		t.Fatalf("list: %s", text(r))
	}
	if exists(once.Path) {
		t.Fatalf("a command of the terminal deletes it once it is a minute old")
	}
	if !exists(kept.Path) {
		t.Fatalf("a picture nobody asked to forget stays until it is forgotten or expires")
	}
}

// A sub-agent runs its commands with its lead's token, so a command of the terminal is not proof that the picture was
// read: the picture stays until it is a minute old, whatever commands run meanwhile, and the lifetime is the backstop.
func TestAParallelCommandDoesNotDeleteAPictureAskedToGoOnceReadBeforeItIsAMinuteOld(t *testing.T) {
	w := makePictureWorld(t)
	once := w.shot(t, true)
	kept := w.shot(t, false)
	for _, step := range []time.Duration{0, captureReadAge / 2, captureReadAge/2 - time.Second} {
		w.clock.advance(step)
		if r := w.call(mcpbrowser.ToolTabsContext, `{}`); r.IsError {
			t.Fatalf("list: %s", text(r))
		}
		gone := filepath.Join(filepath.Dir(kept.Path), "picture-9999.png")
		if _, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{gone}}); err != nil {
			t.Fatalf("forget of a picture that is gone: %v", err)
		}
		if !exists(once.Path) {
			t.Fatalf("a command of the terminal deleted the picture before it was a minute old (step %v)", step)
		}
	}
	w.clock.advance(time.Second)
	if r := w.call(mcpbrowser.ToolTabsContext, `{}`); r.IsError {
		t.Fatalf("list: %s", text(r))
	}
	if exists(once.Path) || !exists(kept.Path) {
		t.Fatalf("the command that runs a minute after the picture deletes it, and only it: %v %v", exists(once.Path), exists(kept.Path))
	}
}

func TestThePictureLineSaysWhenAPictureAskedToGoOnceReadGoes(t *testing.T) {
	line := pictureLine(mcpbrowser.CliFile{Path: "/data/picture-0001.png", Mimetype: mimePng, Bytes: 3}, true)
	for _, want := range []string{"/data/picture-0001.png", "once it is 1 minute old", "10 minutes at the latest"} {
		if !strings.Contains(line, want) {
			t.Errorf("the line lacks %q: %s", want, line)
		}
	}
}

func TestAPictureNobodyReadsGoesWithItsLifetimeEvenWhenNoCommandRuns(t *testing.T) {
	w := makePictureWorld(t)
	once := w.shot(t, true)
	w.clock.advance(captureTtl - time.Second)
	sweepPicturesOnce(w.m)
	if !exists(once.Path) {
		t.Fatalf("a picture one second short of its lifetime stays")
	}
	w.clock.advance(time.Second)
	sweepPicturesOnce(w.m)
	if exists(once.Path) {
		t.Fatalf("the lifetime is the backstop of a picture asked to go once read")
	}
}

func TestForgetAfterReadAlsoGoesWithTheForgetCommandAndTheNextPicture(t *testing.T) {
	w := makePictureWorld(t)
	first := w.shot(t, true)
	second := w.shot(t, true)
	if !exists(first.Path) || !exists(second.Path) {
		t.Fatalf("taking the next picture at once is not the reading of the first")
	}
	w.clock.advance(captureReadAge)
	third := w.shot(t, true)
	if exists(first.Path) || exists(second.Path) || !exists(third.Path) {
		t.Fatalf("taking the next picture is a command: the ones a minute old are read by now, the new one is not: %v %v %v",
			exists(first.Path), exists(second.Path), exists(third.Path))
	}
	w.clock.advance(captureReadAge)
	got, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{third.Path}})
	if err != nil || exists(third.Path) || got.Forgotten+got.Gone != 1 {
		t.Fatalf("forget after a read-and-forget picture: %+v %v", got, err)
	}
}

func TestAPictureExpiresTenMinutesAfterItWasWritten(t *testing.T) {
	w := makePictureWorld(t)
	old := w.shot(t, false)
	w.clock.advance(captureTtl - time.Second)
	later := w.shot(t, false)
	sweepPicturesOnce(w.m)
	if !exists(old.Path) || !exists(later.Path) {
		t.Fatalf("a picture one second short of its lifetime stays")
	}
	w.clock.advance(time.Second)
	sweepPicturesOnce(w.m)
	if exists(old.Path) || !exists(later.Path) {
		t.Fatalf("the sweeper deletes the picture at its lifetime and only that one: %v %v", exists(old.Path), exists(later.Path))
	}
	w.clock.advance(captureTtl)
	if r := w.call(mcpbrowser.ToolTabsContext, `{}`); r.IsError {
		t.Fatalf("list: %s", text(r))
	}
	if exists(later.Path) || len(filesUnder(t, w.root)) != 0 {
		t.Fatalf("a command sweeps too, whether or not the sweeper ran: %v", filesUnder(t, w.root))
	}
	if exists(filepath.Dir(later.Path)) {
		t.Fatalf("the folder of a session that holds no picture goes with its last one")
	}
}

func TestThePicturesGoWithTheSessionWhateverEndsIt(t *testing.T) {
	t.Run("the terminal closes", func(t *testing.T) {
		w := makePictureWorld(t)
		file := w.shot(t, false)
		w.env.lock.Lock()
		delete(w.env.blocks, "term-a")
		w.env.lock.Unlock()
		w.m.sweepCliSessions(context.Background())
		if exists(file.Path) || exists(filepath.Dir(file.Path)) {
			t.Fatalf("the session's folder is deleted with its pictures")
		}
	})
	t.Run("the developer stops the terminal's browser server", func(t *testing.T) {
		w := makePictureWorld(t)
		file := w.shot(t, false)
		original := cliGate
		t.Cleanup(func() { cliGate = original })
		cliGate = func(blockId string, server string) error { return fmt.Errorf("%s", agentlinkwire.ErrStopped) }
		expectError(t, w.call(mcpbrowser.ToolTabsContext, `{}`), agentlinkwire.ErrStopped)
		if exists(file.Path) || exists(filepath.Dir(file.Path)) {
			t.Fatalf("a Stop ends the session and its pictures")
		}
	})
	t.Run("the server of the agent disconnects", func(t *testing.T) {
		w := makePictureWorld(t)
		hello(t, w.m, "proc:mcp", "tok-a", "claude-code")
		file := w.shot(t, false)
		if sources := sessionsOf(w.m, "term-a"); len(sources) != 1 || sources[0] != "proc:mcp" {
			t.Fatalf("the commands run in the server's session: %v", sources)
		}
		w.m.EndSessionsForRoute("proc:mcp")
		if exists(file.Path) || exists(filepath.Dir(file.Path)) {
			t.Fatalf("the server's session ended with its pictures")
		}
	})
	t.Run("another session's pictures stay", func(t *testing.T) {
		w := makePictureWorld(t)
		mine := w.shot(t, false)
		other := &cliTerm{m: w.m, blockId: "term-b", token: "tok-b"}
		tabB := createdTabId(t, other.call(mcpbrowser.ToolTabsCreate, `{"url":"https://docs.example/guide"}`))
		theirs := w.m.CliCall(context.Background(), cliCaller("term-b"), mcpbrowser.CliRequest{Token: "tok-b", Tool: mcpbrowser.ToolComputer,
			Args: json.RawMessage(fmt.Sprintf(`{"tabId":%d,"action":"screenshot"}`, tabB))})
		w.env.lock.Lock()
		delete(w.env.blocks, "term-b")
		w.env.lock.Unlock()
		w.m.sweepCliSessions(context.Background())
		if !exists(mine.Path) || exists(theirs.Files[0].Path) {
			t.Fatalf("only the closed terminal's pictures go")
		}
	})
}

func TestAnEarlierRunsPicturesAreDeletedAtStart(t *testing.T) {
	root := filepath.Join(t.TempDir(), CaptureDirName)
	left := filepath.Join(root, "old-session", "picture-0007.png")
	if err := os.MkdirAll(filepath.Dir(left), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(left, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	m, _, _ := makeWorld(t)
	if err := m.UseCaptureDir(root); err != nil {
		t.Fatal(err)
	}
	if exists(left) || exists(filepath.Dir(left)) {
		t.Fatalf("what an earlier run left is deleted at start")
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		t.Fatalf("the folder is ready: %v", err)
	}
}

func TestStartNeverEmptiesAFolderItDidNotMake(t *testing.T) {
	notOurs := t.TempDir()
	precious := filepath.Join(notOurs, "precious.txt")
	if err := os.WriteFile(precious, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	m, _, _ := makeWorld(t)
	if err := m.UseCaptureDir(notOurs); err == nil {
		t.Fatalf("a folder that is not the pictures' is refused")
	}
	if !exists(precious) || m.captures.Load() != nil {
		t.Fatalf("nothing was deleted, and no store is kept")
	}
	sweepPicturesOnce(m)
	if !exists(precious) || m.captures.Load() != nil {
		t.Fatalf("a sweep that tries again refuses that folder too")
	}
}

func TestAFolderOfPicturesThatCouldNotBeMadeAtStartIsMadeAgainByTheNextSweep(t *testing.T) {
	parent := filepath.Join(t.TempDir(), "molten")
	if err := os.WriteFile(parent, []byte("in the way"), 0o600); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(parent, CaptureDirName)
	m, _, _ := makeWorld(t)
	if err := m.UseCaptureDir(root); err == nil || m.captures.Load() != nil {
		t.Fatalf("a folder that cannot be made leaves no store: %v", err)
	}
	sweepPicturesOnce(m)
	if m.captures.Load() != nil {
		t.Fatalf("the folder is still in the way: no store yet")
	}
	if err := os.Remove(parent); err != nil {
		t.Fatal(err)
	}
	sweepPicturesOnce(m)
	if m.captures.Load() == nil {
		t.Fatalf("the sweep makes the folder once nothing is in the way")
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		t.Fatalf("the folder is ready: %v", err)
	}
}

// The guards of the browser server hold on the command line's path, for the picture commands as for the others.

func TestAPictureOfATakenOverOrStoppedTabIsRefusedAndNothingIsWritten(t *testing.T) {
	w := makePictureWorld(t)
	info, _ := w.m.tab(w.sessionId(), w.tab)
	if err := w.m.Control("electron", ControlRequest{BlockId: info.key.PanelId, BrowserTabId: info.key.BrowserTabId, Action: ControlTakeOver}); err != nil {
		t.Fatalf("take over: %v", err)
	}
	expectError(t, w.call(mcpbrowser.ToolComputer, w.args(`"action":"screenshot"`)), mcpbrowser.ErrTakenOver)
	expectError(t, w.call(mcpbrowser.ToolComputer, w.args(`"action":"left_click","coordinate":[5,5]`)), mcpbrowser.ErrTakenOver)
	batch := w.call(mcpbrowser.ToolBatch, fmt.Sprintf(`{"actions":[{"name":"computer","input":{"tabId":%d,"action":"screenshot"}}]}`, w.tab))
	if !batch.IsError || !strings.Contains(text(batch), mcpbrowser.ErrTakenOver) {
		t.Fatalf("a batch is refused for the same tab: %s", text(batch))
	}
	if len(filesUnder(t, w.root)) != 0 {
		t.Fatalf("no picture of a tab the developer took over: %v", filesUnder(t, w.root))
	}
	if err := w.m.Control("tab:t1", ControlRequest{BlockId: info.key.PanelId, BrowserTabId: info.key.BrowserTabId, Action: ControlGiveBack}); err != nil {
		t.Fatalf("give back: %v", err)
	}
	if file := w.shot(t, false); !exists(file.Path) {
		t.Fatalf("Give back resumes the commands")
	}
	if err := w.m.Control("tab:t1", ControlRequest{BlockId: info.key.PanelId, BrowserTabId: info.key.BrowserTabId, Action: ControlStop}); err != nil {
		t.Fatalf("stop: %v", err)
	}
	expectError(t, w.call(mcpbrowser.ToolComputer, w.args(`"action":"screenshot"`)), mcpbrowser.ErrStopped)
}

func TestAPictureIsOfTheTerminalsOwnTabsOnly(t *testing.T) {
	w := makePictureWorld(t)
	other := &cliTerm{m: w.m, blockId: "term-b", token: "tok-b"}
	expectError(t, other.call(mcpbrowser.ToolComputer, w.args(`"action":"screenshot"`)), mcpbrowser.ErrNotYourTab)
	expectError(t, other.call(mcpbrowser.ToolComputer, w.args(`"action":"zoom","region":[0,0,10,10]`)), mcpbrowser.ErrNotYourTab)
	if len(filesUnder(t, w.root)) != 0 {
		t.Fatalf("no picture of a tab that is another terminal's: %v", filesUnder(t, w.root))
	}
}

func TestAPictureOfASiteAsksTheDeveloperFirstAndAnswerNoWritesNothing(t *testing.T) {
	w := makePictureWorld(t)
	w.m.permissionTimeout = time.Minute
	w.m.permissionPoll = 20 * time.Millisecond
	w.page.lock.Lock()
	w.page.goTo("https://other.example/")
	w.page.lock.Unlock()
	info, _ := w.m.tab(w.sessionId(), w.tab)
	pending := make(chan mcpbrowser.CallResult, 1)
	go func() { pending <- w.call(mcpbrowser.ToolComputer, w.args(`"action":"screenshot"`)) }()
	var prompt *PermissionPrompt
	var early *mcpbrowser.CallResult
	deadline := time.Now().Add(30 * time.Second)
	for prompt == nil && early == nil && time.Now().Before(deadline) {
		select {
		case r := <-pending:
			early = &r
			continue
		default:
		}
		for _, tab := range w.m.panelState(info.key.PanelId).Tabs {
			if tab.BrowserTabId == info.key.BrowserTabId && tab.Permission != nil {
				prompt = tab.Permission
			}
		}
		if prompt == nil {
			time.Sleep(5 * time.Millisecond)
		}
	}
	if early != nil {
		t.Fatalf("the call returned before asking the developer: %s", text(*early))
	}
	if prompt == nil || prompt.Site != "other.example" {
		t.Fatalf("the first picture on a site asks the developer: %+v", prompt)
	}
	err := w.m.Answer(wshutil.ElectronRoute, AnswerRequest{BlockId: info.key.PanelId, BrowserTabId: info.key.BrowserTabId, RequestId: prompt.RequestId, Decision: DecisionDismiss})
	if err != nil {
		t.Fatalf("answer: %v", err)
	}
	select {
	case r := <-pending:
		expectError(t, r, mcpbrowser.ErrSiteNotAllowed)
	case <-time.After(30 * time.Second):
		t.Fatalf("the call did not return")
	}
	if len(filesUnder(t, w.root)) != 0 {
		t.Fatalf("a refused site leaves no picture: %v", filesUnder(t, w.root))
	}
}

func TestPictureErrorsNeverEchoWhatThePageOrTheCallerSaid(t *testing.T) {
	w := makePictureWorld(t)
	w.page.titles["https://docs.example/guide"] = "PLANTED-TITLE"
	w.page.text = "PLANTED-TEXT"
	_, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{"/PLANTED-PATH/secret.png"}})
	if err == nil || strings.Contains(err.Error(), "PLANTED") {
		t.Fatalf("a refused forget names no path: %v", err)
	}
	r := w.call(mcpbrowser.ToolComputer, w.args(`"action":"zoom","region":[5000,5000,6000,6000]`))
	if !r.IsError || strings.Contains(text(r), "PLANTED") {
		t.Fatalf("a tool's refusal holds no page content: %s", text(r))
	}
	sink := &logSink{}
	w.m.logf = sink.logf
	file := w.shot(t, false)
	w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{file.Path}})
	logs := sink.all()
	if strings.Contains(logs, "PLANTED") || strings.Contains(logs, file.Path) || strings.Contains(logs, "tok-a") {
		t.Fatalf("the log holds a page's text, a path or a token:\n%s", logs)
	}
}

func TestForgetStillWorksWhileTheDeveloperHasStoppedTheBrowserServer(t *testing.T) {
	w := makePictureWorld(t)
	file := w.shot(t, false)
	original := cliGate
	t.Cleanup(func() { cliGate = original })
	cliGate = func(blockId string, server string) error { return fmt.Errorf("%s", agentlinkwire.ErrStopped) }
	got, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{file.Path}})
	if err != nil || got.Forgotten != 1 || exists(file.Path) {
		t.Fatalf("what the terminal took can always be deleted: %+v %v", got, err)
	}
}

func TestAForgetThatRefusesAFileDeletesNone(t *testing.T) {
	w := makePictureWorld(t)
	file := w.shot(t, false)
	outside := filepath.Join(t.TempDir(), "x.png")
	if _, err := w.forget("term-a", "tok-a", mcpbrowser.CliForgetRequest{Files: []string{file.Path, outside}, All: true}); err == nil {
		t.Fatalf("a file that is not a picture refuses the whole request")
	}
	if !exists(file.Path) {
		t.Fatalf("the picture before the refused file is still there")
	}
}
