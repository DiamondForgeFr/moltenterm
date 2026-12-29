// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

const (
	dataDirName = "prexplain"
	storeName   = "explanations.json"
	// The agent runs in this empty folder of MoltenTerm's own, never in a project's.
	runDirName = "run"
)

func dataDir() string {
	return filepath.Join(wavebase.GetWaveDataDir(), "molten", dataDirName)
}

func liveValidDir(dir string) bool {
	info, err := os.Stat(dir)
	return err == nil && info.IsDir()
}

func liveRunPrint(ctx context.Context, agent string, prompt string) ([]byte, error) {
	dir := filepath.Join(dataDir(), runDirName)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return agentchoice.RunTextOnly(ctx, dir, agent, prompt)
}

func storePath() string {
	return filepath.Join(dataDir(), storeName)
}

func liveLoad() StoreFile {
	data, err := os.ReadFile(storePath())
	if err != nil {
		return StoreFile{}
	}
	var file StoreFile
	if err := json.Unmarshal(data, &file); err != nil {
		return StoreFile{}
	}
	return file
}

func liveSave(file StoreFile) {
	data, err := json.Marshal(file)
	if err == nil {
		err = os.MkdirAll(dataDir(), 0o700)
	}
	if err == nil {
		err = fileutil.AtomicWriteFile(storePath(), data, 0o600)
	}
	if err != nil {
		log.Printf("[prexplain] the explanations could not be saved: %v\n", err)
	}
}

// Scope is the scope of a pull request's events: a window follows the pull request it shows.
func Scope(repo string, number int) string {
	return fmt.Sprintf("%s#%d", repo, number)
}

func livePublish(sig Signal) {
	wps.Broker.Publish(wps.WaveEvent{Event: Event, Scopes: []string{Scope(sig.Repo, sig.Number)}, Data: sig})
}

// Live is wavesrv's service: the user's gh, the project's coding agent in its text-only form, the explanations' own
// setting, the store in MoltenTerm's own data folder.
func Live() *Service {
	return MakeService(Env{
		Gh:        milestones.RunGh,
		ValidDir:  liveValidDir,
		Agent:     milestones.TextOnlyAgent,
		ExplainOn: ExplainOn,
		RunPrint:  liveRunPrint,
		RecordUse: attention.RecordHeadlessUse,
		Publish:   livePublish,
		Load:      liveLoad,
		Save:      liveSave,
	})
}

// route lets in the windows only: a program in a terminal would otherwise make the developer's gh read a forge, or
// spend the developer's subscription on explanations.
func (s *Service) route() localroute.Route {
	return localroute.Route{
		Id:     RouteId,
		Policy: localroute.Policy{Default: localroute.AllowWindow},
		Handler: func(_ context.Context, command string, _ localroute.Caller, data any) (any, error) {
			switch command {
			case GetCommand:
				var req GetRequest
				if err := utilfn.ReUnmarshal(&req, data); err != nil {
					return nil, err
				}
				return s.Get(req), nil
			case AheadCommand:
				var req AheadRequest
				if err := utilfn.ReUnmarshal(&req, data); err != nil {
					return nil, err
				}
				return s.Ahead(req), nil
			}
			return nil, fmt.Errorf("unknown prexplain command %q", command)
		},
	}
}

var startOnce sync.Once

// Start registers the route the Validate window asks; wavesrv calls it once, from Mission Control's start.
func Start() {
	startOnce.Do(func() {
		if _, err := localroute.Register(wshutil.DefaultRouter, Live().route()); err != nil {
			log.Printf("[prexplain] route not started: %v\n", err)
		}
	})
}
