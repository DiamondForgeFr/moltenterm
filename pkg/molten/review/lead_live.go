// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthandoff"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/remote/conncontroller"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The live side of the lead agents (#1779, lead.go): the running agents and the handoffs of wavesrv, and the sessions
// the agents' adapters know how to resume.

func liveLeadEnv(env *RestartEnv) {
	env.FindLead = agenthandoff.FindLead
	env.SendLead = agenthandoff.SendFromApp
	env.LeadSession = liveLeadSession
	env.PreferName = attention.PreferAgentName
}

// liveLeadSession says how a lead that no longer runs is resumed: its CLI's resume on the session MoltenTerm knows for
// sure, else on the CLI's most recent session of the folder (Guessed). The folder is the one the lead's terminal was
// in, when that terminal is still there and the folder is in the project; else the project's.
func liveLeadSession(ctx context.Context, name string, agent string, dir string) (LeadSession, bool) {
	return leadSessionOf(ctx, name, agent, dir, companion.KnownResumeSession)
}

func leadSessionOf(ctx context.Context, name string, agent string, dir string, resumable func(blockId string, agent string) companion.ResumeSession) (LeadSession, bool) {
	adapter := agentcontinuity.Find(agent)
	if adapter == nil || adapter.Capabilities()[agentcontinuity.CapResume].Support == agentcontinuity.SupportUnavailable {
		return LeadSession{}, false
	}
	sess := LeadSession{Agent: agent, AgentName: adapter.Name(), Program: adapter.Executable(), Args: adapter.LastSessionArgs(),
		Folder: dir, Guessed: true}
	// Which options the lead was started with is told only of its own terminal for sure (#3177): the only one that holds its
	// name, in the project, and whose session is the one resumed. The name of an agent that is gone goes to another one,
	// maybe of another project, and a lead resumed once leaves its name on two terminals.
	options := agentlaunch.StartFlags{Unread: true}
	block, only := leadTerminal(ctx, name)
	if block == nil {
		sess.Losses, sess.LossesText = termupdate.ResumeLosses(adapter.Name(), options)
		return sess, true
	}
	inProject := false
	if cwd := filepath.Clean(wavebase.ExpandHomeDirSafe(block.Meta.GetString(waveobj.MetaKey_CmdCwd, ""))); filepath.IsAbs(cwd) && pathInside(cwd, dir) {
		sess.Folder, inProject = cwd, true
	}
	if known := resumable(block.OID, agent); known.Sure {
		if id := companion.SessionIdFromPath(agent, known.Path); id != "" {
			if args, err := adapter.ResumeArgs(id); err == nil {
				sess.Args, sess.Guessed = args, false
			}
		}
	}
	if only && inProject && !sess.Guessed && termupdate.OptionsNoteCurrent(block.OID) {
		// Read again: the note may have been written since the terminal was found.
		if now, err := wstore.DBGet[*waveobj.Block](ctx, block.OID); err == nil && now != nil {
			options = termupdate.NotedOptions(now.Meta, agent)
		}
	}
	sess.Losses, sess.LossesText = termupdate.ResumeLosses(adapter.Name(), options)
	return sess, true
}

// leadTerminal is a local terminal that held the lead's first name (its block meta keeps it), nil when none does. only: no
// other one holds it.
func leadTerminal(ctx context.Context, name string) (found *waveobj.Block, only bool) {
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		return nil, false
	}
	for _, block := range blocks {
		if block.Meta.GetString(molten.AgentFirstNameMetaKey, "") != name || block.Meta.GetString(waveobj.MetaKey_View, "") != "term" {
			continue
		}
		if !conncontroller.IsLocalConnName(block.Meta.GetString(waveobj.MetaKey_Connection, "")) {
			continue
		}
		if found != nil {
			return found, false
		}
		found = block
	}
	return found, found != nil
}
