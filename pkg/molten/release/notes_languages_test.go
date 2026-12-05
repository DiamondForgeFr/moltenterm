// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const (
	englishAnswer = "## What this version brings\n\nA second feature.\n\n- It works.\n"
	frenchAnswer  = "## Ce que cette version apporte\n\nUne deuxième fonction.\n\n- Elle marche.\n"
)

// languageAgent stands for the notes agent: English notes for the prompt that asks for them, and the next of its
// translations for the prompt that asks to translate (the last one repeats).
type languageAgent struct {
	lock         sync.Mutex
	prompts      []string
	translations []string
}

func (a *languageAgent) run(ctx context.Context, dir string, argv []string, prompt string) ([]byte, error) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.prompts = append(a.prompts, prompt)
	if !strings.Contains(prompt, "NOTES IN ENGLISH") {
		return []byte(englishAnswer), nil
	}
	answer := a.translations[0]
	if len(a.translations) > 1 {
		a.translations = a.translations[1:]
	}
	return []byte(answer), nil
}

func (a *languageAgent) translationPrompts() []string {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []string
	for _, prompt := range a.prompts {
		if strings.Contains(prompt, "NOTES IN ENGLISH") {
			rtn = append(rtn, prompt)
		}
	}
	return rtn
}

// makeLanguagesFixture is a project whose notes are in English and French, with a feature to release, promoted and
// ready to prepare. withAgent declares the notes agent, which the test answers through the Env's Agent.
func makeLanguagesFixture(t *testing.T, withAgent bool) *fixture {
	t.Helper()
	f := makeFixture(t)
	declared := `"firstpublic": "1.0.0", "notelanguages": ["fr"],`
	if withAgent {
		declared += ` "notesagent": ["my-agent", "-p"],`
	}
	writeFile(t, filepath.Join(f.checkout, ".molten", "project.json"), strings.Replace(fixtureProject, `"firstpublic": "1.0.0",`, declared, 1))
	gitIn(t, f.checkout, "commit", "--quiet", "-am", "chore(#1): declare the note languages")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	f.commitOnDevelop(t, "feat(#2): a second feature")
	mustRun(t, f, "promote", f.env().Promote(context.Background(), PromoteOptions{Workflows: []string{"ci.yml"}}))
	return f
}

func (f *fixture) noteIn(t *testing.T, name string) PublicNotes {
	t.Helper()
	return ParsePublicNotes(readFile(t, filepath.Join(f.worktree(), "releases", name)))
}

func TestShapeOfNotes(t *testing.T) {
	t.Parallel()
	shape := shapeOf("## A\n\nText.\n\n### B\n\n- one\n* two\n1. three\n  - nested\n\n#nothing\n")
	if strings.Join(shape.Headings, " ") != "## ###" || shape.Items != 4 {
		t.Fatalf("shape %+v", shape)
	}
}

func TestTranslationProblems(t *testing.T) {
	t.Parallel()
	english := "## What this version brings\n\nText.\n\n### New\n\n- one\n- two\n"
	if problems := translationProblems(english, "## Ce que cette version apporte\n\nTexte.\n\n### Nouveau\n\n- un\n- deux\n", "Owner/app"); len(problems) != 0 {
		t.Fatalf("a faithful translation was refused: %v", problems)
	}
	cases := map[string]struct{ text, want string }{
		"a merged bullet":    {"## A\n\nT.\n\n### B\n\n- un et deux\n", "1 list item(s) where the English notes have 2"},
		"a lost heading":     {"## A\n\nT.\n\n- un\n- deux\n", `headings "##" where the English notes have "## ###"`},
		"a heading level":    {"## A\n\nT.\n\n## B\n\n- un\n- deux\n", `headings "## ##" where the English notes have "## ###"`},
		"a ticket reference": {"## A\n\nT (#12).\n\n### B\n\n- un\n- deux\n", "ticket reference(s) (#12)"},
		"empty":              {"  \n", "the notes are empty"},
	}
	for name, c := range cases {
		problems := translationProblems(english, c.text, "Owner/app")
		if !strings.Contains(strings.Join(problems, "\n"), c.want) {
			t.Errorf("%s: problems %v, want one with %q", name, problems, c.want)
		}
	}
}

func TestTranslationPromptNamesTheLanguageAndHoldsTheEnglishNotes(t *testing.T) {
	t.Parallel()
	prompt := translationPrompt("Fixture", "v1.0.1", "fr", "## What this version brings\n\nA thing.\n")
	for _, want := range []string{"release notes of Fixture for the version v1.0.1 from English into French", "no-break space (U+00A0)", "NOTES IN ENGLISH\n----------------\n## What this version brings\n\nA thing."} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}
	if other := translationPrompt("Fixture", "v1.0.1", "xx", "A thing."); !strings.Contains(other, `into the language with the code "xx"`) || strings.Contains(other, "no-break space") {
		t.Errorf("an unknown language is named by its code, with no hint of another's:\n%s", other)
	}
}

