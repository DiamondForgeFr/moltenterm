// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"fmt"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The notices about a request MoltenTerm wrote (#2149): Brokk's (NotificationInput.Boss), in calm words, and without the
// brief's path, a file of MoltenTerm's the developer has no use for. A hand-off between two agents keeps its own.

// stillUseful names what a request that never arrived would have done, for the developer to decide whether to send it
// again. Without a number or a branch to name, the request is only said to still stand.
func stillUseful(about agentrequest.Request) (string, *uimsg.Text) {
	pr, branch := about.Params["pr"], about.Params["branch"]
	switch {
	case about.Kind == agentrequest.KindSubagent && branch != "":
		return fmt.Sprintf("Finishing the work on %s is still useful.", branch), uimsg.Make("handoff.still.subagent", "branch", branch)
	case pr == "":
	case about.Kind == agentrequest.KindRebase, about.Kind == agentrequest.KindRebaseSecurity, about.Kind == agentrequest.KindRebaseBatch:
		return fmt.Sprintf("Bringing PR #%s up to date is still useful.", pr), uimsg.Make("handoff.still.rebase", "pr", pr)
	case about.Kind == agentrequest.KindChecks:
		return fmt.Sprintf("Repairing the checks of PR #%s is still useful.", pr), uimsg.Make("handoff.still.checks", "pr", pr)
	case about.Kind == agentrequest.KindUnblock:
		return fmt.Sprintf("Unblocking PR #%s is still useful.", pr), uimsg.Make("handoff.still.unblock", "pr", pr)
	case about.Kind == agentrequest.KindPrResume, about.Kind == agentrequest.KindReviewRound:
		return fmt.Sprintf("Finishing PR #%s is still useful.", pr), uimsg.Make("handoff.still.finish", "pr", pr)
	case about.Kind == agentrequest.KindWorktree:
		return fmt.Sprintf("Cleaning up the working folder of PR #%s is still useful.", pr), uimsg.Make("handoff.still.worktree", "pr", pr)
	}
	return "The request still stands.", uimsg.Make("handoff.still.request")
}

// endedReason, timeoutReason: why a request left the queue without being typed.
func endedReason(d *delivery) (string, *uimsg.Text) {
	receiver := d.to.callName()
	if d.from.App {
		return fmt.Sprintf("%s ended before taking it.", capitalize(receiver)), uimsg.Make("handoff.still.ended", "receiver", receiver)
	}
	return fmt.Sprintf("%s ended before its prompt was idle.", capitalize(receiver)), uimsg.Make("handoff.undelivered.ended", "receiver", receiver)
}

func timeoutReason(d *delivery) (string, *uimsg.Text) {
	receiver := d.to.callName()
	if d.from.App {
		return fmt.Sprintf("%s had no free moment for an hour.", capitalize(receiver)), uimsg.Make("handoff.still.busy", "receiver", receiver)
	}
	return fmt.Sprintf("%s's prompt was not idle within an hour.", capitalize(receiver)), uimsg.Make("handoff.undelivered.timeout", "receiver", receiver)
}

// appNotice is a notice about MoltenTerm's own request d, which still stands: why it did not go through, then what it was.
func appNotice(d *delivery, kind string, title string, titleText *uimsg.Text, reason string, reasonText *uimsg.Text) molten.NotificationInput {
	still, stillText := stillUseful(d.about)
	input := molten.NotificationInput{
		Source:      NotificationSource,
		Title:       title,
		TitleText:   titleText,
		Message:     strings.TrimSpace(reason) + " " + still,
		MessageText: uimsg.Make("handoff.still.message").With("reason", reasonText).With("still", stillText),
		Kind:        kind,
		Boss:        true,
	}
	if kind == "info" && d.resend != nil {
		input.Actions = []molten.NotificationAction{*d.resend}
	}
	return input
}

// typedNotice: MoltenTerm's request waits for Enter in the receiver's prompt.
func typedNotice(d *delivery) (string, *uimsg.Text, string, *uimsg.Text) {
	receiver := d.to.callName()
	return fmt.Sprintf("MoltenTerm's request is in %s's prompt: press Enter in its terminal to send it", receiver),
		uimsg.Make("handoff.typed.request", "receiver", receiver),
		"It comes after what was already in the prompt.",
		uimsg.Make("handoff.typed.requestmessage")
}
