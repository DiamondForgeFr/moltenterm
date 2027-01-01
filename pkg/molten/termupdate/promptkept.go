// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"log"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// What holds an agent's prompt outlives wavesrv (#3197): a graphical editor stays open through a restart, and so do the keys
// an agent that stalled has not read. Both are kept in the terminal's job. Nothing else is, and no text ever.

// keptPrompt: times are Unix milliseconds. Agent and AgentAt name the process the rest is about.
type keptPrompt struct {
	Agent    int32 `json:"agent,omitempty"`
	AgentAt  int64 `json:"agentat,omitempty"`
	Editor   int32 `json:"editor,omitempty"`
	EditorAt int64 `json:"editorat,omitempty"`
	// Keys: the late keys (lateKeys); KeysAt, when the last one was pressed; ReadAt, when the agent was seen to read them.
	Keys   int   `json:"keys,omitempty"`
	KeysAt int64 `json:"keysat,omitempty"`
	ReadAt int64 `json:"readat,omitempty"`
}

// meta is what the job's meta takes: nothing at all once nothing holds the prompt.
func (k keptPrompt) meta() waveobj.MetaMapType {
	if k == (keptPrompt{}) {
		return waveobj.MetaMapType{PromptMetaKey: nil}
	}
	return waveobj.MetaMapType{PromptMetaKey: k}
}

func keptPromptOf(job *waveobj.Job) keptPrompt {
	var kept keptPrompt
	if job == nil || job.Meta[PromptMetaKey] == nil || utilfn.ReUnmarshal(&kept, job.Meta[PromptMetaKey]) != nil {
		return keptPrompt{}
	}
	return kept
}

func (p *promptPane) toKeep() keptPrompt {
	var kept keptPrompt
	agent := p.editor.agent
	if p.editor.process.pid != 0 {
		kept.Editor, kept.EditorAt = p.editor.process.pid, p.editor.process.startMs
	} else {
		agent = p.late.agent
	}
	if p.late.count > 0 && sameAgent(agent, p.late.agent) {
		kept.Keys, kept.KeysAt, kept.ReadAt = p.late.count, p.late.pressedAt, p.late.readAt
	}
	if kept != (keptPrompt{}) {
		kept.Agent, kept.AgentAt = agent.Pid, agent.StartMs
	}
	return kept
}

func (d *promptDesk) changed(blockId string) (keptPrompt, bool) {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	kept := p.toKeep()
	return kept, kept != p.kept
}

func (d *promptDesk) wasKept(blockId string, kept keptPrompt) {
	d.lock.Lock()
	defer d.lock.Unlock()
	d.paneLocked(blockId).kept = kept
}

func (d *promptDesk) isLoaded(blockId string) bool {
	d.lock.Lock()
	defer d.lock.Unlock()
	return d.paneLocked(blockId).loaded
}

// load takes what an earlier wavesrv kept, once. It returns the editor that was open then.
func (d *promptDesk) load(blockId string, kept keptPrompt) promptEditor {
	d.lock.Lock()
	defer d.lock.Unlock()
	p := d.paneLocked(blockId)
	if p.loaded {
		return promptEditor{}
	}
	p.loaded, p.kept = true, kept
	agent := molten.AgentProcess{Pid: kept.Agent, StartMs: kept.AgentAt}
	if kept.Editor != 0 {
		p.editor = promptEditor{agent: agent, process: helperProcess{pid: kept.Editor, startMs: kept.EditorAt}}
	}
	if kept.Keys > 0 {
		p.late = lateKeys{agent: agent, count: kept.Keys, pressedAt: kept.KeysAt, since: max(kept.KeysAt, kept.ReadAt), readAt: kept.ReadAt}
	}
	return p.editor
}

func (u *Updater) loadPrompt(blockId string, job *waveobj.Job) {
	if editor := u.prompts.load(blockId, keptPromptOf(job)); editor.process.pid != 0 {
		u.watchEditor(blockId, editor)
	}
}

// loadPromptOf is loadPrompt for a caller that did not read the terminal's job.
func (u *Updater) loadPromptOf(blockId string) {
	if u.prompts.isLoaded(blockId) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	if _, job, err := u.env.LoadJob(ctx, blockId); err == nil {
		u.loadPrompt(blockId, job)
	}
}

// keepPrompt writes what changed since the last time. A reading that went well changes nothing.
func (u *Updater) keepPrompt(blockId string) {
	if u.env.KeepPrompt == nil {
		return
	}
	u.prompts.keeping.Lock()
	defer u.prompts.keeping.Unlock()
	kept, changed := u.prompts.changed(blockId)
	if !changed {
		return
	}
	if err := u.env.KeepPrompt(blockId, kept); err != nil {
		log.Printf("molten: recording what holds the prompt of block %s: %v\n", blockId, err)
		return
	}
	u.prompts.wasKept(blockId, kept)
}

// watchEditor notes when the editor ends: the agent then reads the keys that waited behind it.
func (u *Updater) watchEditor(blockId string, editor promptEditor) {
	if u.env.WhenEnded == nil {
		return
	}
	u.env.WhenEnded(editor.process.pid, func() { u.editorEnded(blockId, editor) })
}

func (u *Updater) editorEnded(blockId string, editor promptEditor) {
	u.prompts.editorEnded(blockId, editor, u.env.Now().UnixMilli())
	u.keepPrompt(blockId)
}
