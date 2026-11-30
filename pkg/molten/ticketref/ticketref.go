// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package ticketref is the one place that maps a branch, or a pull request, to its ticket (#2700). MoltenTerm works
// without SaaSFoundry, so a branch named feat/12-x or 12-x is ticket 12 wherever MoltenTerm reads it: Reviews, the
// companion, the restart and resume briefs, the security fix and the cleanup.
//
// A pull request's ticket is, in order: its first closing issue (GitHub's closingIssuesReferences), then its head branch
// read with the project's naming (.saasfoundry.json workflow.branchNaming) when it declares one, then the default
// naming. frontend/moltenterm-shell/ticket-ref.ts is the same resolver for the renderer; both read the cases of
// testdata/branches.json, so they cannot drift apart.
package ticketref

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

const (
	// FromClosing: the ticket is an issue the pull request closes.
	FromClosing = "closing"
	// FromBranch: the ticket was read from the branch name.
	FromBranch = "branch"
)

// DefaultBranchPattern is the naming used when the project declares none, and after the declared ones: <type>/<N>-…,
// <type>/<N> or <N>-…, <type> being a conventional commit type or a usual branch kind. Another prefix
// (deps/2024-x, dependabot/…, worktree-agent-…) names no ticket. Must match DefaultBranchPattern in ticket-ref.ts.
const DefaultBranchPattern = `^(?:(?i:feature|feat|fix|bugfix|hotfix|chore|docs|doc|refactor|perf|test|tests|style|ci|build|revert|task|issue|story)/)?(\d{1,9})(?:[-_]|$)`

var defaultBranchRe = regexp.MustCompile(DefaultBranchPattern)

var namingFieldRe = regexp.MustCompile(`\\\{([A-Za-z]+)\\\}`)

// Resolver reads tickets with one project's naming. The zero value and nil read with the default naming only.
type Resolver struct {
	res []*regexp.Regexp
}

// MakeResolver compiles a project's branchNaming patterns (feature/{N}-{description}); the patterns without {N} name no
// ticket and are left out. The default naming comes after them.
func MakeResolver(naming map[string]string) *Resolver {
	keys := make([]string, 0, len(naming))
	for key := range naming {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	r := &Resolver{}
	for _, key := range keys {
		pattern := naming[key]
		if !strings.Contains(pattern, "{N}") {
			continue
		}
		expr := namingFieldRe.ReplaceAllStringFunc(regexp.QuoteMeta(pattern), func(field string) string {
			switch field {
			case `\{N\}`:
				return `(\d{1,9})`
			case `\{description\}`:
				return `.*`
			}
			return `[^/]*`
		})
		if re, err := regexp.Compile("^" + expr + "$"); err == nil {
			r.res = append(r.res, re)
		}
	}
	r.res = append(r.res, defaultBranchRe)
	return r
}

// Default reads with the default naming only.
func Default() *Resolver {
	return defaultResolver
}

var defaultResolver = &Resolver{res: []*regexp.Regexp{defaultBranchRe}}

// Branch is the ticket a branch names, 0 when it names none.
func (r *Resolver) Branch(branch string) int {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return 0
	}
	res := defaultResolver.res
	if r != nil && len(r.res) > 0 {
		res = r.res
	}
	for _, re := range res {
		m := re.FindStringSubmatch(branch)
		if len(m) < 2 {
			continue
		}
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			return n
		}
	}
	return 0
}

// Ticket is a pull request's ticket and where it was read: its first closing issue, else its head branch. 0 and "" when
// neither names one.
func (r *Resolver) Ticket(closing []int, branch string) (int, string) {
	if n := Closing(closing); n > 0 {
		return n, FromClosing
	}
	if n := r.Branch(branch); n > 0 {
		return n, FromBranch
	}
	return 0, ""
}

// Closing is the first issue a pull request closes, 0 when it closes none.
func Closing(closing []int) int {
	for _, n := range closing {
		if n > 0 {
			return n
		}
	}
	return 0
}

// ReadBranchNaming reads workflow.branchNaming of the project's .saasfoundry.json; nil without one.
func ReadBranchNaming(dir string) map[string]string {
	var sf struct {
		Workflow struct {
			BranchNaming map[string]string `json:"branchNaming"`
		} `json:"workflow"`
	}
	if dir == "" {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(dir, molten.ProjectSaaSFoundryFile))
	if err != nil || json.Unmarshal(data, &sf) != nil {
		return nil
	}
	return sf.Workflow.BranchNaming
}

type cachedResolver struct {
	modTime time.Time
	size    int64
	exists  bool
	r       *Resolver
}

var (
	cacheLock sync.Mutex
	cache     = map[string]cachedResolver{}
)

const maxCachedProjects = 256

// For is the resolver of the project in dir. It is kept per folder while its .saasfoundry.json does not change, so a
// caller that reads tickets often (the companion's refresh) pays a stat, not a parse.
func For(dir string) *Resolver {
	if dir == "" {
		return defaultResolver
	}
	dir = filepath.Clean(dir)
	info, err := os.Stat(filepath.Join(dir, molten.ProjectSaaSFoundryFile))
	exists := err == nil && info.Mode().IsRegular()
	if r, ok := cached(dir, info, exists); ok {
		return r
	}
	r := defaultResolver
	if naming := ReadBranchNaming(dir); exists && len(naming) > 0 {
		r = MakeResolver(naming)
	}
	entry := cachedResolver{exists: exists, r: r}
	if exists {
		entry.modTime, entry.size = info.ModTime(), info.Size()
	}
	store(dir, entry)
	return r
}

func cached(dir string, info os.FileInfo, exists bool) (*Resolver, bool) {
	cacheLock.Lock()
	defer cacheLock.Unlock()
	entry, ok := cache[dir]
	if !ok || entry.exists != exists {
		return nil, false
	}
	if exists && (!entry.modTime.Equal(info.ModTime()) || entry.size != info.Size()) {
		return nil, false
	}
	return entry.r, true
}

func store(dir string, entry cachedResolver) {
	cacheLock.Lock()
	defer cacheLock.Unlock()
	if len(cache) >= maxCachedProjects {
		cache = map[string]cachedResolver{}
	}
	cache[dir] = entry
}

// OfBranch is the ticket a branch names in the project in dir, 0 when it names none.
func OfBranch(dir string, branch string) int {
	return For(dir).Branch(branch)
}

// OfPr is a pull request's ticket in the project in dir, and where it was read (FromClosing, FromBranch, "").
func OfPr(dir string, closing []int, branch string) (int, string) {
	return For(dir).Ticket(closing, branch)
}
