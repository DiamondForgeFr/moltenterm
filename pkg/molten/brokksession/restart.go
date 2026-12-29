// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"log"
	"os"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// What a restart does with the terminals of his that the run before left (#3108). The talk is kept in memory, so a
// session of an earlier run is never used again; its agent still runs, though, and each restart would leave two more of them
// (one per kind) for ever. They end like any session left, by the proof that nothing a human wrote is in the terminal.
// The input watch forgets what it saw at a restart, so the proof is carried over: as wavesrv stops in order it refuses every
// input (attention.SealTerminalInput) and writes CleanMetaKey on each terminal of his in which no human had typed; no
// input can reach a terminal while wavesrv is down, so the next start takes the proof up again from that key (and removes
// it: the key says nothing of the run that follows). After a crash the key is absent: what is left stays, and is given
// back to the developer as an ordinary terminal, so that it never stays out of his sight.
//
// The hook's report of his agent's transcript is forgotten at a restart too, and discovery cannot tell the sessions of
// several terminals that share one folder (his), so the mark carries the transcript as well, with how it stood at the stop.
// The next start trusts a mark only if it could remove it (a mark that stays could be taken up again by a later start, for a
// terminal that changed since) and only while that file is as it was at the stop: a terminal that changed after the stop is
// given back to the developer, never closed.

const (
	// sealWait bounds the wait for the inputs being delivered at the stop; past it, nothing is marked clean.
	sealWait = 2 * time.Second
	// stopWriteTimeout bounds the writes of the clean marks, so that a slow store never holds the stop.
	stopWriteTimeout = 3 * time.Second
	// sweepWait bounds the wait for the input watch to run, before the terminals of the run before are looked at.
	sweepWait = time.Minute
	sweepPoll = 200 * time.Millisecond
)

// cleanMark is the value of CleanMetaKey: when the stop wrote it, and the transcript of the agent of the terminal as the hook
// reported it, with its size and last change then. Path is empty when the transcript was not known at the stop.
type cleanMark struct {
	At    int64
	Agent string
	Path  string
	Size  int64
	Mtime int64
}

func (m cleanMark) meta() map[string]any {
	rtn := map[string]any{"at": m.At}
	if m.Path != "" {
		rtn["agent"], rtn["path"], rtn["size"], rtn["mtime"] = m.Agent, m.Path, m.Size, m.Mtime
	}
	return rtn
}

// cleanMarkOf reads the mark of a terminal; false when it has none, or one written some other way (a bare true says nothing
// of when, and never counts).
func cleanMarkOf(meta waveobj.MetaMapType) (cleanMark, bool) {
	raw, ok := meta[CleanMetaKey].(map[string]any)
	if !ok {
		return cleanMark{}, false
	}
	number := func(key string) int64 {
		switch v := raw[key].(type) {
		case float64:
			return int64(v)
		case int64:
			return v
		case int:
			return int64(v)
		}
		return 0
	}
	text := func(key string) string {
		v, _ := raw[key].(string)
		return v
	}
	mark := cleanMark{At: number("at"), Agent: text("agent"), Path: text("path"), Size: number("size"), Mtime: number("mtime")}
	if mark.At <= 0 || (mark.Path != "" && mark.Agent == "") {
		return cleanMark{}, false
	}
	return mark, true
}

// transcriptStamp is how the transcript of a terminal's agent stands: the file and its size and last change.
type transcriptStamp struct {
	Agent string
	Path  string
	Size  int64
	Mtime int64
}

// liveTranscriptStamp reads the transcript the companion links to a terminal; the zero stamp when none is known.
func liveTranscriptStamp(blockId string) transcriptStamp {
	agent, path, ok := companion.LinkedSession(blockId)
	if !ok || path == "" {
		return transcriptStamp{}
	}
	return statTranscript(agent, path)
}

func statTranscript(agent string, path string) transcriptStamp {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return transcriptStamp{}
	}
	return transcriptStamp{Agent: agent, Path: path, Size: info.Size(), Mtime: info.ModTime().UnixMilli()}
}

