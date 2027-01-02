// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"crypto/subtle"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A request the rules keep for the developer is allowed in two steps (#3221): the first click opens the risk, the second
// says yes to it. wavesrv holds the two steps itself: the first one (Gate.Confirm) gives a word for that one request, and
// an allow counts only with it. A window that never showed the risk has no word, and a word of one request is none of
// another's. Refusing takes one step.

const (
	// GateConfirmCommand: a window opens the second step of an allow (GateConfirmRequest).
	GateConfirmCommand = "agentpermitconfirm"
	// GateOpened: the second step is open, and GateConfirmResult.Word is its word.
	GateOpened = "opened"

	// confirmSettle: an allow that comes sooner after the risk was asked for is not a second decision: the window could not
	// even have drawn it. Shorter than the window's own wait (SettleMs in conversation/composer/composer-fresh.ts).
	confirmSettle = 300 * time.Millisecond
	// How many windows may have the second step of one request open; the oldest word goes first.
	maxConfirmWords = 8
)

// GateConfirmRequest is a window's first click on "Allow…".
type GateConfirmRequest struct {
	Id      string `json:"id"`
	BlockId string `json:"blockid"`
}

type GateConfirmResult struct {
	Status string `json:"status"`
	Word   string `json:"word,omitempty"`
	// What the word says yes to: a window that shows another risk drops the word and shows this one first.
	Risks []*uimsg.Text `json:"risks,omitempty"`
}

type confirmWord struct {
	word string
	at   time.Time
}

// asksTwice tells whether a request takes the two steps: the deny list, the sandbox or the protections keep it for the
// developer. kept are the reasons no automatic mode gets past (PermissionRequest.Kept). A command of a tool MoltenTerm does not
// know is an ordinary request that no mode takes: one step. A reason nobody told apart here takes two.
func asksTwice(kept []string, sandbox string) bool {
	return sandbox != "" || slices.ContainsFunc(kept, keptTwice)
}

func keptTwice(reason string) bool {
	return !strings.HasPrefix(reason, reasonUnknownTool)
}

// judgeEntry writes what the rules say of a held request on it. Any second step opened before is void when that changes: what
// the developer said yes to is what the window shows now.
func (e *gateEntry) judgeEntry(kept []string) {
	if !slices.Equal(kept, e.kept) {
		e.words = nil
	}
	confirm, first := asksTwice(kept, e.view.Sandbox), firstOf(kept)
	e.kept = kept
	e.view.Reason, e.view.ReasonText, e.view.Confirm = first, DenyReasonText(first), confirm
	e.view.Risks = nil
	if confirm {
		e.view.Risks = risksOf(kept, e.view.Sandbox)
	}
}

// Confirm opens the second step of an allow for one window, for the request held under that id in that terminal: it gives the
// word its answer must carry. A request that takes one step has none.
func (g *Gate) Confirm(c GateConfirmRequest) GateConfirmResult {
	if g.dropIfWentOn(c.Id) {
		g.tellOpen(c.BlockId)
		g.changed()
		return GateConfirmResult{Status: GateGone}
	}
	var current RunRef
	running := false
	if g.env.RunOf != nil {
		current, running = g.env.RunOf(c.BlockId)
	}
	word := g.env.NewId()
	g.lock.Lock()
	defer g.lock.Unlock()
	e := g.answerableLocked(c.Id, c.BlockId, current, running)
	if e == nil {
		return GateConfirmResult{Status: GateGone}
	}
	if !e.view.Confirm || e.view.Clipped || e.view.Kind == RequestKindQuestion {
		return GateConfirmResult{Status: GateInvalid}
	}
	if len(e.words) >= maxConfirmWords {
		e.words = append([]confirmWord{}, e.words[1:]...)
	}
	e.words = append(e.words, confirmWord{word: word, at: g.env.Now()})
	return GateConfirmResult{Status: GateOpened, Word: word, Risks: e.view.Risks}
}

// confirmed tells whether an allow may go through: the request takes one step, or the answer carries a word of its own second
// step, opened long enough ago to have been read.
func (e *gateEntry) confirmed(word string, now time.Time) bool {
	if !e.view.Confirm {
		return true
	}
	if word == "" {
		return false
	}
	for _, w := range e.words {
		if subtle.ConstantTimeCompare([]byte(w.word), []byte(word)) == 1 {
			return now.Sub(w.at) >= confirmSettle
		}
	}
	return false
}

// risksOf says what an allow risks, one sentence for each rule that keeps the request. The sentences are ours, by the rule
// that matched: they hold no word of the agent, neither its description nor a path or a name it gave, which could be made to
// read as a reassurance. The command itself is on the card, whole.
func risksOf(kept []string, sandbox string) []*uimsg.Text {
	var risks []*uimsg.Text
	for _, reason := range kept {
		if keptTwice(reason) {
			risks = append(risks, riskText(reason))
		}
	}
	if sandbox != "" {
		risks = append(risks, riskText(sandboxReason(sandbox)))
	}
	return risks
}

// riskText is the risk of a rule, by the reason it gives. TestEveryRuleSaysItsRisk fails when a rule has none of its own.
func riskText(reason string) *uimsg.Text {
	branch, pushes := strings.CutPrefix(reason, reasonForcePush)
	switch {
	case pushes && mainBranches[branch]:
		return uimsg.Make("keepawake.risk.forcepush", "branch", branch)
	case pushes:
		return uimsg.Make("keepawake.risk.forcepushsome")
	case strings.HasPrefix(reason, reasonRemove):
		return uimsg.Make("keepawake.risk.remove")
	case strings.HasPrefix(reason, reasonCredential):
		return uimsg.Make("keepawake.risk.credential")
	case reason == reasonKeychain:
		return uimsg.Make("keepawake.risk.keychain")
	case strings.HasPrefix(reason, reasonOpaque):
		return uimsg.Make("keepawake.risk.opaque")
	case strings.HasPrefix(reason, reasonProtection):
		return uimsg.Make("keepawake.risk.protection")
	case reason == reasonSandbox:
		return uimsg.Make("keepawake.risk.sandbox")
	case reason == reasonSandboxMaybe:
		return uimsg.Make("keepawake.risk.sandboxmaybe")
	}
	return uimsg.Make("keepawake.risk.other")
}
