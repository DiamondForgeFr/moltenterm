// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const releaseNotesLanguagesPipeline = `{"schema":1,"name":"fixture","versions":{"notes":"releases/{tag}.md","notelanguages":["fr"]},"release":{
	"rc":[
		{"id":"warm","title":"Warm","phase":"prepare","run":"echo warm"},
		{"id":"draft","title":"Prepare the cut","phase":"cut","run":"mkdir -p out && echo 'notes for {tag}' > out/{tag}.md && echo 'notes de {tag}' > out/{tag}.fr.md && echo '▶ notes: out/{tag}.md'"},
		{"id":"half","title":"Prepare half of the cut","phase":"cut","run":"mkdir -p out && echo 'notes for {tag}' > out/{tag}.md && echo '▶ notes: out/{tag}.md'"}],
	"public":[{"id":"cut","title":"Cut","phase":"cut","run":"git tag {tag}"}]}}`

// #2834: the release panel edits the notes of every language the project declares, each in its own file beside the
// reference notes.
func TestReleaseNotesAreReadAndSavedByLanguage(t *testing.T) {
	t.Parallel()
	r, dir := makeReleaseFixture(t, releaseNotesLanguagesPipeline)
	r.git = withoutGh
	start := startRelease(t, r, dir, ReleaseChannelRc, "v1.0.0-1")
	waitRun(t, r, dir, start.Run.Id)
	runStep(t, r, dir, "v1.0.0-1", "draft")

	facts, err := r.ReleaseFactsOf(dir)
	if err != nil || strings.Join(facts.NoteLanguages, ",") != "fr" || facts.Notes != filepath.Join(dir, "out", "v1.0.0-1.md") {
		t.Fatalf("facts: %+v %v", facts, err)
	}
	french, err := r.ReadReleaseNotesIn(dir, "v1.0.0-1", "fr")
	if err != nil || french.Path != filepath.Join(dir, "out", "v1.0.0-1.fr.md") || french.Text != "notes de v1.0.0-1\n" {
		t.Fatalf("French notes: %+v %v", french, err)
	}
	if english, err := r.ReadReleaseNotesIn(dir, "v1.0.0-1", ""); err != nil || english.Text != "notes for v1.0.0-1\n" {
		t.Fatalf("English notes: %+v %v", english, err)
	}
	if err := r.SaveReleaseNotesIn(dir, "v1.0.0-1", "édité", "fr"); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(french.Path); string(data) != "édité\n" {
		t.Fatalf("saved French notes: %q", data)
	}
	if data, _ := os.ReadFile(facts.Notes); string(data) != "notes for v1.0.0-1\n" {
		t.Fatalf("the English notes changed with the French ones: %q", data)
	}
	if _, err := r.ReadReleaseNotesIn(dir, "v1.0.0-1", "de"); err == nil || !strings.Contains(err.Error(), "not a language of this project's release notes") {
		t.Fatalf("a language the project does not declare was read: %v", err)
	}
	if err := r.SaveReleaseNotesIn(dir, "v1.0.0-1", "x", "../../etc/passwd"); err == nil {
		t.Fatal("a language that is a path was saved")
	}
}

func TestReleaseNotesOfAMissingLanguageAreNotMadeUpAndNeverWrittenThroughALink(t *testing.T) {
	t.Parallel()
	r, dir := makeReleaseFixture(t, releaseNotesLanguagesPipeline)
	r.git = withoutGh
	start := startRelease(t, r, dir, ReleaseChannelRc, "v1.0.0-1")
	waitRun(t, r, dir, start.Run.Id)
	runStep(t, r, dir, "v1.0.0-1", "half")
	if _, err := r.ReadReleaseNotesIn(dir, "v1.0.0-1", "fr"); err == nil || !strings.Contains(err.Error(), "No public notes in fr") && !strings.Contains(err.Error(), "no public notes in fr") {
		t.Fatalf("a language with no file was read: %v", err)
	}
	if err := r.SaveReleaseNotesIn(dir, "v1.0.0-1", "x", "fr"); err == nil {
		t.Fatal("a language with no file was created by a save")
	}
	if _, err := os.Stat(filepath.Join(dir, "out", "v1.0.0-1.fr.md")); err == nil {
		t.Fatal("the save created the file")
	}

	victim := filepath.Join(t.TempDir(), "victim.md")
	if err := os.WriteFile(victim, []byte("the user's own file\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, filepath.Join(dir, "out", "v1.0.0-1.fr.md")); err != nil {
		t.Fatal(err)
	}
	if err := r.SaveReleaseNotesIn(dir, "v1.0.0-1", "edited", "fr"); err == nil {
		t.Fatal("the French notes were written through a link")
	}
	if data, _ := os.ReadFile(victim); string(data) != "the user's own file\n" {
		t.Fatalf("the file behind the link was overwritten: %q", data)
	}
}
