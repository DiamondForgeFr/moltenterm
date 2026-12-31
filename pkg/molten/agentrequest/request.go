// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentrequest keeps what MoltenTerm says of the lines it types into an agent's prompt by itself or on a click
// (FR-CONV-007, #3166), so that the Conversation view draws them as requests and not as messages the developer typed.
//
//   - request.go: what a caller says of its line: a kind and its parameters, never a ready sentence, since the interface
//     writes the sentence in its own language. An agent's own words, and the developer's, stay as they are.
//   - typed.go: the typing path writes the record, once the line really went in. Nothing else writes one.
//   - match.go: the rule that ties a record to one message of a transcript. Read it first: it is the only thing that
//     lets an entry show.
//   - store.go: where the records are kept, and for how long. files.go: the bounded reads inside a request's folder.
//
// A record gives the agent nothing and allows nothing: it is read by the windows alone, to draw an entry.
package agentrequest

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// The kinds of a request. Each one has its sentence, and what it asks, in the interface's languages. must match
// frontend/moltenterm-shell/conversation/request-model.ts
const (
	// KindAgent: another agent's hand-off. Params: text (its goal, in its own words).
	KindAgent = "agent"
	// KindPlain: MoltenTerm typed a line that no caller described. It shows as a request all the same.
	KindPlain = "plain"
	// KindPageComments: the developer's numbered comments on a page. Params: count, page, file ("yes" when the page is a file
	// of the project), lead ("yes" when the agent leads the project and hands them out).
	KindPageComments = "pagecomments"
	// KindPrResume: resume a pull request and finish it. Params: pr.
	KindPrResume = "prresume"
	// KindReviewRound: apply a published review round. Params: pr, round.
	KindReviewRound = "reviewround"
	// KindRebase: bring a pull request's branch up to date. Params: pr, and merged, the one whose merge made it conflict.
	KindRebase = "rebase"
	// KindRebaseSecurity: bring it up to date because a security fix was merged. Params: pr, fix.
	KindRebaseSecurity = "rebasesecurity"
	// KindRebaseBatch: bring it up to date for the merge queue. Params: pr, base.
	KindRebaseBatch = "rebasebatch"
	// KindChecks: repair the failed checks of a pull request. Params: pr.
	KindChecks = "checks"
	// KindUnblock: lift everything that blocks a pull request. Params: pr.
	KindUnblock = "unblock"
	// KindSubagent: continue a sub-agent that stopped. Params: branch, and ticket when it is known.
	KindSubagent = "subagent"
	// KindWorktree: clean up the worktree a pull request left. Params: pr.
	KindWorktree = "worktree"
	// KindSecurityFix: fix the security alerts that block the pull requests. Params: count.
	KindSecurityFix = "securityfix"
	// KindSecurityMore: more alerts joined the fix the agent works on. Params: count.
	KindSecurityMore = "securitymore"
	// KindCarry: resolve the conflicts of a change carried from one branch to another. Params: pr, target.
	KindCarry = "carry"
	// KindRelease: resolve what stops a release. Params: version, step.
	KindRelease = "release"
	// KindTicket: build a ticket the agent queue started. Params: ticket.
	KindTicket = "ticket"
	// KindJob: describe a job of the project's CI. Params: job.
	KindJob = "job"
	// KindTrustGiven: the developer agreed to the commands of a project. Params: project, and command, the one to run again.
	KindTrustGiven = "trustgiven"
	// KindPipeline: help the developer with the pipeline setup of a project. Params: project.
	KindPipeline = "pipeline"
	// KindTab: the developer shared a browser tab. Params: page.
	KindTab = "tab"
	// KindDesignChoice, KindDesignSkip, KindDesignAgree, KindDesignValidate, KindDesignGiveUp: what the developer decided
	// in a mod's design view. Params: mod.
	KindDesignChoice   = "designchoice"
	KindDesignSkip     = "designskip"
	KindDesignAgree    = "designagree"
	KindDesignValidate = "designvalidate"
	KindDesignGiveUp   = "designgiveup"
	// KindLog: look into what MoltenTerm's own log watch saw.
	KindLog = "log"
	// KindBriefing: brief the developer on a pull request again. Params: pr.
	KindBriefing = "briefing"
	// KindReview: review a pull request with the developer. Params: pr.
	KindReview = "review"
	// KindQuestion: the developer's question on a pull request, in their words. Params: pr, text, file, lines.
	KindQuestion = "question"
	// KindDiscuss: the developer discusses one of their review comments. Params: pr, text, file, lines.
	KindDiscuss = "discuss"
	// KindTranslate: translate the review's comments before they are published. Params: pr, count.
	KindTranslate = "translate"
	// KindBrainstorm: go on with the subject a brainstorm settled.
	KindBrainstorm = "brainstorm"
	// KindSentAllowed, KindSentRefused, KindSentFailed: what became of a hand-off this agent asked for. Params: to.
	KindSentAllowed = "sentallowed"
	KindSentRefused = "sentrefused"
	KindSentFailed  = "sentfailed"
)

