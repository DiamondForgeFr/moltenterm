// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func resumeNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	slices.Sort(names)
	return names
}

// #3108: each resume has a file of its own. Two resumes in a row never share one, so the session of the first reads its
// brainstorm even when the second came before it read the file; moving on takes none away; a forget takes the ones of that
// brainstorm and no other; a file the old way wrote (one for all) is never named, read or overwritten.
func TestEachResumeHasAFileOfItsOwn(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s, brokk := f.serviceWithBrokk(t)
	testTrash(t, f.store)
	kids := saveIdea(t, f.store, "A safe video app for children", 400)
	budget := saveIdea(t, f.store, "A family budget", 500)
	if err := os.MkdirAll(brokk, 0o700); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(brokk, LegacyResumeFile)
	legacyText := resumeMarker + "someone-else -->\n# Brainstorm resumed: Another one\n"
	if err := os.WriteFile(legacy, []byte(legacyText), 0o600); err != nil {
		t.Fatal(err)
	}

	first := s.Load(SlugRequest{Slug: kids.Info.Slug})
	second := s.Load(SlugRequest{Slug: budget.Info.Slug})
	again := s.Load(SlugRequest{Slug: kids.Info.Slug})
	files := []string{first.ResumeFile, second.ResumeFile, again.ResumeFile}
	for _, name := range files {
		if !IsResumeFile(name) || name == LegacyResumeFile {
			t.Fatalf("a load named %q, want a file of its own", name)
		}
	}
	if first.ResumeFile == again.ResumeFile || first.ResumeFile == second.ResumeFile || second.ResumeFile == again.ResumeFile {
		t.Fatalf("two resumes share a file: %v", files)
	}
	for i, want := range []string{"A safe video app for children", "A family budget", "A safe video app for children"} {
		if text := readText(t, filepath.Join(brokk, files[i])); !strings.Contains(text, want) {
			t.Errorf("the file of resume %d is not about %q:\n%s", i, want, text)
		}
	}
	if got := readText(t, legacy); got != legacyText {
		t.Errorf("the file every resume used to share was written again:\n%s", got)
	}

	// Another brainstorm's forget takes its own files only.
	other := saveIdea(t, f.store, "A garden planner", 300)
	s.Delete(DeleteRequest{Slug: other.Info.Slug, Id: other.Info.Id})
	if got := resumeNames(t, brokk); len(got) != 4 {
		t.Errorf("a forget of another brainstorm left %v", got)
	}
	// Its own takes every file of every resume of it, and nothing else.
	if got := s.Delete(DeleteRequest{Slug: kids.Info.Slug, Id: kids.Info.Id}); got.Error != "" {
		t.Fatalf("forget: %+v", got)
	}
	remaining := resumeNames(t, brokk)
	if want := []string{LegacyResumeFile, second.ResumeFile}; !slices.Equal(remaining, sortedCopy(want)) {
		t.Errorf("after the forget: %v, want %v", remaining, sortedCopy(want))
	}
}

func sortedCopy(names []string) []string {
	rtn := append([]string{}, names...)
	slices.Sort(rtn)
	return rtn
}

