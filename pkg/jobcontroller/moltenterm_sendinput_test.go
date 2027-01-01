// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobcontroller

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// A reading of an agent's prompt waits for a key that may have left, and forgets one that did not (#3197).
func TestSendInputSaysWhetherTheInputMayHaveLeft(t *testing.T) {
	initOutputPathStores(t)
	savedClient, savedRouter := wps.Broker.GetClient(), wshutil.DefaultRouter
	wshutil.DefaultRouter = wshutil.NewWshRouter()
	t.Cleanup(func() {
		wps.Broker.SetClient(savedClient)
		wshutil.DefaultRouter = savedRouter
	})
	ctx := context.Background()
	const jobId = "job-3197"
	input := wshrpc.CommandJobInputData{JobId: jobId, InputData64: "Bw=="}
	if err := SendInput(ctx, input); err == nil || termupdate.IsInputUnsure(err) {
		t.Errorf("no such job: %v", err)
	}
	if err := wstore.DBInsert(ctx, &waveobj.Job{OID: jobId}); err != nil {
		t.Fatal(err)
	}
	if err := SendInput(ctx, input); err == nil || termupdate.IsInputUnsure(err) {
		t.Errorf("a job that is not connected: %v", err)
	}
	SetJobConnStatus(jobId, JobConnStatus_Connected)
	t.Cleanup(func() { SetJobConnStatus(jobId, JobConnStatus_Disconnected) })
	if err := SendInput(ctx, input); !termupdate.IsInputUnsure(err) {
		t.Errorf("a job that does not answer: %v", err)
	}
}
