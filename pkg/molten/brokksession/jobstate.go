// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"log"
	"time"

	"github.com/wavetermdev/waveterm/pkg/jobcontroller"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// What the job of a terminal says of its agent (#3108, round 4). After a restart of the computer nothing of the run before
// lives: the terminal's job manager is gone, and so is its agent, which no run record and no transcript can say. The job's
// own state does: its job manager is done. The state is only ever read from the job's record; a missing record, a terminal
// with no job and a manager recorded as running that wavesrv has not connected to yet say nothing (JobUnknown), and
// nothing is closed on them.
const (
	JobAlive   = "alive"
	JobOver    = "over"
	JobUnknown = "unknown"
)

// lookTimeout bounds the reconnect of a job that is looked at: its request waits up to 5 s for the job manager, then up to 2 s
// for its route.
const lookTimeout = 15 * time.Second

// jobStateOf reads the job manager's recorded status and whether wavesrv is connected to it: done is over; running and
// connected is alive; running that wavesrv has not reached (it did not reconnect yet, or could not) and any other status is
// not known.
func jobStateOf(status string, conn string) string {
	switch status {
	case jobcontroller.JobManagerStatus_Done:
		return JobOver
	case jobcontroller.JobManagerStatus_Running:
		if conn == jobcontroller.JobConnStatus_Connected {
			return JobAlive
		}
	}
	return JobUnknown
}

// liveJobState is the state of the job of a terminal, read from the store.
func liveJobState(blockId string) string {
	ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil || block == nil || block.JobId == "" {
		return JobUnknown
	}
	job, err := wstore.DBGet[*waveobj.Job](ctx, block.JobId)
	if err != nil || job == nil {
		return JobUnknown
	}
	return jobStateOf(job.JobManagerStatus, jobcontroller.GetJobConnStatus(job.OID))
}

// liveLookAtJob asks wavesrv's job controller to reconnect the job of a terminal, which records the job manager as gone when
// it is: a hidden terminal's job is not looked at by anything else until its pane is shown.
func liveLookAtJob(blockId string) {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:lookatjob", recover())
	}()
	ctx, cancel := context.WithTimeout(context.Background(), lookTimeout)
	defer cancel()
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil || block == nil || block.JobId == "" {
		return
	}
	if err := jobcontroller.ReconnectJob(ctx, block.JobId, nil); err != nil {
		log.Printf("[brokksession] the job of a terminal of the run before was looked at and could not be reconnected: %v\n", err)
	}
}

func (a *answerReader) jobStateOf(blockId string) string {
	if a.job != nil {
		return a.job(blockId)
	}
	return liveJobState(blockId)
}

func (a *answerReader) lookAtJob(blockId string) {
	if a.look != nil {
		a.look(blockId)
		return
	}
	liveLookAtJob(blockId)
}

// firstLook is true the first time it is asked for a terminal: the job is looked at once, never again by the tries that
// follow.
func (a *answerReader) firstLook(blockId string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	if a.looked[blockId] {
		return false
	}
	if a.looked == nil {
		a.looked = map[string]bool{}
	}
	a.looked[blockId] = true
	return true
}

func (a *answerReader) takenUp(blockId string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	return a.taken[blockId]
}

// terminalGone: the terminal is one the run before left clean, whose mark this start took up (no human typed in it, its
// transcript was as it was at the stop), and its job is over: its agent cannot run, so nothing of it is in flight and nothing
// is lost by closing it. Anything else is not known to be gone, and the other proofs decide. A job that is not known yet is
// looked at once.
func (a *answerReader) terminalGone(blockId string) bool {
	if !a.takenUp(blockId) {
		return false
	}
	state := a.jobStateOf(blockId)
	if state == JobUnknown && a.firstLook(blockId) {
		a.lookAtJob(blockId)
		state = a.jobStateOf(blockId)
	}
	return state == JobOver
}
