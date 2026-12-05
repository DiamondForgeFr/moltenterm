// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// The public notes in the project's other languages (#2834, FR-REL-003). versions.notes names the reference file, in
// English; each language of versions.notelanguages has a file of its own beside it (releases/v1.2.0.fr.md) with the
// same front matter. The agent translates the English notes once they are written or reviewed: it never writes a second
// text from the commits, so the languages say the same thing. Without an agent, or when its translation is refused,
// the file holds the English text marked `draft: true`: it is there to be translated by hand, and the cut refuses it
// until the line is removed.

// Languages the notes agent is asked for by name; any other code is named by the code itself.
var translationLanguageNames = map[string]string{
	"fr": "French", "de": "German", "es": "Spanish", "it": "Italian", "pt": "Portuguese", "pt-br": "Brazilian Portuguese",
	"nl": "Dutch", "sv": "Swedish", "pl": "Polish", "ru": "Russian", "tr": "Turkish", "ar": "Arabic", "ja": "Japanese",
	"ko": "Korean", "zh": "Chinese",
}

// Typographic rules a translation breaks without noticing, by language.
var translationHints = map[string]string{
	"fr": "Use French typography: a no-break space (U+00A0) before \":\", \";\", \"!\" and \"?\".",
}

var markdownHeadingRegex = regexp.MustCompile(`^(#{1,6})\s`)
var markdownListItemRegex = regexp.MustCompile(`^\s*(?:[-*+]|\d+[.)])\s`)

func translationLanguageName(language string) string {
	if name, ok := translationLanguageNames[language]; ok {
		return name
	}
	return fmt.Sprintf("the language with the code %q", language)
}

// notesShape is what a translation must keep of the notes it translates: the headings, level by level, and the number
// of list items.
type notesShape struct {
	Headings []string
	Items    int
}

func shapeOf(markdown string) notesShape {
	var shape notesShape
	for _, line := range strings.Split(markdown, "\n") {
		if m := markdownHeadingRegex.FindStringSubmatch(line); m != nil {
			shape.Headings = append(shape.Headings, m[1])
		} else if markdownListItemRegex.MatchString(line) {
			shape.Items++
		}
	}
	return shape
}

// translationProblems lists what refuses a translation: what the audit refuses in any public notes, and a structure
// that is not the English notes' (a translation that merges or drops a bullet says something else).
func translationProblems(english string, translated string, repo string) []string {
	problems := AuditPublicNotes(translated, repo)
	want, got := shapeOf(english), shapeOf(translated)
	if !slices.Equal(want.Headings, got.Headings) {
		problems = append(problems, fmt.Sprintf("headings %q where the English notes have %q", strings.Join(got.Headings, " "), strings.Join(want.Headings, " ")))
	}
	if want.Items != got.Items {
		problems = append(problems, fmt.Sprintf("%d list item(s) where the English notes have %d", got.Items, want.Items))
	}
	return problems
}

func translationPrompt(product string, tag string, language string, english string) string {
	if product == "" {
		product = "the app"
	}
	name := translationLanguageName(language)
	hint := ""
	if text, ok := translationHints[language]; ok {
		hint = "\n- " + text
	}
	return fmt.Sprintf(`You are translating the release notes of %[1]s for the version %[2]s from English into %[3]s.

Below are the notes in English, already reviewed. Translate them, and only them: add nothing, leave nothing out, merge
nothing, keep the order.

Rules, all of them hard:
- %[3]s only. Keep the markdown exactly as it is: the same headings at the same levels, the same list items in the same
  order, the same bold and code marks.
- Product, agent and tool names (%[1]s, Brokk, Claude Code, Codex...) stay as they are written. The names of the app's
  own panels and features are translated the way a %[3]s user of the app reads them.
- NEVER a ticket number, a "#123" or a link: the English notes have none, and the translation has none either.
- Same register as the English: plain, concrete, understated. No marketing, no exclamation marks, no emoji.%[4]s
- Output the markdown alone: no preamble, no front matter, no code fence. Use no tool.

NOTES IN ENGLISH
----------------
%[5]s`, product, tag, name, hint, strings.TrimSpace(english))
}

// agentTranslation asks the agent for one translation, twice at most, and returns the first text that passes
// translationProblems; "" when none does.
func (e *Env) agentTranslation(ctx context.Context, wt string, argv []string, product string, tag string, language string, english string, repo string) string {
	run := e.Agent
	if run == nil {
		run = ExecAgent
	}
	prompt := translationPrompt(product, tag, language, english)
	for attempt := 1; attempt <= notesAgentAttempts; attempt++ {
		e.printf("Translating the public notes into %s with %s (attempt %d of %d)…\n", language, strings.Join(argv, " "), attempt, notesAgentAttempts)
		out, err := run(ctx, wt, argv, prompt)
		if err != nil {
			e.printf("  The agent failed: %v\n", err)
			continue
		}
		text := cleanAgentNotes(out)
		problems := translationProblems(english, text, repo)
		if len(problems) == 0 {
			return text
		}
		e.printf("  Refused, the translation:\n")
		for _, problem := range problems {
			e.printf("    - %s\n", problem)
		}
	}
	return ""
}