func TestPrepareTranslatesTheNotesAndFinalizeCommitsBoth(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, true)
	ctx := context.Background()
	agent := &languageAgent{translations: []string{"## Ce que cette version apporte\n\nUne deuxième fonction (#2).\n\n- Elle marche.\n", "```markdown\n" + frenchAnswer + "```\n"}}
	e := f.env()
	e.Agent = agent.run
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))

	prompts := agent.translationPrompts()
	if len(prompts) != 2 || !strings.Contains(prompts[0], "from English into French") || !strings.Contains(prompts[0], "A second feature.\n\n- It works.") {
		t.Fatalf("translation prompts %d:\n%s", len(prompts), strings.Join(prompts, "\n----\n"))
	}
	if !strings.Contains(f.out.String(), "Refused, the translation:") || !strings.Contains(f.out.String(), "ticket reference(s) (#2)") {
		t.Fatalf("the refused translation was not explained:\n%s", f.out.String())
	}
	english, french := f.noteIn(t, "v1.0.0-1.md"), f.noteIn(t, "v1.0.0-1.fr.md")
	if french.Body != frenchAnswer || french.IsDraft() || french.Get(FrontMatterDate) == "" || french.Get(FrontMatterDate) != english.Get(FrontMatterDate) {
		t.Fatalf("French notes %+v beside the English %+v", french, english)
	}

	mustRun(t, f, "check", e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true}))
	if !strings.Contains(f.out.String(), "can be public: releases/v1.0.0-1.md, releases/v1.0.0-1.fr.md.") {
		t.Fatalf("the check does not name both files:\n%s", f.out.String())
	}
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.0.0-1"))
	if got := f.originFile(t, "v1.0.0-1", "releases/v1.0.0-1.fr.md"); !strings.Contains(got, "Elle marche.") {
		t.Fatalf("the French notes were not committed with the release:\n%s", got)
	}
}

func TestPrepareWithoutAgentLeavesTheFrenchNotesADraftTheCutRefuses(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, false)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	english, french := f.noteIn(t, "v1.0.0-1.md"), f.noteIn(t, "v1.0.0-1.fr.md")
	if !french.IsDraft() || french.Body != english.Body {
		t.Fatalf("without an agent the French file is the English text, marked draft: %+v", french)
	}
	if !strings.Contains(f.out.String(), "releases/v1.0.0-1.fr.md holds the English text marked draft: true") {
		t.Fatalf("the draft was not announced:\n%s", f.out.String())
	}
	mustFail(t, f, "check a draft translation", e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true}), "releases/v1.0.0-1.fr.md: the notes are marked draft: true")
	mustFail(t, f, "finalize a draft translation", e.Finalize(ctx, "v1.0.0-1"), "releases/v1.0.0-1.fr.md: the notes are marked draft: true")

	frenchPath := filepath.Join(f.worktree(), "releases", "v1.0.0-1.fr.md")
	writeFile(t, frenchPath, "---\ndate: 2026-12-05\n---\n\n"+frenchAnswer)
	mustRun(t, f, "check", e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true}))
	mustRun(t, f, "finalize", e.Finalize(ctx, "v1.0.0-1"))
}

func TestFinalizeRefusesAMissingLanguageAndAuditsEachFile(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, false)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	frenchPath := filepath.Join(f.worktree(), "releases", "v1.0.0-1.fr.md")
	writeFile(t, frenchPath, "---\ndate: 2026-12-05\n---\n\n"+frenchAnswer)

	if err := os.Remove(frenchPath); err != nil {
		t.Fatal(err)
	}
	mustFail(t, f, "finalize with a missing language", e.Finalize(ctx, "v1.0.0-1"), "releases/v1.0.0-1.fr.md is missing or empty: translate the English notes (molten release notes v1.0.0-1 --translate)")
	mustFail(t, f, "check with a missing language", e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true}), "releases/v1.0.0-1.fr.md is missing or empty")

	writeFile(t, frenchPath, "- Corrigé en 12 commits (#2).\n")
	mustFail(t, f, "finalize audited translation", e.Finalize(ctx, "v1.0.0-1"), "releases/v1.0.0-1.fr.md: the notes cannot be public")
	err := e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true})
	if err == nil || !strings.Contains(err.Error(), "ticket reference") || !strings.Contains(err.Error(), "commit or ticket counts") {
		t.Fatalf("every refusal of the file is named: %v", err)
	}

	// Both files refused at once: both are told.
	writeFile(t, filepath.Join(f.worktree(), "releases", "v1.0.0-1.md"), "---\ndraft: true\n---\n- Written ahead.\n")
	err = e.Notes(ctx, "v1.0.0-1", NotesOptions{Check: true})
	if err == nil || !strings.Contains(err.Error(), "releases/v1.0.0-1.md: the notes are marked draft: true") || !strings.Contains(err.Error(), "releases/v1.0.0-1.fr.md: the notes cannot be public") {
		t.Fatalf("both files are named: %v", err)
	}
}

