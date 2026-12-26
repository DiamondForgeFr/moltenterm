// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

// BusyNoTranscript is the reason Busy gives when the agent's transcript is not found: nothing can say whether the agent is
// at rest, which is no busy agent. The verdict tells it apart (EndUnproved), so that it never waits for ever.
const BusyNoTranscript = "its transcript was not found"

// BusyNoReader is the reason Busy gives when the agent that runs in the terminal has no transcript reader at all: its
// transcript is never read, so nothing will ever say whether the agent is at rest, however long the retry waits.
const BusyNoReader = "its agent has no transcript reader"

// endProbe is what the verdict on the terminal of a session left reads, each time it asks (#3108, AC-9). The reads are
// functions because the order they are made in is the rule: the cheap proof first, the slow check next, the proof again
// right before the close.
type endProbe struct {
	// NoHumanInput is the proof that nothing a human wrote is in the terminal.
	NoHumanInput func() bool
	// HumanTyped: the input watch saw a human type there (a fact, never a failure to tell).
	HumanTyped func() bool
	// Busy says why the terminal is not to be closed nor given back now, "" when nothing of it is in flight and its agent has
	// ended or is at rest with no request pending. It is the slow check: it reads the agent's transcript.
	Busy func() string
}

// endVerdict decides what becomes of the terminal of a session left. EndClosed means it may be closed now.
//   - a proof that cannot be made for good (a restart forgot what the input watch saw) is EndNever, whatever else holds;
//   - a terminal that is busy is EndLater, whether a human typed in it or not: a working agent is never released to the
//     ordinary path, where a request of it could be approved by a coffee, nor closed over its work; one whose transcript was
//     not found is EndUnproved, which waits a bounded time and is then given back; so is one whose agent has no reader at
//     all and where a human typed, but where nobody did it stays as it is, retired and out of sight (EndNever): giving it
//     back would open its tab among the developer's views, which nothing he did asked for;
//   - the proof is read again after the slow check: an input that came in meanwhile is seen, so the terminal is never
//     closed over it;
//   - a terminal where a human typed is the developer's (EndTyped), and the service gives it back.
func endVerdict(p endProbe) (outcome string, reason string) {
	if !p.NoHumanInput() && !p.HumanTyped() {
		return EndNever, ""
	}
	if reason := p.Busy(); reason != "" {
		if reason == BusyNoReader && p.NoHumanInput() {
			return EndNever, reason
		}
		if reason == BusyNoTranscript || reason == BusyNoReader {
			return EndUnproved, reason
		}
		return EndLater, reason
	}
	if p.NoHumanInput() {
		return EndClosed, ""
	}
	if p.HumanTyped() {
		return EndTyped, ""
	}
	return EndNever, ""
}
