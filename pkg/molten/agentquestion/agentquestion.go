// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentquestion reads the questions Claude Code asks the developer (its AskUserQuestion tool) and builds the
// answers it takes back. Two places answer a question for the developer, Brokk's talk window (brokksession) and the
// conversation view's message field (keepawake's permission gate, FR-CONV-003, #3070), and both read and answer it
// through this one package, so a question one of them cannot read in full is the same question the other leaves to the
// terminal, and an answer one of them accepts is an answer the other would accept.
//
// It is a leaf package: it imports neither of its users.
package agentquestion

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	// Tool is the name of Claude Code's question tool.
	Tool = "AskUserQuestion"

	// A question of the agent: at most this many questions, at least and at most this many choices, at most this many
	// characters in a question, a label, a description and an answer. A question past these is not read: the agent's
	// terminal asks it, because a question cut on screen cannot be answered from there.
	MaxQuestions    = 4
	MinChoices      = 2
	MaxChoices      = 10
	MaxQuestionText = 480
	MaxChoiceLabel  = 200
	MaxChoiceDetail = 1000
	MaxAnswer       = 4000

	// answerJoiner separates the labels of a question that takes several choices.
	answerJoiner = ", "
)

// Question is one question of the agent to the developer, as AskUserQuestion sends it: the question, its short header,
// its choices, and whether several may be picked.
type Question struct {
	Question    string   `json:"question"`
	Header      string   `json:"header,omitempty"`
	Options     []Choice `json:"options"`
	MultiSelect bool     `json:"multiselect,omitempty"`
}

type Choice struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// Pick is the developer's answer to one question, as a window sends it: the choices it took, by their place in the
// question, and the words it wrote itself. The window never sends the label of a choice: the label is read from the
// question the server holds, so an answer is always one of the choices the agent offered or the developer's own words.
type Pick struct {
	Choices []int  `json:"choices,omitempty"`
	Text    string `json:"text,omitempty"`
}

var controlRuns = regexp.MustCompile("[\x00-\x09\x0b-\x1f\x7f]+")

// Read reads AskUserQuestion's input: one to four questions, each a text with a short header and two to ten choices,
// each choice a label and its description. Anything else is not read.
func Read(input map[string]any) ([]Question, bool) {
	list, ok := input["questions"].([]any)
	if !ok || len(list) == 0 || len(list) > MaxQuestions {
		return nil, false
	}
	seen := map[string]bool{}
	questions := make([]Question, 0, len(list))
	for _, raw := range list {
		obj, ok := raw.(map[string]any)
		if !ok {
			return nil, false
		}
		text, ok := plainText(obj["question"], MaxQuestionText, true)
		if !ok || seen[text] {
			return nil, false
		}
		seen[text] = true
		header, ok := plainText(obj["header"], MaxChoiceLabel, false)
		if !ok {
			return nil, false
		}
		multi, isBool := obj["multiSelect"].(bool)
		if obj["multiSelect"] != nil && !isBool {
			return nil, false
		}
		options, ok := obj["options"].([]any)
		if !ok || len(options) < MinChoices || len(options) > MaxChoices {
			return nil, false
		}
		q := Question{Question: text, Header: header, MultiSelect: multi, Options: make([]Choice, 0, len(options))}
		labels := map[string]bool{}
		for _, rawOption := range options {
			option, ok := rawOption.(map[string]any)
			if !ok {
				return nil, false
			}
			label, ok := plainText(option["label"], MaxChoiceLabel, true)
			if !ok || labels[label] {
				return nil, false
			}
			labels[label] = true
			detail, ok := plainText(option["description"], MaxChoiceDetail, false)
			if !ok {
				return nil, false
			}
			q.Options = append(q.Options, Choice{Label: label, Description: detail})
		}
		questions = append(questions, q)
	}
	return questions, true
}

// plainText reads a text of at most max characters with no control character but line breaks; required: it may not
// be missing or empty.
func plainText(value any, max int, required bool) (string, bool) {
	if value == nil {
		return "", !required
	}
	text, ok := value.(string)
	if !ok {
		return "", false
	}
	text = strings.TrimSpace(text)
	if (required && text == "") || utf8.RuneCountInString(text) > max || controlRuns.MatchString(text) {
		return "", false
	}
	return text, true
}

// Copy is a copy of the questions that shares nothing with them.
func Copy(questions []Question) []Question {
	if questions == nil {
		return nil
	}
	rtn := make([]Question, len(questions))
	for i, q := range questions {
		rtn[i] = q
		rtn[i].Options = append([]Choice{}, q.Options...)
	}
	return rtn
}

// CleanAnswers checks answers given by the text of each question: one for each question, none for another, each a
// text of its own (a choice's label, several joined, or what the developer wrote), without control characters but the
// line breaks, and no longer than MaxAnswer.
func CleanAnswers(questions []Question, answers map[string]string) (map[string]string, bool) {
	if len(questions) == 0 || len(answers) != len(questions) {
		return nil, false
	}
	rtn := make(map[string]string, len(questions))
	for _, q := range questions {
		answer, ok := answers[q.Question]
		answer = strings.TrimSpace(controlRuns.ReplaceAllString(answer, " "))
		if !ok || answer == "" || utf8.RuneCountInString(answer) > MaxAnswer {
			return nil, false
		}
		rtn[q.Question] = answer
	}
	return rtn, true
}

// AnswersOf builds the answers from what a window picked, one pick for each question in the order of the questions the
// caller holds. A question takes exactly one of a choice or the developer's own words, and a question that takes several
// choices takes any of them, with the words as one more. A choice that does not exist, a choice twice, no answer at all
// and a text no answer may be (CleanAnswers) refuse the whole answer: nothing of it reaches the agent.
func AnswersOf(questions []Question, picks []Pick) (map[string]string, bool) {
	if len(questions) == 0 || len(picks) != len(questions) {
		return nil, false
	}
	byText := make(map[string]string, len(questions))
	for i, q := range questions {
		answer, ok := answerOf(q, picks[i])
		if !ok {
			return nil, false
		}
		byText[q.Question] = answer
	}
	return CleanAnswers(questions, byText)
}

func answerOf(q Question, pick Pick) (string, bool) {
	own := strings.TrimSpace(controlRuns.ReplaceAllString(pick.Text, " "))
	if len(pick.Choices) == 0 && own == "" {
		return "", false
	}
	if !q.MultiSelect && len(pick.Choices)+boolCount(own != "") != 1 {
		return "", false
	}
	if len(pick.Choices) > len(q.Options) {
		return "", false
	}
	taken := make([]bool, len(q.Options))
	for _, at := range pick.Choices {
		if at < 0 || at >= len(q.Options) || taken[at] {
			return "", false
		}
		taken[at] = true
	}
	parts := make([]string, 0, len(pick.Choices)+1)
	for at, yes := range taken {
		if yes {
			parts = append(parts, q.Options[at].Label)
		}
	}
	if own != "" {
		parts = append(parts, own)
	}
	return strings.Join(parts, answerJoiner), true
}

func boolCount(yes bool) int {
	if yes {
		return 1
	}
	return 0
}

// UpdatedInput is the tool's input as the agent sent it, with the answers added: the question tool reads the
// developer's answers from its own input (questions, answers), and the hook gives it back as the permission's
// updatedInput. The input it is given is not changed.
func UpdatedInput(input map[string]any, answers map[string]string) map[string]any {
	updated := make(map[string]any, len(input)+1)
	for k, v := range input {
		updated[k] = v
	}
	list := make(map[string]any, len(answers))
	for k, v := range answers {
		list[k] = v
	}
	updated["answers"] = list
	return updated
}
