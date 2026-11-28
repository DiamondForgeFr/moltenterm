// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// Agent first names (FR-CONT-014, DS-CONT-028): each block with an agent record holds a name from the allocator
// (pkg/molten/agentnames) for as long as the record lives. The block's last name is kept in its meta, wavesrv's store
// and never the project's files, so a durable terminal's agent that outlives a restart gets it back when it is free.

const agentNamesTimeout = 5 * time.Second

// rememberAgentName writes the block's current name in its meta. It reads the name again rather than taking it as an
// argument: two runs named in a row then never leave the older name behind.
func rememberAgentName(a *agentStates, blockId string) {
	defer func() {
		panichandler.PanicHandler("molten:rememberAgentName", recover())
	}()
	name := a.names.Held(blockId)
	if name == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), agentNamesTimeout)
	defer cancel()
	oref := waveobj.MakeORef(waveobj.OType_Block, blockId)
	meta := waveobj.MetaMapType{molten.AgentFirstNameMetaKey: name, molten.AgentFirstNameAtMetaKey: time.Now().UnixMilli()}
	if err := wstore.UpdateObjectMeta(ctx, oref, meta, false); err != nil {
		return
	}
	publishObjectUpdate(ctx, oref)
}

// loadAgentNames offers each terminal its last name before any agent is seen in it (ensureNames). Two terminals that
// remember the same name leave it to the one that held it last (#2626).
func loadAgentNames(a *agentStates) {
	defer func() {
		panichandler.PanicHandler("molten:loadAgentNames", recover())
	}()
	ctx, cancel := context.WithTimeout(context.Background(), agentNamesTimeout)
	defer cancel()
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		log.Printf("molten: reading the agents' first names: %v\n", err)
		return
	}
	for _, block := range blocks {
		if name := block.Meta.GetString(molten.AgentFirstNameMetaKey, ""); name != "" {
			a.names.PreferAt(block.OID, name, int64(block.Meta.GetFloat(molten.AgentFirstNameAtMetaKey, 0)))
		}
	}
}

// tellAgentRenamed tells the developer, once, that an agent got a new first name because another terminal kept the
// one its terminal remembered: a name is never changed silently (#2626).
func tellAgentRenamed(blockId string, old string, name string) {
	defer func() {
		panichandler.PanicHandler("molten:tellAgentRenamed", recover())
	}()
	ctx, cancel := context.WithTimeout(context.Background(), agentNamesTimeout)
	defer cancel()
	err := PublishNotification(ctx, molten.NotificationInput{
		Source:      "agent",
		Title:       name + " has a new first name",
		TitleText:   uimsg.Make("agentName.renamedTitle", "name", name),
		Message:     fmt.Sprintf("Its terminal remembered %s, but another terminal held that name more recently and keeps it. This agent is now %s.", old, name),
		MessageText: uimsg.Make("agentName.renamed", "old", old, "name", name),
		Kind:        "info",
		BlockId:     blockId,
	})
	if err != nil {
		log.Printf("molten: telling an agent's new first name: %v\n", err)
	}
}

// PreferAgentName offers a terminal a first name for the agent it is about to run: a lead agent resumed on its session
// takes its name back when it is free (#1779).
func PreferAgentName(blockId string, name string) {
	defaultAgentStates.names.Prefer(blockId, name)
}

// AgentRunByFirstName finds the active agent holding a first name, case-insensitively (handing work to an agent by
// name, #595).
func AgentRunByFirstName(name string) (molten.AgentRunInfo, bool) {
	blockId, ok := defaultAgentStates.names.Owner(name)
	if !ok {
		return molten.AgentRunInfo{}, false
	}
	return defaultAgentStates.runOf(blockId)
}
