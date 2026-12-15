// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package workfolder

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #2969, security review round 2: a refresh brings an asset of a copy up to date, but only while the asset is still what
// MoltenTerm wrote last time. The record at the root of the work folder keeps the hash of each file written.

type placedPage struct {
	project string
	folder  Folder
	pieces  []Piece
	main    string
	style   string
}

const styleKey = "42/index/css/style.css"

func placePage(t *testing.T) placedPage {
	t.Helper()
	project := gitRepo(t)
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	pieces := pagePieces(t)
	main, wrote, err := Place(f, pieces)
	if err != nil || !wrote {
		t.Fatalf("the page is placed: %v %v", wrote, err)
	}
	return placedPage{project: project, folder: f, pieces: pieces, main: main, style: filepath.Join(filepath.Dir(main), "css", "style.css")}
}

func (p placedPage) setSource(t *testing.T, piece int, content string) {
	t.Helper()
	if err := os.WriteFile(p.pieces[piece].Src, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func (p placedPage) recorded(t *testing.T, key string) string {
	t.Helper()
	var rec record
	if err := json.Unmarshal([]byte(readFile(t, filepath.Join(Root(p.project), RecordName))), &rec); err != nil {
		t.Fatalf("the record is JSON: %v", err)
	}
	return rec.Files[key]
}

func hexOf(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

func TestARefreshBringsAnAssetUpToDateWhileItIsWhatWasWritten(t *testing.T) {
	t.Parallel()
	p := placePage(t)
	if got := p.recorded(t, styleKey); got != hexOf("body{}") {
		t.Fatalf("Place keeps the hash of what it wrote: %q", got)
	}
	p.setSource(t, 1, "body{color:red}")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || !changed {
		t.Fatalf("the stylesheet moved on: %v %v", changed, err)
	}
	if got := readFile(t, p.style); got != "body{color:red}" {
		t.Errorf("the copy's stylesheet is the current one: %q", got)
	}
	if got := p.recorded(t, styleKey); got != hexOf("body{color:red}") {
		t.Errorf("the record follows what was written: %q", got)
	}
	p.setSource(t, 1, "body{color:blue}")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || !changed {
		t.Fatalf("and moved on again: %v %v", changed, err)
	}
	if got := readFile(t, p.style); got != "body{color:blue}" {
		t.Errorf("a second refresh follows too: %q", got)
	}
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || changed {
		t.Errorf("nothing moved: %v %v", changed, err)
	}
	for _, dir := range []string{filepath.Dir(p.style), Root(p.project)} {
		if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp-*")); len(left) != 0 {
			t.Errorf("a temporary file was left behind: %v", left)
		}
	}
	if err := IgnoredByGit(p.project, []string{".molten/work/" + RecordName}); err != nil {
		t.Errorf("git ignores the record: %v", err)
	}
	if status := strings.TrimSpace(runGit(t, p.project, "status", "--porcelain")); status != "" {
		t.Errorf("nothing of the work folder shows in git: %q", status)
	}
}

func TestARefreshKeepsAnAssetEditedInTheCopy(t *testing.T) {
	t.Parallel()
	p := placePage(t)
	if err := os.WriteFile(p.style, []byte("/* edited in the copy */"), 0o644); err != nil {
		t.Fatal(err)
	}
	p.setSource(t, 1, "body{color:red}")
	p.setSource(t, 0, "<p>a new page</p>")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || !changed {
		t.Fatalf("the page itself moved on: %v %v", changed, err)
	}
	if got := readFile(t, p.main); got != "<p>a new page</p>" {
		t.Errorf("the main file follows: %q", got)
	}
	if got := readFile(t, p.style); got != "/* edited in the copy */" {
		t.Errorf("an asset edited in the copy keeps its edit: %q", got)
	}
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || changed {
		t.Errorf("a second refresh changes nothing: %v %v", changed, err)
	}
	if got := readFile(t, p.style); got != "/* edited in the copy */" {
		t.Errorf("still the edit: %q", got)
	}
	if got := p.recorded(t, styleKey); got != hexOf("body{}") {
		t.Errorf("the record still says what MoltenTerm wrote, not what was edited: %q", got)
	}
}

func TestARefreshKeepsAnAssetOfACopyThatHasNoRecord(t *testing.T) {
	t.Parallel()
	p := placePage(t)
	if err := os.Remove(filepath.Join(Root(p.project), RecordName)); err != nil {
		t.Fatal(err)
	}
	p.setSource(t, 1, "body{color:red}")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || changed {
		t.Fatalf("nothing says the stylesheet is MoltenTerm's: %v %v", changed, err)
	}
	if got := readFile(t, p.style); got != "body{}" {
		t.Errorf("an asset nobody vouches for is kept: %q", got)
	}
	p.setSource(t, 0, "<p>2</p>")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || !changed {
		t.Fatalf("the main file still follows: %v %v", changed, err)
	}
	if got := p.recorded(t, "42/index/index.html"); got != hexOf("<p>2</p>") {
		t.Errorf("what a refresh writes is recorded: %q", got)
	}
}

func TestARefreshKeepsAnAssetWhenTheRecordIsNotReadable(t *testing.T) {
	t.Parallel()
	p := placePage(t)
	if err := os.WriteFile(filepath.Join(Root(p.project), RecordName), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	p.setSource(t, 1, "body{color:red}")
	if changed, err := Refresh(p.project, p.main, p.pieces); err != nil || changed {
		t.Fatalf("a record that says nothing vouches for nothing: %v %v", changed, err)
	}
	if got := readFile(t, p.style); got != "body{}" {
		t.Errorf("kept: %q", got)
	}
}

func TestARefreshNeverWritesThroughALinkedAsset(t *testing.T) {
	t.Parallel()
	p := placePage(t)
	outside := write(t, filepath.Join(t.TempDir(), "style.css"), "body{}")
	inside := write(t, filepath.Join(p.project, "src", "app.css"), "PROJECT CSS")
	for _, target := range []string{outside, inside} {
		want := readFile(t, target)
		if err := os.Remove(p.style); err != nil {
			t.Fatal(err)
		}
		linkTo(t, target, p.style)
		p.setSource(t, 1, "body{color:red}")
		if changed, err := Refresh(p.project, p.main, p.pieces); err == nil || changed || !strings.Contains(err.Error(), "is a link") {
			t.Fatalf("an asset that is a link is refused, whatever it leads to: %v %v", changed, err)
		}
		if got := readFile(t, target); got != want {
			t.Errorf("the file the link leads to was written: %q", got)
		}
		if info, err := os.Lstat(p.style); err != nil || info.Mode()&os.ModeSymlink == 0 {
			t.Errorf("the link is left as it is: %v %v", info, err)
		}
	}
}

func TestARecordThatIsALinkIsNeverWritten(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	outside := write(t, filepath.Join(t.TempDir(), "elsewhere.json"), "OUTSIDE")
	linkTo(t, outside, filepath.Join(Root(project), RecordName))
	pieces := pagePieces(t)
	main, wrote, err := Place(f, pieces)
	if err != nil || !wrote {
		t.Fatalf("the copy is made all the same: %v %v", wrote, err)
	}
	if got := readFile(t, outside); got != "OUTSIDE" {
		t.Errorf("the file the record leads to was written: %q", got)
	}
	if info, err := os.Lstat(filepath.Join(Root(project), RecordName)); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the link is left as it is: %v %v", info, err)
	}
	if err := os.WriteFile(pieces[1].Src, []byte("body{color:red}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if changed, err := Refresh(project, main, pieces); err != nil || changed {
		t.Errorf("nothing vouches for the stylesheet: %v %v", changed, err)
	}
}

func TestARecordThatGitTracksIsNeverWritten(t *testing.T) {
	t.Parallel()
	project := gitRepo(t)
	f, err := Ensure(project, 42, nil, testDay)
	if err != nil {
		t.Fatal(err)
	}
	const tracked = "{\"files\":{}}\n"
	path := trackedWork(t, project, ".molten/work/"+RecordName, tracked)
	if _, wrote, err := Place(f, pagePieces(t)); err != nil || !wrote {
		t.Fatalf("the copy is made: %v %v", wrote, err)
	}
	if got := readFile(t, path); got != tracked {
		t.Errorf("a file the project tracks was written over: %q", got)
	}
	if status := strings.TrimSpace(runGit(t, project, "status", "--porcelain")); status != "" {
		t.Errorf("the project's files are as committed: %q", status)
	}
}

// Not parallel: it takes the process's log, which every parallel test would write into.
func TestAnAssetKeptAsItIsIsSaidInTheDebugLog(t *testing.T) {
	p := placePage(t)
	if err := os.WriteFile(p.style, []byte("/* edited in the copy */"), 0o644); err != nil {
		t.Fatal(err)
	}
	p.setSource(t, 1, "body{color:red}")
	var out bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&out)
	t.Cleanup(func() { log.SetOutput(prev) })
	if _, err := Refresh(p.project, p.main, p.pieces); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), styleKey+" was edited in the copy") {
		t.Errorf("the log says which file was kept: %q", out.String())
	}
}
