// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package linewatch

import (
	"context"
	"os"
	"path/filepath"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

var startOnce sync.Once

// Start runs the watch with Mission Control (mission.UseStarter).
func Start() {
	startOnce.Do(func() {
		w := MakeWatcher(liveEnv())
		go func() {
			defer func() {
				panichandler.PanicHandler("molten:linewatch", recover())
			}()
			w.Run(context.Background(), Every)
		}()
	})
}

func liveEnv() Env {
	return Env{
		Projects:      liveProjects,
		Carrier:       func(dir string) Carrier { return &release.Env{Dir: dir} },
		Notify:        attention.PublishNotification,
		ResolveExcept: attention.ResolveNotificationsExcept,
		Resolve:       attention.ResolveNotification,
		GoldCommit:    release.InstalledGoldCommit,
	}
}

// liveProjects are the folders the workspaces are linked to that declare a pipeline: a project without one has no release
// line to look at.
func liveProjects(ctx context.Context) ([]Project, error) {
	links, err := mission.WorkspaceLinks(ctx)
	if err != nil {
		return nil, err
	}
	var projects []Project
	for _, link := range links {
		if info, err := os.Stat(filepath.Join(link.Dir, molten.ProjectPipelineFile)); err != nil || !info.Mode().IsRegular() {
			continue
		}
		projects = append(projects, Project{Dir: link.Dir, WorkspaceId: link.WorkspaceId})
	}
	return projects, nil
}
