// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentquestion

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func option(label, detail string) map[string]any {
	return map[string]any{"label": label, "description": detail}
}

func question(text string, multi bool, options ...any) map[string]any {
	return map[string]any{"question": text, "header": "Scope", "multiSelect": multi, "options": options}
}

func inputOf(questions ...any) map[string]any {
	return map[string]any{"questions": questions}
}

func two() map[string]any {
	return inputOf(
		question("Which promo codes count?", false, option("All of them", "Every code in the shop"), option("Only the new ones", "")),
		question("What else should change?", true, option("The invoice", ""), option("The payment page", ""), option("The emails", "")),
	)
}

func TestReadKeepsWhatTheAgentAsked(t *testing.T) {
	questions, ok := Read(two())
	if !ok || len(questions) != 2 {
		t.Fatalf("read %+v %v", questions, ok)
	}
	first := questions[0]
	if first.Question != "Which promo codes count?" || first.Header != "Scope" || first.MultiSelect || len(first.Options) != 2 ||
		first.Options[0].Label != "All of them" || first.Options[0].Description != "Every code in the shop" {
		t.Fatalf("first question %+v", first)
	}
	if !questions[1].MultiSelect || len(questions[1].Options) != 3 {
		t.Fatalf("second question %+v", questions[1])
	}
}

func TestReadRefusesWhatItCannotAskInFull(t *testing.T) {
	long := func(n int) string { return strings.Repeat("é", n) }
	cases := map[string]map[string]any{
		"no input":            nil,
		"no questions":        inputOf(),
		"five questions":      inputOf(question("a", false, option("1", ""), option("2", "")), question("b", false, option("1", ""), option("2", "")), question("c", false, option("1", ""), option("2", "")), question("d", false, option("1", ""), option("2", "")), question("e", false, option("1", ""), option("2", ""))),
		"one choice":          inputOf(question("a", false, option("1", ""))),
		"eleven choices":      inputOf(question("a", false, option("1", ""), option("2", ""), option("3", ""), option("4", ""), option("5", ""), option("6", ""), option("7", ""), option("8", ""), option("9", ""), option("10", ""), option("11", ""))),
		"a long question":     inputOf(question(long(MaxQuestionText+1), false, option("1", ""), option("2", ""))),
		"a long label":        inputOf(question("a", false, option(long(MaxChoiceLabel+1), ""), option("2", ""))),
		"a long description":  inputOf(question("a", false, option("1", long(MaxChoiceDetail+1)), option("2", ""))),
		"a control":           inputOf(question("a\x1b[2Jb", false, option("1", ""), option("2", ""))),
		"a twin question":     inputOf(question("a", false, option("1", ""), option("2", "")), question("a", false, option("1", ""), option("2", ""))),
		"a twin choice":       inputOf(question("a", false, option("1", ""), option("1", ""))),
		"an empty label":      inputOf(question("a", false, option(" ", ""), option("2", ""))),
		"a text that is not":  inputOf(map[string]any{"question": 12, "options": []any{option("1", ""), option("2", "")}}),
		"a multi that is not": inputOf(map[string]any{"question": "a", "multiSelect": "yes", "options": []any{option("1", ""), option("2", "")}}),
	}
	for name, input := range cases {
		if got, ok := Read(input); ok {
			t.Errorf("%s: read %+v", name, got)
		}
	}
	atTheLimit := inputOf(question(strings.Repeat("é", MaxQuestionText), false, option(strings.Repeat("é", MaxChoiceLabel), strings.Repeat("é", MaxChoiceDetail)), option("2", "")))
	if _, ok := Read(atTheLimit); !ok {
		t.Fatal("a question at the limits is not read")
	}
}

func TestAnswersOfTakesTheLabelsTheServerHolds(t *testing.T) {
	questions, _ := Read(two())
	got, ok := AnswersOf(questions, []Pick{{Choices: []int{1}}, {Choices: []int{2, 0}}})
	want := map[string]string{
		"Which promo codes count?": "Only the new ones",
		"What else should change?": "The invoice, The emails",
	}
	if !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v %v, want %+v", got, ok, want)
	}
}

func TestAnswersOfTakesTheDevelopersOwnWords(t *testing.T) {
	questions, _ := Read(two())
	got, ok := AnswersOf(questions, []Pick{{Text: "  Only above 50 euros\x1b[2J  "}, {Choices: []int{0}, Text: "and the footer"}})
	want := map[string]string{
		"Which promo codes count?": "Only above 50 euros [2J",
		"What else should change?": "The invoice, and the footer",
	}
	if !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v %v, want %+v", got, ok, want)
	}
}

