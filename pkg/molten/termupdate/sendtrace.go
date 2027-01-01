// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The line a refused message of the conversation view leaves in the log (#3194): the code of its reason, the step it stopped at
// and what the checks read there. Codes and numbers only: never the text, a path, a name, an id or an image, so every field
// here is a number, a boolean or a constant of the code.

// The steps of a message, in their order.
const (
	stepRequest  = "request"
	stepTerminal = "terminal"
	stepGate     = "gate"
	stepPrompt   = "prompt"
	stepClear    = "clear"
	stepShell    = "shell"
	stepBase     = "base"
	stepImage    = "image"
	stepText     = "text"
	stepEnter    = "enter"
	// stepLay: the message is put in the prompt whole, through the agent's editor (draftsend.go).
	stepLay = "lay"

	baseUnread  = "unread"
	baseKnown   = "known"
	baseReading = "reading"
	baseUnknown = "unknown"

	// notRead stands for what the message was refused before reading.
	notRead = "-"
)

// sendTrace is what is known of a message on its way, filled as the checks read it.
type sendTrace struct {
	step  string
	image int
	agent string

	gated             bool
	state, rest       string
	byHook, precise   bool
	request, queueing bool
	prompt            AgentInputState
	restored          bool
	base              string
	transcript, floor int
	floored           bool
	from              []int
	watch             func() PasteLook
	images, text      int
	clear             bool
	// brought: see ConversationResult. reads: the agent's prompt can be read.
	brought bool
	reads   bool
	// out is the message this send took out of the draft (draftState.Out), nil for none.
	out *draftText
}

func makeSendTrace(req ConversationRequest) *sendTrace {
	return &sendTrace{step: stepRequest, base: baseUnread, images: len(req.Images), text: utf8.RuneCountInString(req.Text), clear: req.ClearConfirmed}
}

// baseRead notes how the read of the transcript's highest number ended.
func (t *sendTrace) baseRead(highest int, err error) {
	switch {
	case errors.Is(err, companion.ErrImagesReading):
		t.base = baseReading
	case err != nil:
		t.base = baseUnknown
	default:
		t.base, t.transcript = baseKnown, highest
	}
}

func orNotRead(s string) string {
	if s == "" {
		return notRead
	}
	return s
}

// refusedLine is the line. took: how long the message was on its way.
func (u *Updater) refusedLine(blockId string, t *sendTrace, res ConversationResult, took time.Duration) string {
	var b strings.Builder
	step := t.step
	if step == stepImage {
		step = fmt.Sprintf("%s%d/%d", stepImage, t.image, t.images)
	}
	fmt.Fprintf(&b, "molten: conversation message refused: reason=%s step=%s ms=%d agent=%s", orNotRead(res.Reason), step, took.Milliseconds(), orNotRead(t.agent))
	fmt.Fprintf(&b, " images=%d chars=%d clear=%t typed=%t pasted=%t", t.images, t.text, t.clear, res.Typed, res.Pasted)
	if t.gated {
		fmt.Fprintf(&b, " state=%s byhook=%t precise=%t rest=%s request=%t queue=%t", orNotRead(t.state), t.byHook, t.precise, orNotRead(t.rest), t.request, t.queueing)
		in := t.prompt
		fmt.Fprintf(&b, " known=%t doubt=%d own=%t foreign=%t restored=%t menu=%t shell=%t shellknown=%t", in.Known, in.ImageDoubt, in.Own, in.Foreign, t.restored, in.Menu, in.Shell, in.ShellKnown)
	}
	if t.base != baseUnread {
		fmt.Fprintf(&b, " base=%s transcript=%d", t.base, t.transcript)
		if t.floored {
			fmt.Fprintf(&b, " floor=%d", t.floor)
			for _, n := range t.from {
				fmt.Fprintf(&b, " from=%d", n)
			}
		}
		if u.env.ImageProgress != nil {
			read, total := u.env.ImageProgress(blockId)
			fmt.Fprintf(&b, " read=%d/%d", read, total)
		}
	}
	if u.env.Placeholders.Drawn != nil && t.gated {
		drawn, heard := u.env.Placeholders.Drawn(blockId)
		fmt.Fprintf(&b, " drawn=%d heard=%t", drawn, heard)
	}
	if t.watch != nil {
		w := t.watch()
		fmt.Fprintf(&b, " wanted=%d counted=%d last=%d stray=%t echoed=%t", w.Wanted, w.Counted, w.Last, w.Stray, w.Echoed)
	}
	return b.String()
}

func (u *Updater) logRefused(line string) {
	if u.env.Logf != nil {
		u.env.Logf("%s\n", line)
		return
	}
	log.Printf("%s\n", line)
}

// refusedStageLine is the line of an image that was not kept: reason is a code of convimage, size what the window sent, encoded.
func refusedStageLine(reason string, size int, took time.Duration) string {
	return fmt.Sprintf("molten: conversation image refused: reason=%s size=%d ms=%d", reason, size, took.Milliseconds())
}
