// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// What restarting an agent loses (#3041), asked before anything is typed or stopped. The restart types the agent and its
// session only, so the options it was started with are gone, and one of them may be what limits it: every restart asks, Update
// terminal's and the Sessions view's included. The line is never built again from the running process: its arguments can
// hold a prompt, a key or a name nobody checked, and they would go through a shell.
//
// The answer covers what the question told and nothing else. The question carries a key for each thing lost, the answer
// sends them back, and a restart that would lose one more asks again: a service started meanwhile, a text typed since, or
// another run of the agent.

const (
	lossRunKey     = "run:"
	lossServiceKey = "service:"
	lossDraftKey   = "draft"
	lossOptionKey  = "option:"
	lossUnknownKey = "unknownoptions:"
	lossUnreadKey  = "unreadoptions"
)

// restartLoss is one sentence of the question and the keys of what it tells.
type restartLoss struct {
	keys    []string
	text    *uimsg.Text
	english string
}

// optionLosses is what the restart of st's agent loses of the options it was started with. repeated: the arguments that the
// new command line carries itself.
func (u *Updater) optionLosses(blockId string, st shellState, repeated []string) []restartLoss {
	exe, args := u.env.ReadArgs(st.agent.Pid)
	launched := false
	if u.env.Integration != nil {
		report, ok := u.env.Integration(blockId)
		launched = ok && report.Agent == st.agent.Agent && report.Integrated()
	}
	flags := agentlaunch.ReadStartFlags(st.agent.Agent, exe, args, launched).Without(repeated)
	name := st.adapter.Name()
	if flags.Unread {
		return []restartLoss{{
			keys:    []string{lossUnreadKey},
			text:    uimsg.Make("termupdate.restart.optionsunread", "agent", name),
			english: fmt.Sprintf("MoltenTerm cannot read which options %s was started with. The restart does not repeat them: %s may then do more than now.", name, name),
		}}
	}
	if !flags.Lost() {
		return nil
	}
	loss := restartLoss{}
	for _, option := range flags.Names {
		loss.keys = append(loss.keys, lossOptionKey+option)
	}
	list, more := strings.Join(flags.Names, ", "), strconv.Itoa(flags.Others)
	if flags.Others > 0 {
		loss.keys = append(loss.keys, lossUnknownKey+more)
	}
	// Every option told can limit the agent: one sentence names them, and says what comes of it.
	allLimit := len(flags.Names) > 0 && slices.Equal(flags.Limits, flags.Names)
	last := len(flags.Names) - 1
	switch {
	case allLimit && flags.Others > 0:
		loss.text = uimsg.Make("termupdate.restart.onlylimitsmore", "agent", name, "options", list, "count", more)
		loss.english = fmt.Sprintf("The restart does not repeat %s, nor other options that MoltenTerm does not know (%s): %s may then do more than now.", list, more, name)
	case allLimit && last > 0:
		first := strings.Join(flags.Names[:last], ", ")
		loss.text = uimsg.Make("termupdate.restart.onlylimits", "agent", name, "options", first, "last", flags.Names[last])
		loss.english = fmt.Sprintf("The restart does not repeat %s or %s: %s may then do more than now.", first, flags.Names[last], name)
	case allLimit:
		loss.text = uimsg.Make("termupdate.restart.onlylimit", "agent", name, "option", list)
		loss.english = fmt.Sprintf("The restart does not repeat %s: %s may then do more than now.", list, name)
	case flags.Others == 0:
		loss.text = uimsg.Make("termupdate.restart.options", "agent", name, "options", list)
		loss.english = fmt.Sprintf("The restart does not repeat the options %s was started with: %s.", name, list)
	case len(flags.Names) == 0:
		loss.text = uimsg.Make("termupdate.restart.optionsunknown", "agent", name, "count", more)
		loss.english = fmt.Sprintf("The restart does not repeat the options %s was started with. MoltenTerm does not know them (%s): they may limit what %s may do.", name, more, name)
	default:
		loss.text = uimsg.Make("termupdate.restart.optionsmore", "agent", name, "options", list, "count", more)
		loss.english = fmt.Sprintf("The restart does not repeat the options %s was started with: %s, and others that MoltenTerm does not know (%s), which may limit what %s may do.", name, list, more, name)
	}
	rtn := []restartLoss{loss}
	if len(flags.Limits) > 0 && !allLimit {
		limits := strings.Join(flags.Limits, ", ")
		rtn = append(rtn, restartLoss{
			text:    uimsg.Make("termupdate.restart.limits", "agent", name, "options", limits),
			english: fmt.Sprintf("%s can limit what %s may do: once restarted, it may do more than now.", limits, name),
		})
	}
	// The question never reads as the whole of what the restart changes: a variable set before the command, or a program
	// that runs the agent in a sandbox, is not repeated either and is in none of its arguments.
	return append(rtn, restartLoss{
		text:    uimsg.Make("termupdate.restart.optionsonly"),
		english: "Only its options are checked, not its environment or a sandbox around it.",
	})
}

// leftLosses is what a careful restart stops or clears: the services the agent left running, and a text that may be in its
// prompt.
func (u *Updater) leftLosses(blockId string, name string, services []string) []restartLoss {
	loss := restartLoss{}
	for _, id := range services {
		loss.keys = append(loss.keys, lossServiceKey+id)
	}
	draft := u.holdsDraft(blockId)
	if draft {
		loss.keys = append(loss.keys, lossDraftKey)
	}
	count := strconv.Itoa(len(services))
	switch {
	case len(services) > 0 && draft:
		loss.english = fmt.Sprintf("The services %s left running (%s) will stop with it, and an unsent message in its terminal will be cleared.", name, count)
		loss.text = uimsg.Make("termupdate.restart.servicesdraft", "agent", name, "count", count)
	case len(services) > 0:
		loss.english = fmt.Sprintf("The services %s left running (%s) will stop with it.", name, count)
		loss.text = uimsg.Make("termupdate.restart.services", "agent", name, "count", count)
	case draft:
		loss.english = fmt.Sprintf("An unsent message in %s will be cleared.", name)
		loss.text = uimsg.Make("termupdate.input.draft", "agent", name)
	default:
		return nil
	}
	return []restartLoss{loss}
}

// askLosses is the question to ask before the restart, nil when nothing is lost or when the developer agreed to all of it.
// The keys name the run too: an answer about another run of the agent answers nothing.
func askLosses(agent molten.AgentProcess, name string, losses []restartLoss, accepted []string) *Outcome {
	if len(losses) == 0 {
		return nil
	}
	rtn := &Outcome{Status: StatusNeedConfirm, Agent: agent.Agent, AgentName: name,
		Losses: []string{fmt.Sprintf("%s%d:%d", lossRunKey, agent.Pid, agent.StartMs)}}
	var english []string
	for _, loss := range losses {
		rtn.Losses = append(rtn.Losses, loss.keys...)
		rtn.MessageText = thenText(rtn.MessageText, loss.text)
		english = append(english, loss.english)
	}
	rtn.Message = strings.Join(english, " ")
	if !slices.ContainsFunc(rtn.Losses, func(key string) bool { return !slices.Contains(accepted, key) }) {
		return nil
	}
	return rtn
}

func thenText(first *uimsg.Text, then *uimsg.Text) *uimsg.Text {
	if first == nil {
		return then
	}
	return uimsg.Make("termupdate.restart.both").With("first", first).With("then", then)
}
