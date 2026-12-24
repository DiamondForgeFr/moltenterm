// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentquestion

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// The tool reads the developer's answers by the text of each question exactly as it sent it, and a choice taken is the label it
// sent: what a window shows is trimmed, and the answers keep the agent's own text.

const (
	paddedQuestion = "  Which promo codes count?\n"
	paddedLabel    = " All of them "
)

func padded() map[string]any {
	return inputOf(
		question(paddedQuestion, false, option(paddedLabel, "Every code"), option("Only the new ones\t", "")),
		question("What else should change?\r\n", true, option("The invoice ", ""), option("Yes, for some codes", ""), option(" Yes", "")),
	)
}

func TestReadShowsTheTrimmedTextsAndKeepsTheAgentsOwnWhereTrimmingChangedThem(t *testing.T) {
	questions, ok := Read(padded())
	if !ok {
		t.Fatal("not read")
	}
	first := questions[0]
	if first.Question != "Which promo codes count?" || first.Key != paddedQuestion || first.AnswerKey() != paddedQuestion {
		t.Fatalf("first question %q key %q", first.Question, first.Key)
	}
	if first.Options[0].Label != "All of them" || first.Options[0].Value != paddedLabel || first.Options[0].AnswerValue() != paddedLabel {
		t.Fatalf("first label %+v", first.Options[0])
	}
	if first.Options[1].Label != "Only the new ones" || first.Options[1].AnswerValue() != "Only the new ones\t" {
		t.Fatalf("second label %+v", first.Options[1])
	}
}

func TestReadKeepsNothingExtraForATextThatIsTrimmedAlready(t *testing.T) {
	questions, ok := Read(two())
	if !ok {
		t.Fatal("not read")
	}
	for _, q := range questions {
		if q.Key != "" || q.AnswerKey() != q.Question {
			t.Errorf("%q has a key %q", q.Question, q.Key)
		}
		for _, o := range q.Options {
			if o.Value != "" || o.AnswerValue() != o.Label {
				t.Errorf("%q has a value %q", o.Label, o.Value)
			}
		}
	}
}

func TestTheExactTextsNeverReachAWindow(t *testing.T) {
	questions, _ := Read(padded())
	data, err := json.Marshal(questions)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if strings.Contains(text, "Key") || strings.Contains(text, "Value") || strings.Contains(text, `\r\n`) || strings.Contains(text, `\t`) ||
		strings.Contains(text, `"  Which`) || strings.Contains(text, `" All of them "`) {
		t.Fatalf("a window is sent the agent's exact text: %s", text)
	}
}

func TestReadRefusesPaddingBeyondWhatAKeyMayHold(t *testing.T) {
	fine := strings.Repeat(" ", maxPadding) + strings.Repeat("é", MaxQuestionText)
	if _, ok := Read(inputOf(question(fine, false, option("1", ""), option("2", "")))); !ok {
		t.Error("a question at the limit with the padding allowed is refused")
	}
	tooMuch := strings.Repeat(" ", maxPadding+1) + strings.Repeat("é", MaxQuestionText)
	if got, ok := Read(inputOf(question(tooMuch, false, option("1", ""), option("2", "")))); ok {
		t.Errorf("a question padded past the limit is read: %d characters", len(got[0].Key))
	}
	label := strings.Repeat(" ", MaxChoiceLabel+maxPadding) + "a"
	if _, ok := Read(inputOf(question("a", false, option(label, ""), option("2", "")))); ok {
		t.Error("a label padded past the limit is read")
	}
}

func TestReadRefusesTwoQuestionsThatTrimToTheSameText(t *testing.T) {
	input := inputOf(
		question("Which?", false, option("1", ""), option("2", "")),
		question(" Which? ", false, option("1", ""), option("2", "")),
	)
	if got, ok := Read(input); ok {
		t.Errorf("read %+v", got)
	}
	twinLabels := inputOf(question("a", false, option("Yes", ""), option(" Yes ", "")))
	if got, ok := Read(twinLabels); ok {
		t.Errorf("read %+v", got)
	}
}

func TestAnswersOfKeysByTheAgentsExactQuestionAndTakesItsExactLabels(t *testing.T) {
	questions, _ := Read(padded())
	got, ok := AnswersOf(questions, []Pick{{Choices: []int{0}}, {Choices: []int{2, 0, 1}, Text: "the footer"}})
	want := map[string]string{
		paddedQuestion:                 paddedLabel,
		"What else should change?\r\n": "The invoice , Yes, for some codes,  Yes, the footer",
	}
	if !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q %v, want %q", got, ok, want)
	}
}

func TestAnswersOfKeepsTheDevelopersOwnWordsTrimmedAndKeyedByTheAgentsText(t *testing.T) {
	questions, _ := Read(padded())
	got, ok := AnswersOf(questions, []Pick{{Text: "  only above 50 euros \x1b "}, {Choices: []int{0}}})
	if !ok {
		t.Fatal("refused")
	}
	if got[paddedQuestion] != "only above 50 euros" || got["What else should change?\r\n"] != "The invoice " {
		t.Fatalf("got %q", got)
	}
	if _, has := got["Which promo codes count?"]; has {
		t.Fatalf("an answer is keyed by the trimmed text: %q", got)
	}
}

