// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// Source reads the objects the rules look at: the client (its contexts), the workspaces (their bindings and folders)
// and the blocks (their start accounts). Production reads wstore; the tests give maps.
type Source struct {
	ClientMeta func(ctx context.Context) (waveobj.MetaMapType, error)
	Workspace  func(ctx context.Context, id string) (*waveobj.Workspace, error)
	Workspaces func(ctx context.Context) ([]*waveobj.Workspace, error)
	Tab        func(ctx context.Context, id string) (*waveobj.Tab, error)
	Block      func(ctx context.Context, id string) (*waveobj.Block, error)
}

// StoreSource reads wavesrv's database.
func StoreSource() Source {
	return Source{
		ClientMeta: func(ctx context.Context) (waveobj.MetaMapType, error) {
			client, err := wstore.DBGetSingleton[*waveobj.Client](ctx)
			if err != nil || client == nil {
				return nil, fmt.Errorf("reading the client: %v", err)
			}
			return client.Meta, nil
		},
		Workspace: func(ctx context.Context, id string) (*waveobj.Workspace, error) {
			return wstore.DBGet[*waveobj.Workspace](ctx, id)
		},
		Workspaces: func(ctx context.Context) ([]*waveobj.Workspace, error) {
			return wstore.DBGetAllObjsByType[*waveobj.Workspace](ctx, waveobj.OType_Workspace)
		},
		Tab: func(ctx context.Context, id string) (*waveobj.Tab, error) {
			return wstore.DBGet[*waveobj.Tab](ctx, id)
		},
		Block: func(ctx context.Context, id string) (*waveobj.Block, error) {
			return wstore.DBGet[*waveobj.Block](ctx, id)
		},
	}
}

// Writer changes the objects the accounts bind to. wcore provides the contexts' (their lock and their transaction).
type Writer struct {
	// UpdateWorkspaceMeta merges meta into a workspace's (a nil value deletes the key) and tells the windows.
	UpdateWorkspaceMeta func(ctx context.Context, workspaceId string, meta waveobj.MetaMapType) error
	// UpdateBlockMeta does the same for a block.
	UpdateBlockMeta func(ctx context.Context, blockId string, meta waveobj.MetaMapType) error
	// ApplyContexts runs a change on the contexts under their lock and writes the list (wcore.ApplyContexts).
	ApplyContexts func(ctx context.Context, change contexts.Change) (contexts.State, error)
}

// StoreWriter writes wavesrv's database, then tells the windows with the update event wcore.SendWaveObjUpdate sends
// (wcore imports this package's callers, so it cannot be imported here). The contexts are wcore's to write: it sets
// ApplyContexts.
func StoreWriter() Writer {
	update := func(otype string) func(ctx context.Context, id string, meta waveobj.MetaMapType) error {
		return func(ctx context.Context, id string, meta waveobj.MetaMapType) error {
			oref := waveobj.MakeORef(otype, id)
			if err := wstore.UpdateObjectMeta(ctx, oref, meta, false); err != nil {
				return err
			}
			PublishUpdate(ctx, oref)
			return nil
		}
	}
	return Writer{UpdateWorkspaceMeta: update(waveobj.OType_Workspace), UpdateBlockMeta: update(waveobj.OType_Block)}
}

// PublishUpdate sends the windows an object's current state, as wcore.SendWaveObjUpdate does.
func PublishUpdate(ctx context.Context, oref waveobj.ORef) {
	obj, err := wstore.DBGetORef(ctx, oref)
	if err != nil || obj == nil {
		log.Printf("molten: agent accounts: no update sent for %s: %v\n", oref, err)
		return
	}
	wps.Broker.Publish(wps.WaveEvent{
		Event:  wps.Event_WaveObjUpdate,
		Scopes: []string{oref.String()},
		Data: waveobj.WaveObjUpdate{
			UpdateType: waveobj.UpdateType_Update,
			OType:      obj.GetOType(),
			OID:        waveobj.GetOID(obj),
			Obj:        obj,
		},
	})
}

const readTimeout = 5 * time.Second

func withReadTimeout(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, readTimeout)
}