// #3108: nothing but a resume brief MoltenTerm wrote is ever removed through the names of his sessions or the sweep of the
// start, and the sweep takes every one of them, the shared one of the old way included.
func TestOnlyTheResumeBriefsMoltenTermWroteAreRemoved(t *testing.T) {
	t.Parallel()
	brokk := filepath.Join(t.TempDir(), BrokkFolderName)
	saved := Saved{Info: Info{Id: "abc123", Title: "An idea"}}
	mine, err := WriteResume(brokk, saved)
	if err != nil {
		t.Fatal(err)
	}
	other, err := WriteResume(brokk, saved)
	if err != nil {
		t.Fatal(err)
	}
	// Looks like one, with no marker of MoltenTerm: his own file or the developer's.
	handmade := ResumePrefix + "abc123-0123456789abcdef" + resumeSuffix
	if err := os.WriteFile(filepath.Join(brokk, handmade), []byte("# Notes of the developer\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(brokk, "notes.md"), []byte("# Notes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(brokk, LegacyResumeFile), []byte(resumeMarker+"abc123 -->\n# Brainstorm resumed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(filepath.Dir(brokk), "outside.md")
	if err := os.WriteFile(outside, []byte(resumeMarker+"abc123 -->\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := RemoveResumeFiles(brokk, []string{mine, handmade, "notes.md", "../outside.md", "", "."}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{handmade, "notes.md", other, LegacyResumeFile} {
		if _, err := os.Stat(filepath.Join(brokk, name)); err != nil {
			t.Errorf("%s was removed: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(brokk, mine)); !os.IsNotExist(err) {
		t.Errorf("the file named is still there: %v", err)
	}
	if _, err := os.Stat(outside); err != nil {
		t.Errorf("a name that leaves his folder reached %s: %v", outside, err)
	}

	if err := SweepResumes(brokk); err != nil {
		t.Fatal(err)
	}
	if got, want := resumeNames(t, brokk), sortedCopy([]string{handmade, "notes.md"}); !slices.Equal(got, want) {
		t.Errorf("after the sweep: %v, want %v: every brief MoltenTerm wrote goes, and nothing else", got, want)
	}
}

// #3108: a resume brief is never taken for another brainstorm's: the name carries the brainstorm and the resume, and only
// names of that shape are resume briefs.
func TestOnlyANameMoltenTermMakesIsAResumeBrief(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]bool{
		ResumePrefix + "abc123-0123456789abcdef" + resumeSuffix: true,
		ResumePrefix + "a-b-c-0123456789abcdef" + resumeSuffix:  true,
		ResumePrefix + "-0123456789abcdef" + resumeSuffix:       true,
		LegacyResumeFile:                                              false,
		ResumePrefix + "abc123" + resumeSuffix:                        false,
		ResumePrefix + "abc123-0123456789abcdeg" + resumeSuffix:       false,
		ResumePrefix + "abc/123-0123456789abcdef" + resumeSuffix:      false,
		ResumePrefix + "../abc-0123456789abcdef" + resumeSuffix:       false,
		"x" + ResumePrefix + "abc123-0123456789abcdef" + resumeSuffix: false,
		ResumePrefix + "abc123-0123456789abcdef.md.bak":               false,
	} {
		if got := IsResumeFile(name); got != want {
			t.Errorf("IsResumeFile(%q) = %v, want %v", name, got, want)
		}
	}
}

// #3108 (second review, N6): a late answer applied to the brainstorm reopened since (A, B, A) writes its resume brief again,
// in a file of its own that holds the answer, and the file the load wrote stays for the session that may still read it; a
// block that would begin another idea is kept out, as for a brainstorm left, and its words are kept.
func TestALateAnswerAppliedToTheReopenedBrainstormWritesItsBriefAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s, brokk := f.serviceWithBrokk(t)
	opened := s.Turn(openingTurn())
	swap := opened.State.Swap
	first := opened.State.Brainstorm
	if got := s.New(); got.Error != "" {
		t.Fatalf("the other idea: %+v", got)
	}
	second := block(centre("pet-app", "An app to find a lost pet"))
	if got := s.Turn(TurnRequest{Key: "p1", You: "A pet app.", Brokk: "Who looks?", Block: &second, At: 1500}); !got.Applied || !got.Saved {
		t.Fatalf("the second brainstorm: %+v", got)
	}
	loaded := s.Load(SlugRequest{Slug: first.Slug})
	if loaded.Error != "" || !IsResumeFile(loaded.ResumeFile) {
		t.Fatalf("the way back: %+v", loaded)
	}

	more := block(add("eleven-fourteen", KindAnswer, "From 11 to 14", "ages"))
	late := TurnRequest{Key: "t7", You: "From 11 to 14.", Brokk: "Understood.", Block: &more, At: 3000, Swap: &swap, Late: true, Slug: first.Slug}
	got := s.Turn(late)
	if !got.Resumed || !got.Saved || !got.ResumeBrief || !IsResumeFile(got.ResumeFile) || got.ResumeFile == loaded.ResumeFile {
		t.Fatalf("the late answer of the reopened brainstorm: %+v, want it applied, saved, and a brief of its own", got)
	}
	if text := readText(t, filepath.Join(brokk, got.ResumeFile)); !strings.Contains(text, "Understood.") || !strings.Contains(text, "`eleven-fourteen`") {
		t.Errorf("the brief written again does not hold the answer:\n%s", text)
	}
	if text := readText(t, filepath.Join(brokk, loaded.ResumeFile)); strings.Contains(text, "Understood.") {
		t.Errorf("the brief of the load was changed:\n%s", text)
	}

	// A block that begins another idea never reaches the brainstorm reopened; its words do.
	newIdea := block(centre("another", "Something else entirely"))
	nodes := len(s.State().Graph.Nodes)
	skipped := s.Turn(TurnRequest{Key: "t8", You: "Another thing.", Brokk: "A new idea.", Block: &newIdea, At: 3100, Swap: &swap, Late: true, Slug: first.Slug})
	if skipped.Applied || !skipped.Saved || !skipped.Resumed {
		t.Errorf("a late answer with a block that begins another idea: %+v, want its words kept and no block applied", skipped)
	}
	if after := s.State(); len(after.Graph.Nodes) != nodes || after.Graph.Centre != "kids-video" {
		t.Errorf("the reopened brainstorm took the other idea: %+v", after.Graph)
	}
}

// #3108 (second review, N3): wavesrv tells "nothing to keep" apart from "the write failed". An answer of a brainstorm left
// before its first central idea has no folder to go to: it is nothing to keep, not a failure; a write that fails is one.
func TestNothingToKeepIsNoFailedWrite(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	swap := s.State().Swap
	s.New()
	nothing := s.Turn(TurnRequest{Key: "n1", You: "Hello.", Brokk: "Hi.", At: 1000, Swap: &swap})
	if !nothing.Stale || nothing.Saved || nothing.Failed {
		t.Errorf("an answer of a brainstorm with no folder: %+v, want stale, not saved, and no failed write", nothing)
	}

	fresh := s.State().Swap
	before := s.Turn(TurnRequest{Key: "n0", You: "Hello again.", Brokk: "Hi again.", At: 1100, Swap: &fresh})
	if before.Saved || before.Failed || before.Stale {
		t.Errorf("an answer before the first central idea: %+v, want nothing kept and no failed write", before)
	}

	opened := s.Turn(openingTurn())
	if !opened.Saved || opened.Failed {
		t.Fatalf("the answer that opened the brainstorm: %+v", opened)
	}
	if err := os.RemoveAll(opened.State.Brainstorm.Dir); err != nil {
		t.Fatal(err)
	}
	more := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	failed := s.Turn(TurnRequest{Key: "n2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000})
	if failed.Saved || !failed.Failed {
		t.Errorf("an answer whose write failed: %+v, want it said as a failed write", failed)
	}
}