// transcriptUnchanged: the file of a mark is there and is as it was at the stop. A mark with no transcript has nothing to
// compare.
func transcriptUnchanged(mark cleanMark) bool {
	if mark.Path == "" {
		return true
	}
	now := statTranscript(mark.Agent, mark.Path)
	return now.Path != "" && now.Size == mark.Size && now.Mtime == mark.Mtime && mark.Mtime <= mark.At
}

// MarkCleanAtStop is wavesrv's, as it stops in order: input is refused from now on, and each terminal of his in which no
// human typed carries the mark that lets the next start close it. Without the seal nothing is marked: an input that came
// in after the proof was read would make the mark false.
func MarkCleanAtStop() {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:markclean", recover())
	}()
	if !attention.SealTerminalInput(sealWait) {
		log.Printf("[brokksession] input could not be sealed at the stop: none of his terminals is marked clean\n")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), stopWriteTimeout)
	defer cancel()
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		log.Printf("[brokksession] his terminals could not be listed at the stop: %v\n", err)
		return
	}
	markClean(blocks, termupdate.NoHumanInput, liveTranscriptStamp, time.Now, func(blockId string, mark cleanMark) error {
		return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), waveobj.MetaMapType{CleanMetaKey: mark.meta()}, false)
	})
}

// markClean writes the mark on each terminal of his where no human typed, with the stop time and the transcript of its agent
// as it stands, and returns the ones it marked.
func markClean(blocks []*waveobj.Block, noHumanInput func(blockId string, openedAt int64) bool, stampOf func(blockId string) transcriptStamp, now func() time.Time, mark func(blockId string, mark cleanMark) error) []string {
	var marked []string
	for _, block := range blocks {
		if block == nil || !molten.IsOwnSession(block.Meta) {
			continue
		}
		if !noHumanInput(block.OID, int64(block.Meta.GetFloat(StartedMetaKey, 0))) {
			continue
		}
		stamp := stampOf(block.OID)
		written := cleanMark{At: now().UnixMilli(), Agent: stamp.Agent, Path: stamp.Path, Size: stamp.Size, Mtime: stamp.Mtime}
		if err := mark(block.OID, written); err != nil {
			log.Printf("[brokksession] a terminal of his could not be marked clean: %v\n", err)
			continue
		}
		marked = append(marked, block.OID)
	}
	return marked
}

// earlierRun is what the start found of the terminals of the run before: every terminal of his, the ones whose mark was
// taken up, whose proof the input watch carries over, and the transcripts of those, which nothing else links to them now
// (the hook's report is forgotten at a restart).
type earlierRun struct {
	blocks      []*waveobj.Block
	clean       map[string]bool
	transcripts map[string]carriedTranscript
}

// carriedTranscript is the transcript of the agent of a terminal as the stop of the run before knew it.
type carriedTranscript struct {
	agent string
	path  string
}

// earlierHooks is what taking up the run before reaches: the input watch, the store that removes a mark, and the file of a
// mark.
type earlierHooks struct {
	carryProof func(blockIds []string)
	unmark     func(blockId string) error
	unchanged  func(mark cleanMark) bool
}

// readEarlierRun carries the proof of the terminals marked clean into the input watch and removes their mark. It runs before
// wavesrv takes any input.
func readEarlierRun() earlierRun {
	ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
	defer cancel()
	blocks, err := wstore.DBGetAllObjsByType[*waveobj.Block](ctx, waveobj.OType_Block)
	if err != nil {
		log.Printf("[brokksession] his terminals of the run before could not be listed: %v\n", err)
		return earlierRun{clean: map[string]bool{}, transcripts: map[string]carriedTranscript{}}
	}
	return takeUpEarlierRun(blocks, earlierHooks{
		carryProof: termupdate.CarryNoHumanInput,
		unmark: func(blockId string) error {
			return wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), waveobj.MetaMapType{CleanMetaKey: nil}, false)
		},
		unchanged: transcriptUnchanged,
	})
}