func TestAnswersOfRefusesAnAnswerThatIsOnlyWhiteSpaceOrTooLongOnceTrimmed(t *testing.T) {
	questions, _ := Read(padded())
	fine := Pick{Choices: []int{0}}
	if got, ok := AnswersOf(questions, []Pick{{Text: " \n "}, fine}); ok {
		t.Errorf("accepted %q", got)
	}
	if _, ok := AnswersOf(questions, []Pick{{Text: strings.Repeat("a", MaxAnswer)}, fine}); !ok {
		t.Error("an answer at the limit is refused")
	}
	if got, ok := AnswersOf(questions, []Pick{{Text: strings.Repeat("a", MaxAnswer+1)}, fine}); ok {
		t.Errorf("accepted %d characters", len(got[paddedQuestion]))
	}
}

func TestCleanAnswersAnswersByTheAgentsKeysWhetherTheWindowGaveTheShownTextOrTheExactOne(t *testing.T) {
	questions, _ := Read(padded())
	byShown := map[string]string{"Which promo codes count?": "All of them", "What else should change?": "The invoice, Yes, for some codes"}
	byExact := map[string]string{paddedQuestion: "All of them", "What else should change?\r\n": "The invoice, Yes, for some codes"}
	want := map[string]string{paddedQuestion: paddedLabel, "What else should change?\r\n": "The invoice , Yes, for some codes"}
	for name, answers := range map[string]map[string]string{"shown": byShown, "exact": byExact} {
		got, ok := CleanAnswers(questions, answers)
		if !ok || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %q %v, want %q", name, got, ok, want)
		}
	}
}

func TestCleanAnswersReadsALabelThatHoldsTheJoinerWhole(t *testing.T) {
	questions, _ := Read(padded())
	answers := map[string]string{"Which promo codes count?": "x", "What else should change?": "Yes, for some codes, The invoice, Yes, and more"}
	got, ok := CleanAnswers(questions, answers)
	if !ok {
		t.Fatal("refused")
	}
	if want := "Yes, for some codes, The invoice ,  Yes, and more"; got["What else should change?\r\n"] != want {
		t.Fatalf("got %q, want %q", got["What else should change?\r\n"], want)
	}
	if got[paddedQuestion] != "x" {
		t.Fatalf("words that are no label were changed: %q", got[paddedQuestion])
	}
}

func TestCleanAnswersTakesALabelOnceAndLeavesTheRestAsWords(t *testing.T) {
	questions, _ := Read(padded())
	answers := map[string]string{"Which promo codes count?": "All of them, All of them", "What else should change?": "The invoice, The invoice"}
	got, ok := CleanAnswers(questions, answers)
	if !ok {
		t.Fatal("refused")
	}
	if got[paddedQuestion] != "All of them, All of them" {
		t.Errorf("a single-choice question was split: %q", got[paddedQuestion])
	}
	if got["What else should change?\r\n"] != "The invoice , The invoice" {
		t.Errorf("a label taken twice: %q", got["What else should change?\r\n"])
	}
}

func TestCleanAnswersAnswersAQuestionWithNothingToRestoreAsItWasGiven(t *testing.T) {
	questions, _ := Read(two())
	answers := map[string]string{"Which promo codes count?": "All of them", "What else should change?": "The invoice, anything"}
	got, ok := CleanAnswers(questions, answers)
	if !ok || !reflect.DeepEqual(got, answers) {
		t.Fatalf("got %q %v", got, ok)
	}
}

func TestCleanAnswersRefusesAnAnswerForAnotherQuestionWhateverItsKey(t *testing.T) {
	questions, _ := Read(padded())
	answers := map[string]string{paddedQuestion: "x", "Another question": "y"}
	if got, ok := CleanAnswers(questions, answers); ok {
		t.Errorf("accepted %q", got)
	}
}

func TestUpdatedInputGivesTheToolAnswersKeyedByItsOwnQuestions(t *testing.T) {
	input := padded()
	questions, _ := Read(input)
	answers, _ := AnswersOf(questions, []Pick{{Choices: []int{0}}, {Choices: []int{0}}})
	updated := UpdatedInput(input, answers)
	list, ok := updated["answers"].(map[string]any)
	if !ok || list[paddedQuestion] != paddedLabel || list["What else should change?\r\n"] != "The invoice " {
		t.Fatalf("answers %q", updated["answers"])
	}
	asked := updated["questions"].([]any)[0].(map[string]any)["question"]
	if _, has := list[asked.(string)]; !has {
		t.Fatalf("the tool finds no answer under the question it asked: %q", asked)
	}
}

func TestCopyKeepsTheExactTexts(t *testing.T) {
	questions, _ := Read(padded())
	copied := Copy(questions)
	if copied[0].AnswerKey() != paddedQuestion || copied[0].Options[0].AnswerValue() != paddedLabel {
		t.Fatalf("the copy lost the exact texts: %+v", copied[0])
	}
	copied[0].Options[0].Value = "changed"
	if questions[0].Options[0].Value == "changed" {
		t.Fatal("the copy shares the choices")
	}
}
