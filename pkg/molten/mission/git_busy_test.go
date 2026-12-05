// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
)

// The fixture of #2844: a project with the shape the v1.0.0 audit measured (a trunk with merges, a release branch, 60
// branches of work, 12 tags whose notes are in the tags and not in the checkout, an origin), built in one `git
// fast-import` with fixed dates so that its commits have the same ids on every run.

var updateBusySnapshot = flag.Bool("update-busy-snapshot", false, "record the busy project's git snapshot in testdata")

const (
	busyFeatures  = 62
	busyTrunkSize = 40
	busyEpoch     = int64(1_700_000_000)
)

type importStream struct {
	buf   bytes.Buffer
	marks int
}

func (s *importStream) data(text string) {
	fmt.Fprintf(&s.buf, "data %d\n%s\n", len(text), text)
}

// commit writes one commit on ref and returns its mark. from is a mark or a ref ("" continues ref), merges are marks.
func (s *importStream) commit(ref string, at int64, subject string, from string, merges []string, files map[string]string, deleted []string) string {
	s.marks++
	mark := fmt.Sprintf(":%d", s.marks)
	fmt.Fprintf(&s.buf, "commit %s\nmark %s\ncommitter t <t@t> %d +0000\n", ref, mark, at)
	s.data(subject)
	if from != "" {
		fmt.Fprintf(&s.buf, "from %s\n", from)
	}
	for _, m := range merges {
		fmt.Fprintf(&s.buf, "merge %s\n", m)
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		fmt.Fprintf(&s.buf, "M 100644 inline %s\n", name)
		s.data(files[name])
	}
	for _, name := range deleted {
		fmt.Fprintf(&s.buf, "D %s\n", name)
	}
	return mark
}

func (s *importStream) lightTag(name string, mark string) {
	fmt.Fprintf(&s.buf, "reset refs/tags/%s\nfrom %s\n\n", name, mark)
}

func (s *importStream) annotatedTag(name string, mark string, at int64) {
	fmt.Fprintf(&s.buf, "tag %s\nfrom %s\ntagger t <t@t> %d +0000\n", name, mark, at)
	s.data("release " + name)
}

type busyRepo struct {
	dir    string
	origin string
}

// busyTags are the 12 tags. at is the trunk commit that holds the tag's notes; side, when it is not 0, puts the tag on the
// second commit of the branch merged at that trunk commit instead of on the trunk (such a tag has no source on the trunk's
// first-parent history until the line map computes one).
var busyTags = []struct {
	name      string
	at        int
	side      int
	annotated bool
}{
	{"v1.0.0", 3, 0, true}, {"v1.1.0-1", 5, 8, false}, {"v1.1.0", 6, 0, false}, {"v1.2.0-1", 12, 16, true},
	{"v1.2.0-2", 14, 0, false}, {"v1.2.0", 14, 0, false}, {"v1.3.0-1", 20, 24, false}, {"v1.3.0", 22, 0, true},
	{"v1.4.0-1", 25, 32, false}, {"v1.4.0", 30, 0, true}, {"v1.5.0-1", 33, 0, false}, {"v1.5.0", 35, 0, true},
}

type busyOptions struct {
	// The branches of work.
	features int
	// The branches an agent tool made without a worktree, each with a commit of its own (the check of #1123 looks at every ref).
	agents bool
}

// makeBusyRepo is the project of the audit: 62 branches of work (the collector shows 60), two agent branches, one orphan
// branch.
func makeBusyRepo(t *testing.T) *busyRepo {
	t.Helper()
	return makeBusyRepoWith(t, busyOptions{features: busyFeatures, agents: true})
}