func TestNotesTranslateKeepsTheEnglishNotesAsReviewed(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, true)
	ctx := context.Background()
	agent := &languageAgent{translations: []string{frenchAnswer}}
	e := f.env()
	e.Agent = agent.run
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))

	reviewed := "## What this version brings\n\nA second feature, reviewed by hand.\n\n- It works.\n"
	englishPath := filepath.Join(f.worktree(), "releases", "v1.0.0-1.md")
	writeFile(t, englishPath, "---\ndate: 2026-12-05\n---\n\n"+reviewed)
	agent.translations = []string{"## Ce que cette version apporte\n\nUne deuxième fonction, relue à la main.\n\n- Elle marche.\n"}
	mustRun(t, f, "translate", e.Notes(ctx, "v1.0.0-1", NotesOptions{Translate: true}))

	prompts := agent.translationPrompts()
	if last := prompts[len(prompts)-1]; !strings.Contains(last, "reviewed by hand") {
		t.Fatalf("the translation does not start from the reviewed English notes:\n%s", last)
	}
	if got := f.noteIn(t, "v1.0.0-1.md"); got.Body != reviewed {
		t.Fatalf("the English notes were rewritten: %q", got.Body)
	}
	if got := f.noteIn(t, "v1.0.0-1.fr.md"); !strings.Contains(got.Body, "relue à la main") || got.Get(FrontMatterDate) != "2026-12-05" {
		t.Fatalf("French notes %+v", got)
	}

	writeFile(t, englishPath, "---\ndraft: true\n---\n\n"+reviewed)
	mustFail(t, f, "translate a draft", e.Notes(ctx, "v1.0.0-1", NotesOptions{Translate: true}), "the translations start from final English notes")
}

func TestNotesRewriteWritesEveryLanguageAgain(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, true)
	ctx := context.Background()
	agent := &languageAgent{translations: []string{frenchAnswer}}
	e := f.env()
	e.Agent = agent.run
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	frenchPath := filepath.Join(f.worktree(), "releases", "v1.0.0-1.fr.md")
	writeFile(t, frenchPath, "---\ndraft: true\n---\n\nTo do.\n")
	before := len(agent.translationPrompts())
	mustRun(t, f, "rewrite", e.Notes(ctx, "v1.0.0-1", NotesOptions{}))
	if len(agent.translationPrompts()) != before+1 {
		t.Fatalf("the rewrite did not translate again: %d prompts", len(agent.translationPrompts()))
	}
	if got := f.noteIn(t, "v1.0.0-1.fr.md"); got.IsDraft() || got.Body != frenchAnswer {
		t.Fatalf("French notes %+v", got)
	}
	if out := f.out.String(); !strings.Contains(out, "--- fr: releases/v1.0.0-1.fr.md ---") || !strings.Contains(out, "Elle marche.") {
		t.Fatalf("the output does not show the French notes:\n%s", out)
	}

	// The commit subjects: no agent for the English notes, so none for the translation either.
	mustRun(t, f, "plain", e.Notes(ctx, "v1.0.0-1", NotesOptions{Plain: true}))
	if got := f.noteIn(t, "v1.0.0-1.fr.md"); !got.IsDraft() || got.Body != f.noteIn(t, "v1.0.0-1.md").Body {
		t.Fatalf("plain notes leave the French file a draft of the English text: %+v", got)
	}
}