// The marks of what comes with a request. must match frontend/moltenterm-shell/conversation/request-model.ts
const (
	MarkImage    = "image"
	MarkPage     = "page"
	MarkPr       = "pr"
	MarkTicket   = "ticket"
	MarkSecurity = "security"
	MarkFile     = "file"
)

// What is left on a pull request, each a kind with its name. must match
// frontend/moltenterm-shell/conversation/request-model.ts
const (
	LeftChecks       = "checks"
	LeftConflicts    = "conflicts"
	LeftBehind       = "behind"
	LeftCannotRebase = "cannotrebase"
	LeftChanges      = "changes"
	LeftDraft        = "draft"
	LeftReport       = "report"
	LeftRound        = "round"
	LeftLocalCi      = "localci"
)

// MaxText is how much of a parameter is kept, in characters: a sentence. A caller gives a longer text whole in Detail.
const MaxText = 600

const (
	maxLabel    = 200
	maxParams   = 12
	maxMarks    = 40
	maxComments = 40
	maxComment  = 4000
	maxLeft     = 20
	maxFiles    = 50
	maxContext  = 16 * 1024
)

// Sender is the agent that sent a request to another one; a request without one is MoltenTerm's own.
type Sender struct {
	Name      string `json:"name,omitempty"`
	Agent     string `json:"agent,omitempty"`
	AgentName string `json:"agentname,omitempty"`
	Project   string `json:"project,omitempty"`
}

// Mark is one thing that comes with a request, for the small marks of its entry. Label is what it names (a file as the
// project names it, a page's title), Title what its tip adds (a pull request's title, a comment, the lines of a file),
// Branch the version a page was served from.
type Mark struct {
	Kind   string `json:"kind"`
	N      int    `json:"n,omitempty"`
	Label  string `json:"label,omitempty"`
	Title  string `json:"title,omitempty"`
	Branch string `json:"branch,omitempty"`
}

// Comment is one numbered comment of the developer. Picture: its picture is kept with the request, under this name;
// PictureSum: the picture as MoltenTerm wrote it, for the store alone.
type Comment struct {
	N          int    `json:"n"`
	Text       string `json:"text,omitempty"`
	Element    string `json:"element,omitempty"`
	Picture    string `json:"picture,omitempty"`
	PictureSum string `json:"picturesum,omitempty"`
}

// Left is one thing left to do, named by its kind.
type Left struct {
	Kind string `json:"kind"`
	Name string `json:"name,omitempty"`
}

// File is one file a request names, as the receiver's project names it when it is in it.
type File struct {
	Name  string `json:"name"`
	Lines string `json:"lines,omitempty"`
	Note  string `json:"note,omitempty"`
}

// Detail is the whole request, which the unfolded entry shows. Context and Asked are the sender's or the developer's own
// words, as they are; what MoltenTerm asks in its own words is worded by the interface from the kind.
type Detail struct {
	Context  string    `json:"context,omitempty"`
	Asked    string    `json:"asked,omitempty"`
	Comments []Comment `json:"comments,omitempty"`
	Left     []Left    `json:"left,omitempty"`
	Files    []File    `json:"files,omitempty"`
}

// Picture is the picture of the comment N, written in the request's folder (KeepPictures). Ext: with its dot.
type Picture struct {
	N    int
	Ext  string
	Data []byte
}

// Request is what a caller says of the line it has MoltenTerm type.
type Request struct {
	Kind   string            `json:"kind"`
	Params map[string]string `json:"params,omitempty"`
	From   *Sender           `json:"from,omitempty"`
	// Click: a click of the developer asked for it. Without one, MoltenTerm acted by itself.
	Click bool `json:"click,omitempty"`
	// Reply: the sender waits for an answer.
	Reply bool    `json:"reply,omitempty"`
	Marks []Mark  `json:"marks,omitempty"`
	Whole *Detail `json:"-"`
	// Private: the line names a page of a private browser. Its length and its sum are kept, never its text; the rest of the
	// request is kept as any other's, so its caller leaves out what names the page.
	Private bool `json:"-"`

	// BriefPath and OutcomePath: the request's brief and the outcome line the agent is asked for, when there are, both in
	// MoltenTerm's data folder. They are kept relative to it and never shown in the short form.
	BriefPath   string `json:"-"`
	OutcomePath string `json:"-"`
	// Pictures: the comments' pictures, for the request's folder (the hand-offs write them there).
	Pictures []Picture `json:"-"`
}