func makeBusyRepoWith(t *testing.T, options busyOptions) *busyRepo {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	origin := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "develop")
	gitIn(t, origin, "init", "-q", "--bare", "-b", "develop")

	var s importStream
	trunk := make([]string, 0, busyTrunkSize)
	sides := map[int]string{}
	at := func(i int) int64 { return busyEpoch + int64(i)*600 }
	for i := 1; i <= busyTrunkSize; i++ {
		files := map[string]string{fmt.Sprintf("src/f%d.txt", i): fmt.Sprintf("file %d\n", i)}
		var deleted []string
		for _, tag := range busyTags {
			if tag.at == i {
				files["releases/"+tag.name+".md"] = "Notes of " + tag.name + "\n"
			}
			// The notes of the older tags leave the trunk's tree later: the checkout does not hold them, the tags do.
			if tag.at+4 == i && tag.at%2 == 0 {
				deleted = append(deleted, "releases/"+tag.name+".md")
			}
		}
		var merges []string
		if i%8 == 0 {
			// A branch merged into the trunk: two commits of its own, forked three commits back.
			side := fmt.Sprintf("refs/heads/merged-%d", i)
			base := trunk[i-4]
			s.commit(side, at(i)-300, fmt.Sprintf("feat(#%d): side one", i), base, nil, map[string]string{fmt.Sprintf("side/%d-a.txt", i): "a\n"}, nil)
			second := s.commit(side, at(i)-200, fmt.Sprintf("feat(#%d): side two", i), "", nil, map[string]string{fmt.Sprintf("side/%d-b.txt", i): "b\n"}, nil)
			merges = []string{second}
			sides[i] = second
		}
		mark := s.commit("refs/heads/develop", at(i), fmt.Sprintf("feat(#%d): trunk %d", i, i), "", merges, files, deleted)
		trunk = append(trunk, mark)
	}
	// main, the release branch, stands on the trunk's tenth commit.
	fmt.Fprintf(&s.buf, "reset refs/heads/main\nfrom %s\n\n", trunk[9])
	for _, tag := range busyTags {
		mark, when := trunk[tag.at-1], at(tag.at)+30
		if tag.side != 0 {
			mark, when = sides[tag.side], at(tag.side)
		}
		if tag.annotated {
			s.annotatedTag(tag.name, mark, when)
		} else {
			s.lightTag(tag.name, mark)
		}
	}
	// Branches of work forked all along the trunk, some with the date of the one before.
	for i := 1; i <= options.features; i++ {
		kind := "feature"
		if i%9 == 0 {
			kind = "fix"
		}
		ref := fmt.Sprintf("refs/heads/%s/%d-work-%d", kind, i, i)
		from := trunk[(i*7)%busyTrunkSize]
		when := at(busyTrunkSize) + int64(i)*100
		if i%7 == 0 {
			when -= 100
		}
		s.commit(ref, when, fmt.Sprintf("feat(#%d): work %d", i, i), from, nil, map[string]string{fmt.Sprintf("work/%d.txt", i): "w\n"}, nil)
		if i%3 == 0 {
			s.commit(ref, when+10, fmt.Sprintf("fix(#%d): work %d again", i, i), "", nil, map[string]string{fmt.Sprintf("work/%d-b.txt", i): "w\n"}, nil)
		}
	}
	if options.agents {
		s.commit("refs/heads/worktree-agent-aaa111", at(busyTrunkSize)+9000, "feat(#900): agent work", trunk[busyTrunkSize-1], nil, map[string]string{"agent/a.txt": "a\n"}, nil)
		s.commit("refs/heads/worktree-agent-bbb222", at(busyTrunkSize)+9100, "feat(#901): agent work", trunk[busyTrunkSize-2], nil, map[string]string{"agent/b.txt": "b\n"}, nil)
	}
	// A branch with no history in common with the trunk.
	s.commit("refs/heads/gh-pages", at(busyTrunkSize)+9200, "docs: pages", "", nil, map[string]string{"index.html": "<p>pages</p>\n"}, nil)
	fmt.Fprint(&s.buf, "done\n")

	cmd := exec.Command("git", "fast-import", "--quiet", "--done")
	cmd.Dir = dir
	cmd.Env = os.Environ()
	cmd.Stdin = &s.buf
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git fast-import: %v\n%s", err, out)
	}
	for i := 8; i <= busyTrunkSize; i += 8 {
		gitIn(t, dir, "branch", "-q", "-D", fmt.Sprintf("merged-%d", i))
	}
	gitIn(t, dir, "reset", "-q", "--hard", "develop")
	gitIn(t, dir, "remote", "add", "origin", origin)
	gitIn(t, dir, "push", "-q", "origin", "--all")
	gitIn(t, dir, "push", "-q", "origin", "--tags")
	gitIn(t, dir, "remote", "set-head", "origin", "develop")

	return &busyRepo{dir: dir, origin: origin}
}

// gitCalls is a Runner that counts what the collector asks git, by sub-command, on top of another Runner.
type gitCalls struct {
	lock sync.Mutex
	runs [][]string
}

func (c *gitCalls) runner(inner Runner) Runner {
	return func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		c.lock.Lock()
		c.runs = append(c.runs, append([]string{name}, args...))
		c.lock.Unlock()
		return inner(ctx, dir, name, args...)
	}
}

func (c *gitCalls) reset() {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.runs = nil
}

func (c *gitCalls) total() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return len(c.runs)
}

// kinds counts the calls by program and first argument ("git for-each-ref").
func (c *gitCalls) kinds() map[string]int {
	c.lock.Lock()
	defer c.lock.Unlock()
	rtn := map[string]int{}
	for _, run := range c.runs {
		key := run[0]
		if len(run) > 1 {
			key += " " + run[1]
		}
		rtn[key]++
	}
	return rtn
}

// matching are the calls whose words include all of these.
func (c *gitCalls) matching(words ...string) [][]string {
	c.lock.Lock()
	defer c.lock.Unlock()
	var rtn [][]string
	for _, run := range c.runs {
		joined := " " + strings.Join(run, " ") + " "
		all := true
		for _, word := range words {
			if !strings.Contains(joined, " "+word+" ") {
				all = false
				break
			}
		}
		if all {
			rtn = append(rtn, run)
		}
	}
	return rtn
}

func (c *gitCalls) describe() string {
	kinds := c.kinds()
	names := make([]string, 0, len(kinds))
	for name := range kinds {
		names = append(names, name)
	}
	sort.Strings(names)
	var parts []string
	for _, name := range names {
		parts = append(parts, fmt.Sprintf("%s x%d", name, kinds[name]))
	}
	return fmt.Sprintf("%d calls: %s", c.total(), strings.Join(parts, ", "))
}

func busySnapshotPath() string {
	return filepath.Join("testdata", "git_busy_snapshot.json")
}
