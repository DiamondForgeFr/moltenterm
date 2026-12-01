// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package reopen

import (
	"context"
	"testing"
)

// #2727: a close that held a private or discreet page is not kept to be opened again: the store marks it Skip and
// Record pushes nothing, so nothing of it is in the closed pages list or comes back with ⌘⇧T.
func TestRecordKeepsNothingOfAPrivatePage(t *testing.T) {
	t.Parallel()
	var restored []string
	store := Store{
		Capture: func(ctx context.Context, req RecordRequest) (Entry, error) {
			if req.BlockId == "private" {
				return Entry{Skip: true}, nil
			}
			return Entry{Target: Target{Kind: req.Kind, WorkspaceId: req.WorkspaceId, TabId: req.TabId, BlockId: req.BlockId, Name: req.BlockId}}, nil
		},
		Restore: func(ctx context.Context, e Entry, req ReopenRequest) (ReopenResult, error) {
			restored = append(restored, e.Target.Name)
			return ReopenResult{}, nil
		},
	}
	stacks := MakeStacks()
	ctx := context.Background()
	for _, b := range []string{"normal-1", "private", "normal-2"} {
		res, err := Record(ctx, store, stacks, RecordRequest{Kind: KindPane, WorkspaceId: "w", TabId: "t", BlockId: b})
		if err != nil {
			t.Fatal(err)
		}
		if b == "private" && res.Id != "" {
			t.Errorf("a private page's close got a record id: %q", res.Id)
		}
		if b != "private" && res.Id == "" {
			t.Errorf("a normal page's close lost its record")
		}
	}
	for _, want := range []string{"normal-2", "normal-1"} {
		res, err := ReopenLast(ctx, store, stacks, ReopenRequest{WorkspaceId: "w", TabId: "t"})
		if err != nil || !res.Reopened {
			t.Fatalf("reopen: %+v %v", res, err)
		}
		if restored[len(restored)-1] != want {
			t.Errorf("reopened %q, want %q", restored[len(restored)-1], want)
		}
	}
	if res, _ := ReopenLast(ctx, store, stacks, ReopenRequest{WorkspaceId: "w", TabId: "t"}); res.Reopened {
		t.Errorf("the private page came back: %+v", res)
	}
	if got := len(stacks.PutAway()); got != 0 {
		t.Errorf("the closed pages list holds %d entries after every close was reopened", got)
	}
}