type requestKey struct{}

// With says what the lines typed under ctx are. The typing path reads it once a line went in.
func With(ctx context.Context, req Request) context.Context {
	return context.WithValue(ctx, requestKey{}, req)
}

// From is the request With put in ctx.
func From(ctx context.Context) (Request, bool) {
	req, ok := ctx.Value(requestKey{}).(Request)
	return req, ok
}

// WithBrief adds the brief of the request ctx carries, and its outcome line's path ("" when none is asked).
func WithBrief(ctx context.Context, briefPath string, outcomePath string) context.Context {
	req, ok := From(ctx)
	if !ok {
		return ctx
	}
	req.BriefPath, req.OutcomePath = briefPath, outcomePath
	return With(ctx, req)
}

// Number is n as a parameter.
func Number(n int) string {
	return strconv.Itoa(n)
}

// PictureName is where the picture of the comment n is kept in a request's folder.
func PictureName(n int, ext string) string {
	return filepath.ToSlash(filepath.Join(PicturesDirName, strconv.Itoa(n)+ext))
}

// oneLine is a name or a short text as an entry shows it: on one line, its hidden characters as marks.
func oneLine(text string, max int) string {
	return cutRunes(strings.Join(strings.Fields(termtext.RevealHidden(termtext.Plain(text))), " "), max)
}

func block(text string, max int) string {
	return cutRunes(strings.TrimSpace(termtext.RevealHidden(termtext.Plain(text))), max)
}

func cutRunes(text string, max int) string {
	runes := []rune(text)
	if len(runes) <= max {
		return text
	}
	return string(runes[:max-1]) + "…"
}

func head[T any](list []T, max int) []T {
	if len(list) > max {
		return list[:max]
	}
	return list
}

// cleaned is the request as it is kept: every text on one line and bounded, a copy of its own.
func (req Request) cleaned() Request {
	rtn := req
	rtn.Kind = oneLine(req.Kind, maxLabel)
	if rtn.Kind == "" {
		rtn.Kind = KindPlain
	}
	rtn.Params, rtn.Marks, rtn.Pictures = nil, nil, nil
	if len(req.Params) > 0 && len(req.Params) <= maxParams {
		rtn.Params = map[string]string{}
		for key, value := range req.Params {
			if value = oneLine(value, MaxText); value != "" {
				rtn.Params[key] = value
			}
		}
	}
	if req.From != nil {
		rtn.From = &Sender{Name: oneLine(req.From.Name, maxLabel), Agent: oneLine(req.From.Agent, maxLabel),
			AgentName: oneLine(req.From.AgentName, maxLabel), Project: oneLine(req.From.Project, maxLabel)}
	}
	for _, m := range head(req.Marks, maxMarks) {
		rtn.Marks = append(rtn.Marks, Mark{Kind: m.Kind, N: m.N, Label: oneLine(m.Label, maxLabel), Title: oneLine(m.Title, maxLabel),
			Branch: oneLine(m.Branch, maxLabel)})
	}
	rtn.Whole = req.Whole.cleaned()
	return rtn
}

func (d *Detail) cleaned() *Detail {
	if d == nil {
		return nil
	}
	rtn := &Detail{Context: block(d.Context, maxContext), Asked: block(d.Asked, maxContext)}
	for _, c := range head(d.Comments, maxComments) {
		rtn.Comments = append(rtn.Comments, Comment{N: c.N, Text: block(c.Text, maxComment), Element: oneLine(c.Element, maxLabel),
			Picture: c.Picture, PictureSum: c.PictureSum})
	}
	for _, l := range head(d.Left, maxLeft) {
		rtn.Left = append(rtn.Left, Left{Kind: l.Kind, Name: oneLine(l.Name, maxLabel)})
	}
	for _, f := range head(d.Files, maxFiles) {
		rtn.Files = append(rtn.Files, File{Name: oneLine(f.Name, maxLabel), Lines: oneLine(f.Lines, maxLabel), Note: oneLine(f.Note, MaxText)})
	}
	return rtn
}
