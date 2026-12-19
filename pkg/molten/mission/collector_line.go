// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
)

// The open release line in the snapshot (FR-REL-010): the Project panel reads it from the collector like the rest of the
// project, and makes no git or GitHub call of its own. A project that holds no rc branch of the line's naming pays one
// local git read; one that does has its line read again when the branches it holds moved, or after lineReadEvery, since the
// carry pull requests it reads change on GitHub without moving a ref.

const lineReadEvery = time.Minute

// lineMemo is what the project's line was read from and when, so that a refresh that finds the same refs a moment later
// keeps the answer.
type lineMemo struct {
	key   string
	at    time.Time
	facts *release.LineFacts
}

// lineRefs reads the rc branches origin held at the last fetch and the trunk's, as one text that names the refs and where
// they point: it is what a line was read from. Empty when the project holds no rc branch of its naming, a line being then
// out of the question.
func (c *Collector) lineRefs(ctx context.Context, dir string, trunk string) string {
	pattern := molten.RcBranchPattern(dir)
	if !strings.Contains(pattern, "{version}") {
		pattern = molten.DefaultRcBranchPattern
	}
	prefix, _, _ := strings.Cut(pattern, "{")
	if prefix == "" || strings.ContainsAny(prefix, "*?[\\") {
		return ""
	}
	// A pattern with no wildcard only matches a whole ref or a leading folder: the rc branches are the ones that start with
	// the prefix.
	out, err := c.run(ctx, dir, "git", "for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes/origin/"+prefix+"*")
	rc := strings.TrimSpace(string(out))
	if err != nil || rc == "" {
		return ""
	}
	if trunk == "" {
		return rc
	}
	out, _ = c.run(ctx, dir, "git", "for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes/origin/"+trunk)
	return rc + "\n" + strings.TrimSpace(string(out))
}

func (c *Collector) lineMemoOf(dir string) lineMemo {
	c.lock.Lock()
	defer c.lock.Unlock()
	if state := c.projects[dir]; state != nil {
		return state.line
	}
	return lineMemo{}
}

// refreshLine reads the open release line for a snapshot that was just refreshed and keeps it with the project: nil when
// none is open. A read that fails keeps the line the last one found, since an offline refresh is no news of a line closed.
func (c *Collector) refreshLine(ctx context.Context, dir string, snap Snapshot) *release.LineFacts {
	trunk := ""
	if snap.Git != nil {
		trunk = snap.Git.Trunk
	}
	key := c.lineRefs(ctx, dir, trunk)
	prev := c.lineMemoOf(dir)
	if key == "" {
		c.keepLine(dir, lineMemo{})
		return nil
	}
	if prev.key == key && prev.facts != nil && c.now().Sub(prev.at) < lineReadEvery {
		return prev.facts
	}
	env := &release.Env{Dir: dir, Run: release.Runner(c.run)}
	facts, err := env.LineFacts(ctx)
	if err != nil {
		facts = prev.facts
	}
	c.keepLine(dir, lineMemo{key: key, at: c.now(), facts: facts})
	return facts
}

func (c *Collector) keepLine(dir string, memo lineMemo) {
	c.lock.Lock()
	defer c.lock.Unlock()
	state := c.projects[dir]
	if state == nil {
		return
	}
	state.line = memo
	state.snap.Line = memo.facts
}
