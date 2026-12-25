// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"path/filepath"
	"sync"
	"testing"
)

type ciEmitted struct {
	lock sync.Mutex
	recs []CiRunRecord
}

func (e *ciEmitted) add(rec CiRunRecord) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.recs = append(e.recs, rec)
}

func (e *ciEmitted) first() CiRunRecord {
	e.lock.Lock()
	defer e.lock.Unlock()
	return e.recs[0]
}

// #3099: the lanes change the run's jobs in place under the progress lock, while the record a change returned, the one
// emitted and the one the run was started with are read outside it. None of them may share the jobs with the progress: under
// -race the reads below race with the writer otherwise, and without it the records read change after the fact.
func TestCiRunProgressRecordsShareNoJobs(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	emitted := &ciEmitted{}
	c := MakeCi(filepath.Join(dir, "ci"), nil, nil, emitted.add)
	given := CiRunRecord{Id: "run-3099", Dir: dir, Status: CiStateRunning, Jobs: []CiJobRecord{
		{Name: "lint", Status: CiStateQueued},
		{Name: "test", Status: CiStateQueued},
	}}
	progress := makeCiRunProgress(c, given)
	const rounds = 200
	first := progress.setJob("test", func(j *CiJobRecord) { j.StartedAt = -1 })

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 1; i <= rounds; i++ {
			progress.setJob("lint", func(j *CiJobRecord) { j.StartedAt = int64(i) })
		}
	}()
	var seen int64
	for i := 1; i <= rounds; i++ {
		rec := progress.setJob("test", func(j *CiJobRecord) { j.StartedAt = int64(i) })
		seen += jobRecordOf(rec, "lint").StartedAt
		seen += jobRecordOf(emitted.first(), "lint").StartedAt
		seen += given.Jobs[0].StartedAt
	}
	wg.Wait()
	if seen < 0 {
		t.Fatalf("a read lint job started before the run: %d", seen)
	}

	if lint := given.Jobs[0]; lint.StartedAt != 0 || lint.Status != CiStateQueued {
		t.Fatalf("the record the run started with changed with the progress: %+v", lint)
	}
	if lint, test := jobRecordOf(first, "lint"), jobRecordOf(first, "test"); lint.StartedAt != 0 || test.StartedAt != -1 {
		t.Fatalf("a returned record changed after its change: lint %+v, test %+v", lint, test)
	}
	if lint, test := jobRecordOf(emitted.first(), "lint"), jobRecordOf(emitted.first(), "test"); lint.StartedAt != 0 || test.StartedAt != -1 {
		t.Fatalf("an emitted record changed after its change: lint %+v, test %+v", lint, test)
	}
	if lint, test := progress.job("lint"), progress.job("test"); lint.StartedAt != rounds || test.StartedAt != rounds {
		t.Fatalf("the progress lost a change: lint %+v, test %+v", lint, test)
	}
	stored, err := c.readRecord(dir, given.Id)
	if err != nil {
		t.Fatalf("reading the written record: %v", err)
	}
	if jobRecordOf(stored, "lint").StartedAt != rounds || jobRecordOf(stored, "test").StartedAt != rounds {
		t.Fatalf("the written record is not the last change: %+v", stored.Jobs)
	}
}