func TestAnswersOfRefusesWhatIsNotAnAnswerToTheQuestionsHeld(t *testing.T) {
	questions, _ := Read(two())
	fine := Pick{Choices: []int{0}}
	cases := map[string][]Pick{
		"none":                        nil,
		"one for two questions":       {fine},
		"three for two questions":     {fine, fine, fine},
		"nothing picked":              {{}, fine},
		"only blanks":                 {{Text: " \n "}, fine},
		"a choice and words, single":  {{Choices: []int{0}, Text: "words"}, fine},
		"two choices, single":         {{Choices: []int{0, 1}}, fine},
		"a choice that is not":        {{Choices: []int{2}}, fine},
		"a negative choice":           {{Choices: []int{-1}}, fine},
		"a choice twice":              {fine, {Choices: []int{1, 1}}},
		"more choices than there are": {fine, {Choices: []int{0, 1, 2, 0}}},
		"words past the limit":        {{Text: strings.Repeat("a", MaxAnswer+1)}, fine},
	}
	for name, picks := range cases {
		if got, ok := AnswersOf(questions, picks); ok {
			t.Errorf("%s: accepted %+v", name, got)
		}
	}
	if got, ok := AnswersOf(nil, nil); ok {
		t.Errorf("no question: accepted %+v", got)
	}
	if _, ok := AnswersOf(questions, []Pick{{Text: strings.Repeat("a", MaxAnswer)}, fine}); !ok {
		t.Error("words at the limit are refused")
	}
}

func TestAnswersOfHoldsNoLabelOfTheWindow(t *testing.T) {
	questions, _ := Read(two())
	got, ok := AnswersOf(questions, []Pick{{Choices: []int{0}}, {Choices: []int{1}}})
	if !ok {
		t.Fatal("refused")
	}
	for text, answer := range got {
		found := false
		for _, q := range questions {
			if q.Question != text {
				continue
			}
			for _, o := range q.Options {
				found = found || o.Label == answer
			}
		}
		if !found {
			t.Errorf("%q answered %q, which is no choice of it", text, answer)
		}
	}
}

func TestCleanAnswersChecksAnswersGivenByText(t *testing.T) {
	questions, _ := Read(two())
	fine := map[string]string{"Which promo codes count?": "All of them", "What else should change?": "The invoice"}
	if got, ok := CleanAnswers(questions, fine); !ok || !reflect.DeepEqual(got, fine) {
		t.Fatalf("got %+v %v", got, ok)
	}
	messy := map[string]string{"Which promo codes count?": " a\x07b ", "What else should change?": "c\nd"}
	if got, ok := CleanAnswers(questions, messy); !ok || got["Which promo codes count?"] != "a b" || got["What else should change?"] != "c\nd" {
		t.Fatalf("messy %+v %v", got, ok)
	}
	for name, answers := range map[string]map[string]string{
		"missing":   {"Which promo codes count?": "x"},
		"unknown":   {"Which promo codes count?": "x", "Another question": "y"},
		"empty":     {"Which promo codes count?": "x", "What else should change?": " \x07 "},
		"too long":  {"Which promo codes count?": "x", "What else should change?": strings.Repeat("a", MaxAnswer+1)},
		"too many":  {"Which promo codes count?": "x", "What else should change?": "y", "More": "z"},
		"no answer": nil,
	} {
		if got, ok := CleanAnswers(questions, answers); ok {
			t.Errorf("%s: accepted %+v", name, got)
		}
	}
}

func TestUpdatedInputAddsTheAnswersAndChangesNothingOfTheInput(t *testing.T) {
	input := two()
	input["metadata"] = map[string]any{"source": "x"}
	updated := UpdatedInput(input, map[string]string{"Which promo codes count?": "All of them"})
	if _, has := input["answers"]; has {
		t.Fatal("the agent's input was changed")
	}
	answers, ok := updated["answers"].(map[string]any)
	if !ok || answers["Which promo codes count?"] != "All of them" || len(answers) != 1 {
		t.Fatalf("answers %+v", updated["answers"])
	}
	if !reflect.DeepEqual(updated["questions"], input["questions"]) || !reflect.DeepEqual(updated["metadata"], input["metadata"]) {
		t.Fatalf("the questions or the rest of the input were not kept: %+v", updated)
	}
}

func TestCopySharesNothing(t *testing.T) {
	questions, _ := Read(two())
	copied := Copy(questions)
	copied[0].Options[0].Label = "changed"
	copied[1].Question = "changed"
	if questions[0].Options[0].Label == "changed" || questions[1].Question == "changed" {
		t.Fatal("the copy shares the questions' memory")
	}
	if Copy(nil) != nil {
		t.Fatal("a copy of none is something")
	}
	if fmt.Sprint(Copy(questions)) != fmt.Sprint(questions) {
		t.Fatal("the copy differs")
	}
}
