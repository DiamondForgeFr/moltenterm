// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"path/filepath"
	"strings"
	"testing"
)

const brief = "brainstorm-resume-forge-notes-0123456789abcdef.md"

// #3108 (round 4 of the trial): a conversation saved before the page stopped keeping the resume lead as the developer's
// words gives it up when it is read, on an exact match of the sentence MoltenTerm wrote, in English and in French. Nothing
// else is taken: not a word of his, not the "Brainstorm:" a new idea began with, not a lead that names no file MoltenTerm
// writes.
func TestAConversationSavedWithTheResumeLeadGivesItUpWhenRead(t *testing.T) {
	t.Parallel()
	store, _ := makeTestStore(t)
	saved, err := store.Create("Forge notes", 1000)
	if err != nil {
		t.Fatal(err)
	}
	saved.Graph = sampleGraph(t)
	cases := []struct{ saved, want string }{
		{"Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. and the cats?", "and the cats?"},
		{"Brainstorm repris\u00a0: «\u00a0Notes de forge\u00a0». Son brief est le fichier " + brief + " de votre dossier. et les chats ?", "et les chats ?"},
		{"Brainstorm resumed: “Forge notes”. and the dogs?", "and the dogs?"},
		{"Brainstorm repris\u00a0: «\u00a0Notes\u00a0». et les chiens ?", "et les chiens ?"},
		{"Brainstorm resumed: “Quote “nested” notes”. Its brief is the file brainstorm-resume.md in your folder. next?", "next?"},
		{"Brainstorm: a video app for kids", "Brainstorm: a video app for kids"},
		{"Brainstorm resumed: “Forge notes”. Its brief is the file ../secret.md in your folder. and?", "Brainstorm resumed: “Forge notes”. Its brief is the file ../secret.md in your folder. and?"},
		{"Please say \"Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder.\" back", "Please say \"Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder.\" back"},
		{"Please read: Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. then say", "Please read: Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. then say"},
		{"Please read: Brainstorm resumed: “Forge notes”. then say", "Please read: Brainstorm resumed: “Forge notes”. then say"},
		{"Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. ", "Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. "},
		{"just what I typed", "just what I typed"},
	}
	for i, c := range cases {
		saved.Turns = append(saved.Turns, Turn{Turn: i + 1, At: 1000, Role: RoleYou, Text: c.saved}, Turn{Turn: i + 1, At: 1000, Role: RoleBrokk, Text: c.saved})
	}
	if err := store.Save(saved); err != nil {
		t.Fatal(err)
	}
	back, err := store.Load(saved.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(back.Turns) != 2*len(cases) {
		t.Fatalf("%d turns read, want %d", len(back.Turns), 2*len(cases))
	}
	for i, c := range cases {
		if got := back.Turns[2*i]; got.Text != c.want {
			t.Errorf("his turn %q read as %q, want %q", c.saved, got.Text, c.want)
		}
		if got := back.Turns[2*i+1]; got.Text != c.saved {
			t.Errorf("Brokk's turn %q read as %q: only the developer's words give up a lead", c.saved, got.Text)
		}
	}

	if err := store.Save(back); err != nil {
		t.Fatal(err)
	}
	if kept := readText(t, filepath.Join(saved.Dir, ConversationFile)); strings.Contains(kept, `"text":"Brainstorm resumed: \u201cForge notes\u201d. Its brief is the file `+brief) {
		t.Errorf("the next save kept the lead as his words:\n%s", kept)
	}
}

// What a resumed brainstorm hands the next one is what he said, not the lead: the brief of the next resume quotes his turns.
func TestTheNextResumeBriefQuotesWhatHeTypedNotTheLead(t *testing.T) {
	t.Parallel()
	store, _ := makeTestStore(t)
	saved, err := store.Create("Forge notes", 1000)
	if err != nil {
		t.Fatal(err)
	}
	saved.Graph = sampleGraph(t)
	saved.Turns = []Turn{
		{Turn: 1, At: 1000, Role: RoleYou, Text: "Brainstorm resumed: “Forge notes”. Its brief is the file " + brief + " in your folder. and the cats?"},
		{Turn: 1, At: 1000, Role: RoleBrokk, Text: "Cats are a branch."},
	}
	if err := store.Save(saved); err != nil {
		t.Fatal(err)
	}
	back, err := store.Load(saved.Dir)
	if err != nil {
		t.Fatal(err)
	}
	text := resumeText(back)
	if strings.Contains(text, "Its brief is the file") || !strings.Contains(text, "and the cats?") {
		t.Errorf("the resume brief quotes the lead as his words, or loses his words:\n%s", text)
	}
}
