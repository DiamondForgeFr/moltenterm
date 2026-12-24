// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

// The questions of the agent's question tool and what became of them (FR-CONV-003, AC-12) are read from the transcript's own
// records, never from what a window held: the view draws them again, the same, in any window and after it was closed.

const askedCall = "toolu_ask1"

func askInput(questions ...string) map[string]any {
	var list []any
	for _, q := range questions {
		list = append(list, map[string]any{
			"question": q, "header": "Cas",
			"options": []any{map[string]any{"label": "Oui", "description": "x"}, map[string]any{"label": "Non", "description": "y"}},
		})
	}
	return map[string]any{"questions": list}
}

// askResult is the record that ends the call: the words the tool returned and, when given, its structured result.
func (p *planTranscript) askResult(id string, content string, isError bool, structured any) {
	extra := ""
	if structured != nil {
		raw, _ := json.Marshal(structured)
		extra = `"toolUseResult":` + string(raw) + ","
	}
	p.record("user", map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": content, "is_error": isError}}}, extra)
}

// writeMore writes the transcript again with the records added since, which the follower reads from where it stopped.
func writeMore(t *testing.T, path string, p *planTranscript) {
	t.Helper()
	if err := os.WriteFile(path, []byte(p.b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

func askedOf(t *testing.T, p *planTranscript) *ConvToolCall {
	t.Helper()
	s := readConversation(t, p.write(t))
	for _, turn := range allTurns(t, s) {
		for _, item := range turn.Items {
			if item.Kind == ConvTool && item.Tool.Family == ConvFamilyAsk {
				return item.Tool
			}
		}
	}
	t.Fatal("the transcript holds no call of the question tool")
	return nil
}

func answersText(call *ConvToolCall) []string {
	var lines []string
	for _, asked := range call.Asked {
		line := asked.Question + " => "
		if asked.Answered {
			line += asked.Answer
		} else {
			line += "(none)"
		}
		lines = append(lines, line)
	}
	return lines
}

func wantAsked(t *testing.T, call *ConvToolCall, want ...string) {
	t.Helper()
	got := answersText(call)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("asked:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestAskedQuestionsAreReadFromTheResultRecord(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Un code promo offre-t-il la livraison ?", "Quels cas ?"))
	p.askResult(askedCall, `User has answered your questions: "x"="y".`, false, map[string]any{
		"questions": []any{},
		"answers":   map[string]any{"Un code promo offre-t-il la livraison ?": "Non, jamais", "Quels cas ?": "Un code expiré, Deux codes à la suite"},
	})
	p.end()
	call := askedOf(t, p)
	wantAsked(t, call,
		"Un code promo offre-t-il la livraison ? => Non, jamais",
		"Quels cas ? => Un code expiré, Deux codes à la suite")
	if !call.Done || call.Error {
		t.Errorf("done %v, error %v: the call ended with its answers", call.Done, call.Error)
	}
}

func TestAnAnswerIsMatchedByTheExactTextOfItsQuestion(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?", "Which one? "))
	p.askResult(askedCall, "ok", false, map[string]any{
		"answers": map[string]any{"which one?": "lower case", "Which one?": "exact", "Which one? ": "exact with its space", " Which one?": "leading space"},
	})
	p.end()
	wantAsked(t, askedOf(t, p), "Which one? => exact", "Which one? => exact with its space")
}

func TestADeclinedQuestionIsNotAnswered(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?", "And then?"))
	p.askResult(askedCall, "The user doesn't want to proceed with this tool use. The tool use was rejected.", true, nil)
	p.end()
	call := askedOf(t, p)
	wantAsked(t, call, "Which one? => (none)", "And then? => (none)")
	if !call.Done || !call.Error {
		t.Errorf("done %v, error %v: a declined call ended in error", call.Done, call.Error)
	}
}

func TestAnErroredCallKeepsNoAnswerEvenWhenItsRecordHoldsSome(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?"))
	p.askResult(askedCall, "Request interrupted by user for tool use", true, map[string]any{"answers": map[string]any{"Which one?": "A"}})
	p.end()
	wantAsked(t, askedOf(t, p), "Which one? => (none)")
}

func TestAQuestionTheRecordListsNoAnswerForStaysUnanswered(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("First?", "Second?"))
	p.askResult(askedCall, "ok", false, map[string]any{"answers": map[string]any{"First?": "Yes", "Second?": "   "}})
	p.end()
	wantAsked(t, askedOf(t, p), "First? => Yes", "Second? => (none)")
}

func TestAQuestionStillWaitingHasItsQuestionsAndNoAnswer(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("First?"))
	call := askedOf(t, p)
	wantAsked(t, call, "First? => (none)")
	if call.Done {
		t.Error("the call has no result yet")
	}
}

func TestTheAnswersAreReadFromTheWordsOfTheResultWhenTheRecordHasNoStructuredOnes(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?", "Why, then?"))
	p.askResult(askedCall, `User has answered your questions: "Which one?"="A, B", "Why, then?"="Because \"it\" works, \"mostly\"". You can now continue with the user's answers in mind.`, false, nil)
	p.end()
	wantAsked(t, askedOf(t, p), `Which one? => A, B`, `Why, then? => Because \"it\" works, \"mostly\"`)
}

func TestTheStructuredAnswersWinOverTheWordsOfTheResult(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?", "Second?"))
	p.askResult(askedCall, `User has answered your questions: "Which one?"="from the words", "Second?"="also the words". You can now continue with the user's answers in mind.`, false,
		map[string]any{"answers": map[string]any{"Which one?": "from the record"}})
	p.end()
	wantAsked(t, askedOf(t, p), "Which one? => from the record", "Second? => (none)")
}

func TestTheWordsOfAResultThatAreNotAnAnswerGiveNone(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?"))
	p.askResult(askedCall, `Which one?="A"`, false, nil)
	p.end()
	wantAsked(t, askedOf(t, p), "Which one? => (none)")
}

func TestTheQuestionsAreShownOnOneLineWithHiddenCharactersAsMarksAndCapped(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	hidden := "Run\u202e it?\nreally"
	p.call(askedCall, "AskUserQuestion", askInput(hidden, "2?", "3?", "4?", "5?"))
	p.askResult(askedCall, "ok", false, map[string]any{"answers": map[string]any{hidden: "yes\u200b\nsir", "5?": "never read"}})
	p.end()
	call := askedOf(t, p)
	if len(call.Asked) != convMaxAsked {
		t.Fatalf("%d questions kept, want %d", len(call.Asked), convMaxAsked)
	}
	first := call.Asked[0]
	if strings.ContainsAny(first.Question, "\n\u202e") || !strings.Contains(first.Question, "<U+202E>") {
		t.Errorf("question %q: one line, the hidden character shown as a mark", first.Question)
	}
	if strings.ContainsAny(first.Answer, "\n\u200b") || !first.Answered || !strings.Contains(first.Answer, "<U+200B>") {
		t.Errorf("answer %q: one line, the hidden character shown as a mark", first.Answer)
	}
}

func TestALongAnswerIsCut(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?"))
	p.askResult(askedCall, "ok", false, map[string]any{"answers": map[string]any{"Which one?": strings.Repeat("é", convAnswerRunes+50)}})
	p.end()
	got := askedOf(t, p).Asked[0].Answer
	if n := len([]rune(got)); n != convAnswerRunes || !strings.HasSuffix(got, "…") {
		t.Errorf("%d runes ending %q, want %d with the cut mark", n, got[len(got)-4:], convAnswerRunes)
	}
}

func TestAnAnswerComesFromTheRecordAfterTheTurnWasSnapshotted(t *testing.T) {
	p := &planTranscript{pad: 10}
	p.turn("fix it")
	p.call(askedCall, "AskUserQuestion", askInput("Which one?"))
	a := MakeClaudeAdapter([]string{"/nowhere"})
	path := p.write(t)
	s := newConversationSession(a, path, true, true)
	f := openTestFollower(t, path)
	pollConversation(t, a, s, f)
	before := allTurns(t, s)
	asked := before[0].Items[len(before[0].Items)-1].Tool.Asked
	p.askResult(askedCall, "ok", false, map[string]any{"answers": map[string]any{"Which one?": "A"}})
	writeMore(t, path, p)
	pollConversation(t, a, s, f)
	after := allTurns(t, s)
	if asked[0].Answered {
		t.Error("a snapshot taken before the answer changed with it")
	}
	if got := after[0].Items[len(after[0].Items)-1].Tool.Asked[0]; !got.Answered || got.Answer != "A" {
		t.Errorf("after the answer: %+v", got)
	}
}

func TestAnswersFromTextNeedTheCallsOwnQuestions(t *testing.T) {
	text := `User has answered your questions: "Other?"="x", "Which one?"="A". You can now continue with the user's answers in mind.`
	got := convAnswersFromText([]string{"Which one?"}, text)
	if fmt.Sprint(got) != "map[Which one?:A]" {
		t.Errorf("answers %v: only the questions the call asked are read", got)
	}
	if convAnswersFromText([]string{"Which one?"}, "something else") != nil {
		t.Error("words that are not the tool's answers give none")
	}
}