func TestPrepareKeepsHandWrittenNotesOfEveryLanguageAndTranslatesTheMissingOnes(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, false)
	ctx := context.Background()
	e := f.env()
	writeFile(t, filepath.Join(f.checkout, "releases", "v1.0.0-1.md"), "---\ndraft: true\n---\n\n## Hand-written\n")
	gitIn(t, f.checkout, "add", "-A")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "docs(#2): draft the notes")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	mustRun(t, f, "promote again", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	if got := f.noteIn(t, "v1.0.0-1.fr.md"); !got.IsDraft() || got.Body != "## Hand-written\n" {
		t.Fatalf("a missing language is translated from the kept English notes (here, a draft of them): %+v", got)
	}

	f2 := makeLanguagesFixture(t, false)
	e2 := f2.env()
	writeFile(t, filepath.Join(f2.checkout, "releases", "v1.0.0-1.md"), "## Written\n")
	writeFile(t, filepath.Join(f2.checkout, "releases", "v1.0.0-1.fr.md"), "---\ndate: 2026-01-01\n---\n\n## Écrit\n")
	gitIn(t, f2.checkout, "add", "-A")
	gitIn(t, f2.checkout, "commit", "--quiet", "-m", "docs(#2): write the notes")
	gitIn(t, f2.checkout, "push", "--quiet", "origin", "develop")
	mustRun(t, f2, "promote again", e2.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustRun(t, f2, "prepare", e2.Prepare(ctx, "v1.0.0-1"))
	french := f2.noteIn(t, "v1.0.0-1.fr.md")
	if french.Body != "## Écrit\n" || french.IsDraft() || french.Get(FrontMatterDate) == "2026-01-01" {
		t.Fatalf("hand-written French notes are kept, their date stamped: %+v", french)
	}
	if !strings.Contains(f2.out.String(), "Notes kept: releases/v1.0.0-1.fr.md is already on") {
		t.Fatalf("output:\n%s", f2.out.String())
	}
	mustRun(t, f2, "finalize", e2.Finalize(ctx, "v1.0.0-1"))
}

func TestPreparedNotesPathsListEveryLanguageReferenceFirst(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, false)
	ctx := context.Background()
	e := f.env()
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0-1"))
	paths, err := e.PreparedNotesPaths(ctx, "v1.0.0-1")
	if err != nil || len(paths) != 2 || paths[0] != filepath.Join(f.worktree(), "releases", "v1.0.0-1.md") || paths[1] != filepath.Join(f.worktree(), "releases", "v1.0.0-1.fr.md") {
		t.Fatalf("paths %v, %v", paths, err)
	}
}

// `molten release prepare v1.0.0`, then `molten release notes v1.0.0 --check`, on the pair of files the repository holds for
// the first release: both are kept as they are written, and both pass the audit of the cut.
func TestMoltenReleaseNotesCheckPassesOnTheShippedPairOfV100(t *testing.T) {
	t.Parallel()
	f := makeLanguagesFixture(t, false)
	ctx := context.Background()
	for _, name := range []string{"v1.0.0.md", "v1.0.0.fr.md"} {
		data, err := os.ReadFile(filepath.Join("..", "..", "..", "releases", name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		writeFile(t, filepath.Join(f.checkout, "releases", name), string(data))
	}
	gitIn(t, f.checkout, "add", "-A")
	gitIn(t, f.checkout, "commit", "--quiet", "-m", "docs(#2): the notes of the first release")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "develop")
	e := f.env()
	mustRun(t, f, "promote", e.Promote(ctx, PromoteOptions{Workflows: []string{"ci.yml"}}))
	mustRun(t, f, "prepare", e.Prepare(ctx, "v1.0.0"))
	mustRun(t, f, "check", e.Notes(ctx, "v1.0.0", NotesOptions{Check: true}))
	if !strings.Contains(f.out.String(), "can be public: releases/v1.0.0.md, releases/v1.0.0.fr.md.") {
		t.Fatalf("the check does not name both files:\n%s", f.out.String())
	}
	if strings.Contains(f.out.String(), "Warning") {
		t.Fatalf("the pair raised a warning:\n%s", f.out.String())
	}
	if got := f.noteIn(t, "v1.0.0.fr.md"); !strings.Contains(got.Body, "Ce qu'apporte cette version") {
		t.Fatalf("the French notes were not kept as written: %+v", got)
	}
}

// The notes the first release ships: the pair the version history of the next one reads, and the audit it must pass.
func TestShippedNotesOfV100PassTheAuditInBothLanguages(t *testing.T) {
	t.Parallel()
	read := func(name string) PublicNotes {
		data, err := os.ReadFile(filepath.Join("..", "..", "..", "releases", name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return ParsePublicNotes(string(data))
	}
	english, french := read("v1.0.0.md"), read("v1.0.0.fr.md")
	for name, notes := range map[string]PublicNotes{"v1.0.0.md": english, "v1.0.0.fr.md": french} {
		if notes.IsDraft() {
			t.Errorf("%s is a draft", name)
		}
		if problems := AuditPublicNotes(notes.Body, "DiamondForgeFr/moltenterm"); len(problems) > 0 {
			t.Errorf("%s: %v", name, problems)
		}
	}
	if problems := translationProblems(english.Body, french.Body, "DiamondForgeFr/moltenterm"); len(problems) > 0 {
		t.Errorf("the French notes do not follow the English ones: %v", problems)
	}
	if english.Get(FrontMatterDate) != french.Get(FrontMatterDate) {
		t.Errorf("the pair has two dates: %q and %q", english.Get(FrontMatterDate), french.Get(FrontMatterDate))
	}
}