// takeUpEarlierRun hands the terminals marked clean to the input watch and removes their mark: the mark says nothing of the
// run that follows, and a terminal that is typed into later must not look clean at the next stop for it. A terminal is taken up
// only when its mark was removed (one that stays could be read again by a later start, for a terminal a human typed in since),
// when it is a mark of the stop with a time, and when its transcript is as it was at that stop; any other is left out, and the
// sweep gives it back to the developer. A transcript that two marks name is carried for neither: it cannot be told whose it is.
func takeUpEarlierRun(blocks []*waveobj.Block, hooks earlierHooks) earlierRun {
	run := earlierRun{clean: map[string]bool{}, transcripts: map[string]carriedTranscript{}}
	type taken struct {
		blockId string
		mark    cleanMark
	}
	var takenUp []taken
	named := map[string]int{}
	for _, block := range blocks {
		if block == nil || !molten.IsOwnSession(block.Meta) {
			continue
		}
		run.blocks = append(run.blocks, block)
		if _, has := block.Meta[CleanMetaKey]; !has {
			continue
		}
		if err := hooks.unmark(block.OID); err != nil {
			log.Printf("[brokksession] the clean mark of a terminal could not be removed, so it is not trusted: %v\n", err)
			continue
		}
		mark, ok := cleanMarkOf(block.Meta)
		if !ok {
			continue
		}
		if !hooks.unchanged(mark) {
			log.Printf("[brokksession] the transcript of a terminal changed since the stop: it is given back, not closed\n")
			continue
		}
		takenUp = append(takenUp, taken{blockId: block.OID, mark: mark})
		if mark.Path != "" {
			named[mark.Path]++
		}
	}
	var ids []string
	for _, t := range takenUp {
		run.clean[t.blockId] = true
		ids = append(ids, t.blockId)
		if t.mark.Path != "" && named[t.mark.Path] == 1 {
			run.transcripts[t.blockId] = carriedTranscript{agent: t.mark.Agent, path: t.mark.Path}
		}
	}
	hooks.carryProof(ids)
	return run
}

// sweep looks once at the terminals of the run before: each is retired (no message reaches it again), then a clean one ends
// like a session left (closed once its agent is at rest and nothing of it is in flight, never while a request of it waits),
// and any other is given back to the developer as an ordinary terminal. It waits for the input watch to run (running),
// which the proof needs, and for the job controller to listen for the closing of blocks (jobsListen): a terminal closed
// before has no one to end its job, whose processes would run on with no terminal. Neither is waited for by a fixed time:
// each is read again at each poll, up to sweepWait, and nothing is looked at, retired or closed before both hold.
func (s *Service) sweep(run earlierRun, running func() bool, jobsListen func() bool) {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:sweep", recover())
	}()
	if len(run.blocks) == 0 {
		return
	}
	for waited := time.Duration(0); !(running() && jobsListen()); waited += sweepPoll {
		if waited >= sweepWait {
			log.Printf("[brokksession] the terminals of the run before were not looked at: the input watch or the job controller was not up after %s\n", sweepWait)
			return
		}
		if !s.env.Sleep(s.ctx, sweepPoll) {
			return
		}
	}
	for _, block := range run.blocks {
		if s.ctx.Err() != nil {
			return
		}
		s.sweepOne(block, run.clean[block.OID])
	}
}

func (s *Service) sweepOne(block *waveobj.Block, clean bool) {
	ctx, cancel := context.WithTimeout(s.ctx, findTimeout)
	defer cancel()
	if s.env.FindBlock == nil {
		return
	}
	found, ok, err := s.env.FindBlock(ctx, block.OID)
	if err != nil || !ok {
		return
	}
	kind := kindOfBlock(block.Meta)
	if !block.Meta.GetBool(RetiredMetaKey, false) && s.env.Retire != nil {
		if err := s.env.Retire(ctx, block.OID); err != nil {
			log.Printf("[brokksession] a terminal of the run before could not be retired: %v\n", err)
			return
		}
	}
	if clean {
		s.endFound(ctx, kind, found)
		return
	}
	if s.env.Release == nil {
		return
	}
	if err := s.env.Release(ctx, found); err != nil {
		log.Printf("[brokksession] a terminal of the run before could not be given back: %v\n", err)
	}
}
