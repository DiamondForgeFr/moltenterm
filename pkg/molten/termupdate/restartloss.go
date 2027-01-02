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
	lossRunKey      = "run:"
	lossSubagentKey = "subagent:"
	lossCommandKey  = "command:"
	lossServiceKey  = "service:"
	lossDraftKey    = "draft"
	lossOptionKey   = "option:"
	lossUnknownKey  = "unknownoptions:"
	lossUnreadKey   = "unreadoptions"
)

// restartLoss is one sentence of the question and the keys of what it tells.
type restartLoss struct {
	keys    []string
	text    *uimsg.Text
	english string
}

// lossWords words the options lost for what starts the agent again: the restart of a running agent, or the command that
// resumes one whose terminal closed or that no longer runs (resumeoptions.go).
type lossWords struct {
	resume bool
	// it does not repeat the options; than: what the agent did until then.
	it   string
	than string
	once string
	read string
}

var restartWords = lossWords{it: "The restart", than: "now", once: "restarted", read: "cannot read"}
var resumeWords = lossWords{resume: true, it: "The resume command", than: "before", once: "resumed", read: "could not read"}

func (w lossWords) pick(restart *uimsg.Text, resume *uimsg.Text) *uimsg.Text {
	if w.resume {
		return resume
	}
	return restart
}

// startFlags reads the options the agent of process pid was started with.
func startFlags(blockId string, agent string, pid int32, readArgs func(pid int32) (string, []string), integration func(blockId string) (molten.AgentIntegrationReport, bool)) agentlaunch.StartFlags {
	if pid <= 0 {
		return agentlaunch.StartFlags{Unread: true}
	}
	exe, args := readArgs(pid)
	launched := false
	if integration != nil {
		report, ok := integration(blockId)
		launched = ok && report.Agent == agent && report.Integrated()
	}
	return agentlaunch.ReadStartFlags(agent, exe, args, launched)
}

// optionLosses is what the restart of st's agent loses of the options it was started with. repeated: the arguments that the
// new command line carries itself.
func (u *Updater) optionLosses(blockId string, st shellState, repeated []string) []restartLoss {
	flags := startFlags(blockId, st.agent.Agent, st.agent.Pid, u.env.ReadArgs, u.env.Integration)
	return flagLosses(st.adapter.Name(), flags.Without(repeated), restartWords)
}

func flagLosses(name string, flags agentlaunch.StartFlags, w lossWords) []restartLoss {
	if flags.Unread {
		return []restartLoss{{
			keys: []string{lossUnreadKey},
			text: w.pick(uimsg.Make("termupdate.restart.optionsunread", "agent", name), uimsg.Make("termupdate.resume.optionsunread", "agent", name)),
			english: fmt.Sprintf("MoltenTerm %s which options %s was started with. %s does not repeat them: %s may then do more than %s.",
				w.read, name, w.it, name, w.than),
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
		loss.text = w.pick(uimsg.Make("termupdate.restart.onlylimitsmore", "agent", name, "options", list, "count", more),
			uimsg.Make("termupdate.resume.onlylimitsmore", "agent", name, "options", list, "count", more))
		loss.english = fmt.Sprintf("%s does not repeat %s, nor other options that MoltenTerm does not know (%s): %s may then do more than %s.", w.it, list, more, name, w.than)
	case allLimit && last > 0:
		first := strings.Join(flags.Names[:last], ", ")
		loss.text = w.pick(uimsg.Make("termupdate.restart.onlylimits", "agent", name, "options", first, "last", flags.Names[last]),
			uimsg.Make("termupdate.resume.onlylimits", "agent", name, "options", first, "last", flags.Names[last]))
		loss.english = fmt.Sprintf("%s does not repeat %s or %s: %s may then do more than %s.", w.it, first, flags.Names[last], name, w.than)
	case allLimit:
		loss.text = w.pick(uimsg.Make("termupdate.restart.onlylimit", "agent", name, "option", list),
			uimsg.Make("termupdate.resume.onlylimit", "agent", name, "option", list))
		loss.english = fmt.Sprintf("%s does not repeat %s: %s may then do more than %s.", w.it, list, name, w.than)
	case flags.Others == 0:
		loss.text = w.pick(uimsg.Make("termupdate.restart.options", "agent", name, "options", list),
			uimsg.Make("termupdate.resume.options", "agent", name, "options", list))
		loss.english = fmt.Sprintf("%s does not repeat the options %s was started with: %s.", w.it, name, list)
	case len(flags.Names) == 0:
		loss.text = w.pick(uimsg.Make("termupdate.restart.optionsunknown", "agent", name, "count", more),
			uimsg.Make("termupdate.resume.optionsunknown", "agent", name, "count", more))
		loss.english = fmt.Sprintf("%s does not repeat the options %s was started with. MoltenTerm does not know them (%s): they may limit what %s may do.", w.it, name, more, name)
	default:
		loss.text = w.pick(uimsg.Make("termupdate.restart.optionsmore", "agent", name, "options", list, "count", more),
			uimsg.Make("termupdate.resume.optionsmore", "agent", name, "options", list, "count", more))
		loss.english = fmt.Sprintf("%s does not repeat the options %s was started with: %s, and others that MoltenTerm does not know (%s), which may limit what %s may do.", w.it, name, list, more, name)
	}
	rtn := []restartLoss{loss}
	if len(flags.Limits) > 0 && !allLimit {
		limits := strings.Join(flags.Limits, ", ")
		rtn = append(rtn, restartLoss{
			text: w.pick(uimsg.Make("termupdate.restart.limits", "agent", name, "options", limits),
				uimsg.Make("termupdate.resume.limits", "agent", name, "options", limits)),
			english: fmt.Sprintf("%s can limit what %s may do: once %s, it may do more than %s.", limits, name, w.once, w.than),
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
	draft := u.holdsTyped(blockId)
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

// workLosses is the work that Update terminal stops with the agent (#3240): its sub-agents, and what it left running in the
// background. Restart with the current settings refuses over it instead (careful). One that ended since is no new loss.
func (u *Updater) workLosses(blockId string, name string) []restartLoss {
	var rtn []restartLoss
	counted := func(key string, n int) (keys []string) {
		for i := range n {
			keys = append(keys, key+strconv.Itoa(i+1))
		}
		return keys
	}
	if run, ok := u.env.AgentRun(blockId); ok && run.Subagents > 0 {
		count := strconv.Itoa(run.Subagents)
		rtn = append(rtn, restartLoss{keys: counted(lossSubagentKey, run.Subagents),
			text:    uimsg.Make("termupdate.update.subagents", "agent", name, "count", count),
			english: fmt.Sprintf("The sub-agents %s has at work (%s) will stop with it.", name, count)})
	}
	if u.env.LeftRunning == nil {
		return rtn
	}
	commands, services := u.env.LeftRunning(blockId)
	if commands > 0 {
		count := strconv.Itoa(commands)
		rtn = append(rtn, restartLoss{keys: counted(lossCommandKey, commands),
			text:    uimsg.Make("termupdate.update.commands", "agent", name, "count", count),
			english: fmt.Sprintf("The commands %s left running in the background (%s) will stop with it.", name, count)})
	}
	if len(services) > 0 {
		count := strconv.Itoa(len(services))
		loss := restartLoss{text: uimsg.Make("termupdate.restart.services", "agent", name, "count", count),
			english: fmt.Sprintf("The services %s left running (%s) will stop with it.", name, count)}
		for _, id := range services {
			loss.keys = append(loss.keys, lossServiceKey+id)
		}
		rtn = append(rtn, loss)
	}
	return rtn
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
