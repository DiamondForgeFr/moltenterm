// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
)

// #2986 (FR-MC-055): a heavy run names its project, and a lane of a branch that has an open pull request says it finishes
// work, so that the developer's priorities can order it.

func TestALanesPlaceNamesItsProjectAndWhetherItFinishesWork(t *testing.T) {
	t.Parallel()
	_, places := placesOf(1, 3)
	dir := t.TempDir()
	var lock sync.Mutex
	var asked []string
	c := MakeCi(filepath.Join(t.TempDir(), "ci"), nil, nil, nil)
	c.UseSlots(places)
	c.UseFinishing(func(project string, branch string) bool {
		lock.Lock()
		defer lock.Unlock()
		asked = append(asked, project+"|"+branch)
		return branch == "feature/7-queue"
	})

	finishing := c.openLaneSlots(context.Background(), CiRunRecord{Dir: dir, Branch: "feature/7-queue"}, slotAsk{})
	if finishing.holder.Dir != filepath.Clean(dir) || !finishing.holder.Finishing || finishing.holder.Ticket != 7 {
		t.Fatalf("a branch with an open pull request: %+v", finishing.holder)
	}
	fresh := c.openLaneSlots(context.Background(), CiRunRecord{Dir: dir, Branch: "feature/8-other"}, slotAsk{})
	if fresh.holder.Finishing || fresh.holder.Dir != filepath.Clean(dir) {
		t.Fatalf("a branch with none: %+v", fresh.holder)
	}
	detached := c.openLaneSlots(context.Background(), CiRunRecord{Dir: dir, Branch: "0123456789abcdef0123456789abcdef01234567"}, slotAsk{})
	if detached.holder.Finishing || detached.holder.Branch != "" {
		t.Fatalf("a commit is no branch, and no pull request: %+v", detached.holder)
	}
	lock.Lock()
	defer lock.Unlock()
	if len(asked) != 2 {
		t.Fatalf("asked %v: a commit asks nothing", asked)
	}
}

func TestALaneFinishesNothingWhenNobodyTellsWhichRunsDo(t *testing.T) {
	t.Parallel()
	_, places := placesOf(1, 3)
	c := MakeCi(filepath.Join(t.TempDir(), "ci"), nil, nil, nil)
	c.UseSlots(places)
	lane := c.openLaneSlots(context.Background(), CiRunRecord{Dir: t.TempDir(), Branch: "feature/7-queue"}, slotAsk{})
	if lane.holder.Finishing {
		t.Fatalf("%+v", lane.holder)
	}
}

func TestAProjectIsItsMainCheckoutWhateverWorktreeASessionRunsIn(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := ProjectDirOf(dir); got != filepath.Clean(dir) {
		t.Fatalf("a folder that is no repository is itself: %q", got)
	}
	if got := ProjectDirOf(dir + string(filepath.Separator)); got != filepath.Clean(dir) {
		t.Fatalf("and is clean: %q", got)
	}
}

func TestABuildsPlaceNamesItsProject(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	r, dir, _ := makeVerifyFixture(t, gatedCheck(gates))
	broker, _ := withPlaces(r, 1)
	rec := trustAndStart(t, r, dir, "gold")
	completionPoll(t, func() bool { return isReady(gates, "check") })
	work := broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].Kind != "build" || work.Holders[0].Dir == "" || work.Holders[0].Dir != ProjectDirOf(rec.Dir) {
		t.Fatalf("the build says which project it builds: %+v", work.Holders)
	}
	letGo(t, gates, "check")
	if built := waitRun(t, r, dir, rec.Id); built.State != RunStateSuccess {
		t.Fatalf("the build: %+v", built)
	}
}