// translateNotes writes the notes of each language, from the English ones: translated by the agent when there is one
// (argv), else, or when its two attempts are refused, as the English text marked draft: true.
func (e *Env) translateNotes(ctx context.Context, wt string, p *Project, tag string, english PublicNotes, argv []string, repo string, languages []string) error {
	for _, language := range languages {
		rel := p.NotesFileIn(tag, language)
		path := filepath.Join(wt, rel)
		if !insideDir(wt, path) {
			return fmt.Errorf("versions.notes (%s) leaves the project", p.Notes)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		body := ""
		if len(argv) > 0 {
			body = e.agentTranslation(ctx, wt, argv, p.Name, tag, language, english.Body, repo)
		}
		notes := PublicNotes{Body: body}
		if date := english.Get(FrontMatterDate); date != "" {
			notes.Set(FrontMatterDate, date)
		} else {
			notes.Set(FrontMatterDate, e.now().Format("2006-01-02"))
		}
		if body == "" {
			notes.Body = english.Body
			notes.Set(FrontMatterDraft, "true")
		}
		if err := os.WriteFile(path, []byte(notes.String()), 0644); err != nil {
			return err
		}
		if body == "" {
			e.printf("Warning: %s holds the English text marked draft: true. Translate it into %s, then remove that line (molten release notes %s --translate asks the agent again): finalize refuses a draft.\n", rel, translationLanguageName(language), tag)
			continue
		}
		e.printf("Public notes translated into %s by %s: %s.\n", language, argv[0], rel)
	}
	return nil
}

// keepTranslations goes with notes the release branch already carries (written by hand ahead of the cut): a language
// file that exists is kept, its date stamped; one that is missing is translated from the kept English notes.
func (e *Env) keepTranslations(ctx context.Context, wt string, p *Project, tag string, repo string) error {
	var missing []string
	for _, language := range p.NoteLanguages {
		rel := p.NotesFileIn(tag, language)
		path := filepath.Join(wt, rel)
		if !insideDir(wt, path) {
			return fmt.Errorf("versions.notes (%s) leaves the project", p.Notes)
		}
		if existing, err := os.ReadFile(path); err != nil || strings.TrimSpace(string(existing)) == "" {
			missing = append(missing, language)
			continue
		}
		e.printf("Notes kept: %s is already on the release branch.\n", rel)
		if err := e.keepNotes(path, rel, repo); err != nil {
			return err
		}
	}
	if len(missing) == 0 {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(wt, p.NotesFile(tag)))
	if err != nil {
		return err
	}
	return e.translateNotes(ctx, wt, p, tag, ParsePublicNotes(string(data)), e.notesAgent(ctx, p, wt), repo, missing)
}

// retranslateNotes writes every language again from the English notes as they are in the release worktree: the notes
// the developer reviewed or edited, which only a refusal of finalize may stop.
func (e *Env) retranslateNotes(ctx context.Context, wt string, p *Project, tag string) error {
	if len(p.NoteLanguages) == 0 {
		return fmt.Errorf("the project declares no other language: add them to versions.notelanguages in .molten/project.json")
	}
	rel := p.NotesFile(tag)
	data, err := os.ReadFile(filepath.Join(wt, rel))
	if err != nil || strings.TrimSpace(string(data)) == "" {
		return fmt.Errorf("%s is missing: prepare %s again", rel, tag)
	}
	english := ParsePublicNotes(string(data))
	repo := e.originRepo(ctx, wt)
	if err := checkPublicNotes(string(data), repo); err != nil {
		return fmt.Errorf("the translations start from final English notes, and %s is not: %w", rel, err)
	}
	return e.translateNotes(ctx, wt, p, tag, english, e.notesAgent(ctx, p, wt), repo, p.NoteLanguages)
}

// checkNotesFiles reads every public notes file of a prepared tag, the reference first: each must be there and fit to
// publish (not a draft, passing the audit). It returns the files checked, or every problem found.
func (e *Env) checkNotesFiles(ctx context.Context, p *Project, wt string, tag string) ([]string, error) {
	repo := e.originRepo(ctx, wt)
	var checked, problems []string
	for _, language := range append([]string{""}, p.NoteLanguages...) {
		rel := p.NotesFileIn(tag, language)
		path := filepath.Join(wt, rel)
		if !insideDir(wt, path) {
			return nil, fmt.Errorf("versions.notes (%s) leaves the project", p.Notes)
		}
		data, err := os.ReadFile(path)
		if err != nil || strings.TrimSpace(string(data)) == "" {
			if language == "" {
				problems = append(problems, fmt.Sprintf("%s is missing or empty: write the notes, or prepare %s again", rel, tag))
			} else {
				problems = append(problems, fmt.Sprintf("%s is missing or empty: translate the English notes (molten release notes %s --translate), or prepare %s again", rel, tag, tag))
			}
			continue
		}
		if err := checkPublicNotes(string(data), repo); err != nil {
			problems = append(problems, fmt.Sprintf("%s: %v; edit them, or rewrite them (molten release notes %s)", rel, err, tag))
			continue
		}
		checked = append(checked, rel)
	}
	if len(problems) > 0 {
		return nil, fmt.Errorf("%s", strings.Join(problems, "; "))
	}
	return checked, nil
}
