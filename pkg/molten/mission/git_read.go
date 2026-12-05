// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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

// The collector's read of a project's git (#2844). One listing of every ref answers what a read used to ask git one name
// at a time (does this branch exist, what does it point at, which one is checked out, which tags there are). Everything
// else a read asks git is kept by the commits the answer depends on: a read after a change runs the calls of what
// changed, and a read after none runs three, the ones that look at the repository itself: the ref listing, the
// worktrees and the remote. A commit is never rewritten, so an answer kept by its commits cannot go stale.

const refListingFormat = "--format=%(refname)%09%(objectname)%09%(*objectname)%09%(objecttype)%09%(committerdate:iso-strict)%09%(committerdate:unix)%09%(creatordate:iso-strict)%09%(creatordate:unix)%09%(HEAD)%09%(symref)"

const (
	refHeadsPrefix   = "refs/heads/"
	refOriginPrefix  = "refs/remotes/origin/"
	refTagsPrefix    = "refs/tags/"
	refOriginHead    = "refs/remotes/origin/HEAD"
	refKindCommit    = "commit"
	listedFieldCount = 10
	// The commit dates asked in one git call.
	datesPerCall = 100
)

var tagNotesSafe = regexp.MustCompile(`^[A-Za-z0-9._+-]+$`)

type listedRef struct {
	name string
	sha  string
	// For an annotated tag, the commit it points at.
	peeled     string
	kind       string
	commitDate string
	commitAt   int64
	createDate string
	createdAt  int64
	symref     string
}

// refListing is what `git for-each-ref` says of the branches, the remote branches and the tags, read once per read.
type refListing struct {
	byName map[string]*listedRef
	// The local branches, newest commit first, then by name: the order `for-each-ref --sort=-committerdate` gives.
	heads []*listedRef
	// The tags, newest first, then by name (--sort=-creatordate).
	tags []*listedRef
	// The checked-out branch; empty when HEAD is detached or has no commit yet.
	current string
	// digest names every ref and what it points at; originDigest only the refs of origin.
	digest       string
	originDigest string
}

func parseUnixTime(text string) int64 {
	at, _ := strconv.ParseInt(strings.TrimSpace(text), 10, 64)
	return at
}

func parseRefListing(out string) *refListing {
	listing := &refListing{byName: map[string]*listedRef{}}
	all, origin := sha256.New(), sha256.New()
	for _, line := range strings.Split(out, "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) < listedFieldCount || !strings.HasPrefix(parts[0], "refs/") {
			continue
		}
		ref := &listedRef{
			name: parts[0], sha: parts[1], peeled: parts[2], kind: parts[3],
			commitDate: parts[4], commitAt: parseUnixTime(parts[5]),
			createDate: parts[6], createdAt: parseUnixTime(parts[7]),
			symref: parts[9],
		}
		listing.byName[ref.name] = ref
		fact := ref.name + "\x00" + ref.sha + "\x00" + ref.symref + "\n"
		all.Write([]byte(fact))
		switch {
		case strings.HasPrefix(ref.name, refHeadsPrefix):
			listing.heads = append(listing.heads, ref)
			if parts[8] == "*" {
				listing.current = strings.TrimPrefix(ref.name, refHeadsPrefix)
			}
		case strings.HasPrefix(ref.name, refOriginPrefix):
			origin.Write([]byte(fact))
		case strings.HasPrefix(ref.name, refTagsPrefix):
			listing.tags = append(listing.tags, ref)
		}
	}
	sort.SliceStable(listing.heads, func(i, j int) bool {
		a, b := listing.heads[i], listing.heads[j]
		if a.commitAt != b.commitAt {
			return a.commitAt > b.commitAt
		}
		return a.name < b.name
	})
	sort.SliceStable(listing.tags, func(i, j int) bool {
		a, b := listing.tags[i], listing.tags[j]
		if a.createdAt != b.createdAt {
			return a.createdAt > b.createdAt
		}
		return a.name < b.name
	})
	listing.digest = hex.EncodeToString(all.Sum(nil))
	listing.originDigest = hex.EncodeToString(origin.Sum(nil))
	return listing
}

// commit is the listed ref of this full name when it points at a commit.
func (l *refListing) commit(name string) *listedRef {
	ref := l.byName[name]
	if ref == nil || ref.kind != refKindCommit {
		return nil
	}
	return ref
}

// tagsOf are the tags whose name starts with the project's tag prefix, as the listing sorts them.
func (l *refListing) tagsOf(prefix string) []*listedRef {
	var rtn []*listedRef
	for _, ref := range l.tags {
		if strings.HasPrefix(ref.name, refTagsPrefix+prefix) {
			rtn = append(rtn, ref)
		}
	}
	return rtn
}

// memoTable keeps answers by a key made of the shas they depend on. A read marks what it uses and sweeps the rest at its
// end, so the table never holds more than the last read needed.
type memoTable[V any] struct {
	entries map[string]V
	used    map[string]struct{}
}

func makeMemoTable[V any]() memoTable[V] {
	return memoTable[V]{entries: map[string]V{}, used: map[string]struct{}{}}
}

func (t *memoTable[V]) get(key string) (V, bool) {
	value, ok := t.entries[key]
	if ok {
		t.used[key] = struct{}{}
	}
	return value, ok
}

func (t *memoTable[V]) put(key string, value V) {
	t.entries[key] = value
	t.used[key] = struct{}{}
}

func (t *memoTable[V]) sweep() {
	for key := range t.entries {
		if _, ok := t.used[key]; !ok {
			delete(t.entries, key)
		}
	}
	t.used = map[string]struct{}{}
}

type queryAnswer struct {
	out string
	ok  bool
}

// gitMemo is a project's git answers kept from one read to the next (the collector holds one per project).
type gitMemo struct {
	// One read at a time uses the tables.
	lock sync.Mutex
	// A commit's committer date, by its sha.
	dates memoTable[string]
	// The merge base of the trunk and a branch ("" when they have none), by both shas.
	forks memoTable[string]
	// The commits of a branch that no long-lived branch holds, by the branch and what the long-lived branches are.
	branchLogs memoTable[[]Commit]
	// A trunk's first-parent history, and the merges read from it, by its sha.
	trunkLogs memoTable[[]Commit]
	merges    memoTable[[]Merge]
	// A tag's notes read from its tree, by the tag's object and the path.
	notes memoTable[string]
	// The trunk commit a tag contains, by the trunk's sha, the tag's sha and how many commits were read.
	sources memoTable[string]
	// What the release branch lacks of the trunk, and what the trunk holds since the last public release.
	aheads memoTable[[]Commit]
	sinces memoTable[[]Commit]
	// Whether an agent's branch holds a commit of its own, by the branch and every ref.
	owns memoTable[bool]
	// origin/HEAD when it is not in the listing, by the refs of origin.
	originHeads memoTable[queryAnswer]
}

func makeGitMemo() *gitMemo {
	return &gitMemo{
		dates:       makeMemoTable[string](),
		forks:       makeMemoTable[string](),
		branchLogs:  makeMemoTable[[]Commit](),
		trunkLogs:   makeMemoTable[[]Commit](),
		merges:      makeMemoTable[[]Merge](),
		notes:       makeMemoTable[string](),
		sources:     makeMemoTable[string](),
		aheads:      makeMemoTable[[]Commit](),
		sinces:      makeMemoTable[[]Commit](),
		owns:        makeMemoTable[bool](),
		originHeads: makeMemoTable[queryAnswer](),
	}
}

func (m *gitMemo) sweep() {
	m.dates.sweep()
	m.forks.sweep()
	m.branchLogs.sweep()
	m.trunkLogs.sweep()
	m.merges.sweep()
	m.notes.sweep()
	m.sources.sweep()
	m.aheads.sweep()
	m.sinces.sweep()
	m.owns.sweep()
	m.originHeads.sweep()
}

// gitRead is one read of a project's git: the refs listed once, the answers kept in the project's memo.
type gitRead struct {
	*gitReader
	memo *gitMemo
	refs *refListing
}

func memoKey(parts ...string) string {
	return strings.Join(parts, "\x00")
}

// linesOf are the lines of a git call's output, none when it failed.
func linesOf(out string, err error) []string {
	if err != nil || out == "" {
		return nil
	}
	return strings.Split(out, "\n")
}

// keepable: an answer is kept only when the read was not cut short, a cancelled git call answers nothing true.
func (g *gitRead) keepable() bool {
	return g.ctx.Err() == nil
}

func (g *gitRead) listRefs() error {
	out, err := g.out("for-each-ref", refListingFormat, "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		// The error callers have always had for a folder that is not a repository.
		if _, gitErr := g.out("rev-parse", "--git-dir"); gitErr != nil {
			return gitErr
		}
		return err
	}
	g.refs = parseRefListing(out)
	return nil
}

// refOf is the remote branch when there is one: the panels show what is shared, local work shows as branches.
func (g *gitRead) refOf(name string) *listedRef {
	if name == "" {
		return nil
	}
	if ref := g.refs.commit(refOriginPrefix + name); ref != nil {
		return ref
	}
	return g.refs.commit(refHeadsPrefix + name)
}

func (g *gitRead) originHead() (string, bool) {
	if ref := g.refs.byName[refOriginHead]; ref != nil && ref.symref != "" {
		return strings.TrimPrefix(ref.symref, "refs/remotes/"), true
	}
	key := g.refs.originDigest
	if answer, ok := g.memo.originHeads.get(key); ok {
		return answer.out, answer.ok
	}
	out, err := g.out("symbolic-ref", "--quiet", "--short", refOriginHead)
	answer := queryAnswer{out: strings.TrimSpace(out), ok: err == nil}
	if g.keepable() {
		g.memo.originHeads.put(key, answer)
	}
	return answer.out, answer.ok
}

// answerFromRefs answers the three questions branch detection asks of git, from the listing; handled is false for any
// other question.
func (g *gitRead) answerFromRefs(args []string) (out string, ok bool, handled bool) {
	switch {
	case len(args) == 4 && args[0] == "rev-parse" && args[1] == "--verify" && args[2] == "--quiet" && strings.HasSuffix(args[3], "^{commit}"):
		name := strings.TrimSuffix(args[3], "^{commit}")
		if !strings.HasPrefix(name, refHeadsPrefix) && !strings.HasPrefix(name, "refs/remotes/") && !strings.HasPrefix(name, refTagsPrefix) {
			return "", false, false
		}
		ref := g.refs.byName[name]
		if ref == nil {
			return "", false, true
		}
		if ref.kind != refKindCommit {
			return "", false, false
		}
		return ref.sha, true, true
	case len(args) == 4 && args[0] == "symbolic-ref" && args[1] == "--quiet" && args[2] == "--short" && args[3] == refOriginHead:
		out, ok := g.originHead()
		return out, ok, true
	case len(args) == 4 && args[0] == "symbolic-ref" && args[1] == "--quiet" && args[2] == "--short" && args[3] == "HEAD":
		if g.refs.current == "" {
			return "", false, false
		}
		return g.refs.current, true, true
	}
	return "", false, false
}

func (g *gitRead) query() molten.GitQuery {
	return func(args ...string) (string, bool) {
		if out, ok, handled := g.answerFromRefs(args); handled {
			return out, ok
		}
		out, err := g.out(args...)
		return strings.TrimSpace(out), err == nil
	}
}

// resolveBranches names the trunk and the release branch the panels read, and where each name came from (#2556): the
// declared ones when this clone has them, else what git gives (origin's default branch, the usual names, the branch
// checked out). A project without SaaSFoundry or settings is read from git alone.
func (g *gitRead) resolveBranches(snap *GitSnapshot) {
	q := g.query()
	resolved := molten.ResolveBranchesWith(g.dir, q)
	snap.Trunk, snap.TrunkFrom = resolved.Trunk, resolved.TrunkFrom
	if g.refOf(snap.Trunk) == nil {
		snap.Trunk, snap.TrunkFrom = molten.DetectTrunk(q)
	}
	snap.Release, snap.ReleaseFrom = resolved.Release, resolved.ReleaseFrom
	if g.refOf(snap.Release) == nil {
		snap.Release, snap.ReleaseFrom = molten.DetectRelease(q, snap.Trunk)
	}
	if snap.Release == "" {
		snap.Release, snap.ReleaseFrom = snap.Trunk, snap.TrunkFrom
	}
}

// commitDates are the committer dates of these commits, in one git call for the ones not kept yet.
func (g *gitRead) commitDates(shas []string) map[string]string {
	dates := map[string]string{}
	var missing []string
	for _, sha := range shas {
		if _, seen := dates[sha]; seen || sha == "" {
			continue
		}
		if date, ok := g.memo.dates.get(sha); ok {
			dates[sha] = date
			continue
		}
		dates[sha] = ""
		missing = append(missing, sha)
	}
	for start := 0; start < len(missing); start += datesPerCall {
		chunk := missing[start:min(start+datesPerCall, len(missing))]
		out, err := g.out(append([]string{"log", "--no-walk=unsorted", "--format=%H%x09%cI"}, chunk...)...)
		if err == nil {
			for _, line := range strings.Split(out, "\n") {
				if sha, date, ok := strings.Cut(line, "\t"); ok && date != "" {
					g.keepDate(dates, sha, date)
				}
			}
			continue
		}
		// One unknown commit fails the whole call: ask for each, as before, so the others keep their date.
		for _, sha := range chunk {
			if date, err := g.out("show", "-s", "--format=%cI", sha); err == nil && date != "" {
				g.keepDate(dates, sha, date)
			}
		}
	}
	return dates
}

func (g *gitRead) keepDate(dates map[string]string, sha string, date string) {
	if _, wanted := dates[sha]; !wanted {
		return
	}
	dates[sha] = date
	g.memo.dates.put(sha, date)
}

func (g *gitRead) trunkBranch(name string, ref *listedRef) Branch {
	return Branch{Name: name, Sha: ref.sha, Date: ref.commitDate, Commits: g.trunkHistory(ref)}
}

func (g *gitRead) trunkHistory(ref *listedRef) []Commit {
	if commits, ok := g.memo.trunkLogs.get(ref.sha); ok {
		return commits
	}
	out, err := g.out("log", "--first-parent", historyFormat, "-n", strconv.Itoa(trunkLogLimit), ref.name)
	commits := parseHistory(linesOf(out, err))
	if err == nil && g.keepable() {
		g.memo.trunkLogs.put(ref.sha, commits)
	}
	return commits
}

type noteRead struct {
	tag      int
	internal bool
	key      string
	spec     string
}

// notesPaths is where a tag's notes are in the checkout (full) and in the tag's tree (rel); ok is false for a tag name
// that must not become a path, or a path that leaves the project.
func (g *gitRead) notesPaths(tag string, internal bool) (full string, rel string, ok bool) {
	if !tagNotesSafe.MatchString(tag) {
		return "", "", false
	}
	path := strings.ReplaceAll(g.notes, "{tag}", tag)
	if internal {
		ext := filepath.Ext(path)
		path = strings.TrimSuffix(path, ext) + ".internal" + ext
	}
	full = filepath.Join(g.dir, path)
	if !strings.HasPrefix(full, filepath.Clean(g.dir)+string(filepath.Separator)) {
		return "", "", false
	}
	rel, err := filepath.Rel(g.dir, full)
	if err != nil {
		return "", "", false
	}
	return full, filepath.ToSlash(rel), true
}

func setNotes(tag *Tag, internal bool, text string) {
	if internal {
		tag.NotesInternal = text
		return
	}
	tag.Notes = text
}

// tags lists the project's release tags with their notes: from the checkout when it holds the file, and for the newest
// ones from the tag's own tree when it does not (a cut prepared and tagged in a release worktree reaches the trunk only
// once carried back).
func (g *gitRead) tags() []Tag {
	listed := g.refs.tagsOf(g.tagPrefix)
	tags := make([]Tag, 0, len(listed))
	var reads []noteRead
	for i, ref := range listed {
		name := strings.TrimPrefix(ref.name, refTagsPrefix)
		sha := ref.sha
		if ref.peeled != "" {
			sha = ref.peeled
		}
		tag := Tag{Name: name, Sha: sha, Date: ref.createDate}
		for _, internal := range []bool{false, true} {
			full, rel, ok := g.notesPaths(name, internal)
			if !ok {
				continue
			}
			if data, err := os.ReadFile(full); err == nil {
				setNotes(&tag, internal, string(data))
				continue
			}
			if i >= notesFromTagLimit {
				continue
			}
			key := memoKey(ref.sha, rel)
			if text, ok := g.memo.notes.get(key); ok {
				setNotes(&tag, internal, text)
				continue
			}
			reads = append(reads, noteRead{tag: i, internal: internal, key: key, spec: refTagsPrefix + name + ":" + rel})
		}
		tags = append(tags, tag)
	}
	g.readNotes(tags, reads)
	return tags
}

// readNotes reads the notes the checkout lacks from the tags' trees, in one `git cat-file --batch`; where that gives
// no usable answer (git or a runner that does not take the questions on its input), a `git show` each.
func (g *gitRead) readNotes(tags []Tag, reads []noteRead) {
	if len(reads) == 0 {
		return
	}
	specs := make([]string, len(reads))
	for i, read := range reads {
		specs[i] = read.spec
	}
	texts, batched := g.catFiles(specs)
	for i, read := range reads {
		text := ""
		if batched {
			text = texts[i]
			if g.keepable() {
				g.memo.notes.put(read.key, text)
			}
		} else if out, err := g.run(g.ctx, g.dir, "git", "show", read.spec); err == nil {
			text = string(out)
		}
		setNotes(&tags[read.tag], read.internal, text)
	}
}

// catFiles reads files of git's trees (`<rev>:<path>`), the missing ones as "". ok is false when the answer does not
// hold exactly what was asked.
func (g *gitRead) catFiles(specs []string) ([]string, bool) {
	input := []byte(strings.Join(specs, "\n") + "\n")
	out, err := g.run(WithRunInput(g.ctx, input), g.dir, "git", "cat-file", "--batch")
	if err != nil {
		return nil, false
	}
	return parseCatFiles(out, specs)
}

// parseCatFiles reads the answer of `git cat-file --batch`: for each question a line `<oid> blob <size>`, the content
// and a line feed, or the question and " missing".
func parseCatFiles(out []byte, specs []string) ([]string, bool) {
	texts := make([]string, 0, len(specs))
	rest := out
	for _, spec := range specs {
		end := bytes.IndexByte(rest, '\n')
		if end < 0 {
			return nil, false
		}
		header := string(rest[:end])
		rest = rest[end+1:]
		if header == spec+" missing" {
			texts = append(texts, "")
			continue
		}
		fields := strings.Fields(header)
		if len(fields) != 3 || fields[1] != "blob" {
			return nil, false
		}
		size, err := strconv.Atoi(fields[2])
		if err != nil || size < 0 || size+1 > len(rest) || rest[size] != '\n' {
			return nil, false
		}
		texts = append(texts, string(rest[:size]))
		rest = rest[size+1:]
	}
	return texts, len(rest) == 0
}

// tagSources sets each recent tag's Source: the newest commit of the trunk's first-parent history (trunk, newest first,
// as trunkBranch read it) that the tag contains. Along that history, a commit the tag contains has all the older ones
// in it too, so the commits the tag lacks are the newest ones, and the source is the first commit after them. That
// holds whatever carried the trunk to the release branch: a direct merge, or an rc branch cut from the trunk, with the
// release branch merged into it and its release commit, whose history the release branch's first parents never walk.
// --first-parent only narrows the trunk's side: the tag's whole history is excluded, merges included.
func (g *gitRead) tagSources(tags []Tag, base *listedRef, trunk []Commit) {
	if base == nil || len(trunk) == 0 {
		return
	}
	oldest, err := time.Parse(time.RFC3339, trunk[len(trunk)-1].Date)
	onTrunk := map[string]bool{}
	for _, c := range trunk {
		onTrunk[c.Sha] = true
	}
	known := map[string]string{}
	looked := 0
	for i := range tags {
		tag := &tags[i]
		if onTrunk[tag.Sha] {
			tag.Source = tag.Sha
			continue
		}
		if source, ok := known[tag.Sha]; ok {
			tag.Source = source
			continue
		}
		// A tag made before the oldest trunk commit read cannot hold any of them.
		if at, perr := time.Parse(time.RFC3339, tag.Date); err == nil && perr == nil && at.Before(oldest) {
			continue
		}
		if looked >= maxTagSources {
			break
		}
		looked++
		source, ok := g.tagSource(tag.Sha, base, trunk)
		if !ok {
			// Unknown, not "every commit": the line map falls back to its own reading.
			continue
		}
		tag.Source = source
		known[tag.Sha] = source
	}
}

func (g *gitRead) tagSource(tagSha string, base *listedRef, trunk []Commit) (string, bool) {
	key := memoKey(base.sha, tagSha, strconv.Itoa(len(trunk)))
	if source, ok := g.memo.sources.get(key); ok {
		return source, true
	}
	out, err := g.out("rev-list", "--first-parent", "-n", strconv.Itoa(len(trunk)), "--end-of-options", base.name, "^"+tagSha)
	if err != nil {
		return "", false
	}
	lacking := map[string]bool{}
	for _, sha := range strings.Fields(out) {
		lacking[sha] = true
	}
	source := ""
	for _, c := range trunk {
		if !lacking[c.Sha] {
			source = c.Sha
			break
		}
	}
	if g.keepable() {
		g.memo.sources.put(key, source)
	}
	return source, true
}

// lastPublic is the highest public release in semver order; tags outside the strict X.Y.Z form, or below
// versions.firstpublic (a fork's upstream tags), are not releases.
func (g *gitRead) lastPublic() string {
	var names []string
	for _, ref := range g.refs.tagsOf(g.tagPrefix) {
		names = append(names, strings.TrimPrefix(ref.name, refTagsPrefix))
	}
	return g.rules.LastPublic(names)
}

// sincePublic is the trunk's commits since the last public release, merges aside; before the first one, everything on
// the trunk waits for it: the counts stay honest without a remote or a tag (#745).
func (g *gitRead) sincePublic(lastPublic string, base *listedRef) []Commit {
	if base == nil {
		return []Commit{}
	}
	since, key := base.name, memoKey("", base.sha)
	if lastPublic != "" {
		tag := g.refs.byName[refTagsPrefix+lastPublic]
		if tag == nil {
			return parseCommits(g.lines("log", "--no-merges", commitFormat, "-n", strconv.Itoa(maxSincePublic), lastPublic+".."+base.name))
		}
		since, key = tag.name+".."+base.name, memoKey(tag.sha, base.sha)
	}
	if commits, ok := g.memo.sinces.get(key); ok {
		return commits
	}
	out, err := g.out("log", "--no-merges", commitFormat, "-n", strconv.Itoa(maxSincePublic), since)
	commits := parseCommits(linesOf(out, err))
	if err == nil && g.keepable() {
		g.memo.sinces.put(key, commits)
	}
	return commits
}

// ahead: the commits on the trunk that the release branch does not have yet. `git cherry` compares content: a project
// that rebases its releases holds copies of the trunk's commits.
func (g *gitRead) ahead(release *listedRef, base *listedRef) []Commit {
	if release == nil || base == nil || release.name == base.name {
		return []Commit{}
	}
	key := memoKey(release.sha, base.sha)
	if commits, ok := g.memo.aheads.get(key); ok {
		return commits
	}
	out, err := g.out("cherry", release.name, base.name)
	if err != nil {
		return []Commit{}
	}
	var shas []string
	for _, line := range linesOf(out, nil) {
		if sha, ok := strings.CutPrefix(line, "+ "); ok {
			shas = append(shas, sha)
		}
		if len(shas) >= maxAhead {
			break
		}
	}
	commits := []Commit{}
	if len(shas) > 0 {
		logged, err := g.out(append([]string{"log", "--no-walk=unsorted", commitFormat}, shas...)...)
		commits = parseCommits(linesOf(logged, err))
		if err != nil {
			return commits
		}
	}
	if g.keepable() {
		g.memo.aheads.put(key, commits)
	}
	return commits
}

// longLived are the branches whose commits are no branch's own work (#1133): the trunk, the release branch and the
// rc branches, local and on origin. A worktree started on the release branch's tip holds commits the trunk lacks.
type longLived struct {
	refs     []string
	rcPrefix string
	// key names these branches and what they point at.
	key string
}

func (g *gitRead) longLivedOf(names []string, rcPattern string) longLived {
	rtn := longLived{}
	seen := map[string]bool{}
	digest := sha256.New()
	for _, name := range names {
		for _, full := range []string{refHeadsPrefix + name, refOriginPrefix + name} {
			ref := g.refs.commit(full)
			if name == "" || seen[full] || ref == nil {
				continue
			}
			seen[full] = true
			rtn.refs = append(rtn.refs, full)
			digest.Write([]byte(full + "\x00" + ref.sha + "\n"))
		}
	}
	// A project that declares no RC naming still cuts rc-{version} branches with `molten release` (#2701).
	if !strings.Contains(rcPattern, "{version}") {
		rcPattern = molten.DefaultRcBranchPattern
	}
	if prefix, _, ok := strings.Cut(rcPattern, "{"); ok && prefix != "" && !strings.ContainsAny(prefix, "*?[\\") {
		rtn.rcPrefix = prefix
		var rcRefs []string
		for name := range g.refs.byName {
			if strings.HasPrefix(name, refHeadsPrefix+prefix) || strings.HasPrefix(name, refOriginPrefix+prefix) {
				rcRefs = append(rcRefs, name)
			}
		}
		sort.Strings(rcRefs)
		for _, name := range rcRefs {
			digest.Write([]byte(name + "\x00" + g.refs.byName[name].sha + "\n"))
		}
	}
	rtn.key = hex.EncodeToString(digest.Sum(nil))
	return rtn
}

// notArgs exclude the long-lived branches' commits from a branch's log; an rc branch is not measured against itself.
func (l longLived) notArgs(self string) []string {
	args := append([]string{"--not"}, l.refs...)
	if l.rcPrefix == "" {
		return args
	}
	for _, space := range []string{"refs/heads/", "refs/remotes/origin/"} {
		args = append(args, "--exclude=refs/heads/"+self, "--exclude=refs/remotes/origin/"+self, "--glob="+space+l.rcPrefix+"*")
	}
	return args
}

// forkOf is where a branch left the trunk: the merge base, "" when they have no history in common.
func (g *gitRead) forkOf(base *listedRef, ref *listedRef) string {
	key := memoKey(base.sha, ref.sha)
	if fork, ok := g.memo.forks.get(key); ok {
		return fork
	}
	out, err := g.out("merge-base", base.name, ref.name)
	fork := ""
	switch {
	case err == nil:
		fork = out
	case exitStatus(err) != 1:
		return ""
	}
	if g.keepable() {
		g.memo.forks.put(key, fork)
	}
	return fork
}

func (g *gitRead) branchCommits(ref *listedRef, name string, long longLived) []Commit {
	key := memoKey(ref.name, ref.sha, long.key)
	if commits, ok := g.memo.branchLogs.get(key); ok {
		return commits
	}
	args := append([]string{"log", commitFormat, "-n", strconv.Itoa(branchLogLimit), ref.name}, long.notArgs(name)...)
	out, err := g.out(args...)
	commits := parseCommits(linesOf(out, err))
	if err == nil && g.keepable() {
		g.memo.branchLogs.put(key, commits)
	}
	return commits
}

// hasOwnCommits: the agent tool's branch holds a commit no other branch, remote branch or tag holds (#1123). Its
// worktree starts on the checkout's commit, often the release branch's, which reads as commits ahead of the trunk;
// other agents' branches do not count, so two that started on the same commit are both left out.
func (g *gitRead) hasOwnCommits(ref *listedRef) bool {
	key := memoKey(ref.name, ref.sha, g.refs.digest)
	if own, ok := g.memo.owns.get(key); ok {
		return own
	}
	count, err := g.out("rev-list", "--count", ref.name, "--not", "--exclude="+agentTreePrefix+"*", "--branches",
		"--remotes", "--tags")
	if err != nil {
		return true
	}
	n, err := strconv.Atoi(strings.TrimSpace(count))
	own := err != nil || n > 0
	if g.keepable() {
		g.memo.owns.put(key, own)
	}
	return own
}

func (g *gitRead) featureBranches(base *listedRef, skip map[string]bool, long longLived) []Branch {
	branches := []Branch{}
	trees := g.worktrees()
	for _, ref := range g.refs.heads {
		name := strings.TrimPrefix(ref.name, refHeadsPrefix)
		if skip[name] {
			continue
		}
		if len(branches) >= maxBranches {
			break
		}
		agentTree := strings.HasPrefix(name, agentTreePrefix)
		worktree := trees[name]
		if agentTree && worktree == "" && !g.hasOwnCommits(ref) {
			continue
		}
		branch := Branch{Name: name, Sha: ref.sha, Date: ref.commitDate, Commits: []Commit{}, AgentTree: agentTree, Worktree: worktree}
		if base != nil {
			if fork := g.forkOf(base, ref); fork != "" {
				branch.Fork = &ForkPoint{Sha: fork}
			}
		}
		if len(long.refs) > 0 {
			branch.Commits = g.branchCommits(ref, name, long)
		}
		if agentTree && len(branch.Commits) == 0 {
			continue
		}
		branches = append(branches, branch)
	}
	var forks []string
	for _, branch := range branches {
		if branch.Fork != nil {
			forks = append(forks, branch.Fork.Sha)
		}
	}
	dates := g.commitDates(forks)
	for _, branch := range branches {
		if branch.Fork != nil {
			branch.Fork.Date = dates[branch.Fork.Sha]
		}
	}
	return branches
}

func earlierDate(a string, b string) bool {
	ta, errA := time.Parse(time.RFC3339, a)
	tb, errB := time.Parse(time.RFC3339, b)
	if errA != nil || errB != nil {
		return false
	}
	return ta.Before(tb)
}

type historyNode struct {
	parents    []string
	authorDate string
}

// merges reads the branches the trunk's merge commits brought in. One bounded read of the trunk's whole history, only
// when its first-parent history holds a merge: each merge's second parent is walked back, along first parents, to the
// trunk. A merge whose branch runs past what was read keeps no fork point.
func (g *gitRead) merges(base *listedRef, trunk []Commit) []Merge {
	rtn := []Merge{}
	onTrunk := map[string]string{}
	var candidates []Commit
	for _, c := range trunk {
		onTrunk[c.Sha] = c.Date
		if len(c.Parents) > 1 && len(candidates) < maxMerges {
			candidates = append(candidates, c)
		}
	}
	if base == nil || len(candidates) == 0 {
		return rtn
	}
	if merges, ok := g.memo.merges.get(base.sha); ok {
		return merges
	}
	graph := map[string]historyNode{}
	out, err := g.out("log", "--format=%H%x09%aI%x09%P", "-n", strconv.Itoa(mergeLogLimit), "--end-of-options", base.name)
	for _, line := range linesOf(out, err) {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		graph[parts[0]] = historyNode{parents: strings.Fields(parts[2]), authorDate: parts[1]}
	}
	for _, c := range candidates {
		merge := Merge{Sha: c.Sha, Date: c.Date, Subject: c.Subject}
		sha := c.Parents[1]
		for steps := 0; steps <= maxMergeCommits; steps++ {
			if date, ok := onTrunk[sha]; ok {
				merge.Fork = &ForkPoint{Sha: sha, Date: date}
				break
			}
			node, ok := graph[sha]
			if !ok || steps == maxMergeCommits {
				break
			}
			merge.Commits++
			if merge.FirstDate == "" || earlierDate(node.authorDate, merge.FirstDate) {
				merge.FirstDate = node.authorDate
			}
			if len(node.parents) == 0 {
				break
			}
			sha = node.parents[0]
		}
		rtn = append(rtn, merge)
	}
	if err == nil && g.keepable() {
		g.memo.merges.put(base.sha, rtn)
	}
	return rtn
}

// CollectGit reads the project's history. fetch updates the remote branches and tags first; a failed fetch (offline,
// no remote) is reported and the local state is still read.
func CollectGit(ctx context.Context, run Runner, dir string, fetch bool) (*GitSnapshot, error) {
	return collectGit(ctx, run, dir, fetch, nil)
}

// collectGit is CollectGit with the answers a project's earlier reads kept (the collector's), none when memo is nil.
func collectGit(ctx context.Context, run Runner, dir string, fetch bool, memo *gitMemo) (*GitSnapshot, error) {
	if memo == nil {
		memo = makeGitMemo()
	}
	memo.lock.Lock()
	defer memo.lock.Unlock()
	g := &gitRead{gitReader: &gitReader{ctx: ctx, run: run, dir: dir}, memo: memo}
	g.tagPrefix, g.notes = ConfiguredVersions(dir)
	g.rules = ConfiguredRules(dir)
	snap := &GitSnapshot{Branches: []Branch{}, Tags: []Tag{}, Merges: []Merge{}, Ahead: []Commit{}, SincePublic: []Commit{}, TagPrefix: g.tagPrefix, FirstPublic: g.rules.FirstPublic, RcFormat: g.rules.RcFormat}
	remote, _ := g.out("remote", "get-url", "origin")
	snap.RemoteUrl = GitHubWebUrl(remote)
	if fetch && remote != "" {
		if _, err := g.out("fetch", "--quiet", "--tags", "--prune", "origin"); err != nil {
			snap.FetchError = err.Error()
		}
	}
	if err := g.listRefs(); err != nil {
		return nil, err
	}
	snap.VersionsDeclared = versionsDeclared(dir)
	g.resolveBranches(snap)
	snap.Current = g.refs.current
	if snap.Current == "" {
		snap.Current, _ = g.out("symbolic-ref", "--short", "-q", "HEAD")
	}
	base := g.refOf(snap.Trunk)
	release := g.refOf(snap.Release)
	skip := map[string]bool{}
	for _, name := range []string{snap.Release, snap.Trunk} {
		if name == "" || skip[name] {
			continue
		}
		skip[name] = true
		if ref := g.refOf(name); ref != nil {
			snap.Branches = append(snap.Branches, g.trunkBranch(name, ref))
		}
	}
	for _, b := range snap.Branches {
		if b.Name == snap.Trunk {
			snap.Merges = g.merges(base, b.Commits)
		}
	}
	// #2732: pr-assets only grows and is never merged; read as work, it would be a pull request that never ends. Clean
	// branches reads the branches tools keep on its own.
	for name := range toolBranches(dir) {
		skip[name] = true
	}
	long := g.longLivedOf([]string{snap.Trunk, snap.Release}, molten.RcBranchPattern(dir))
	snap.Branches = append(snap.Branches, g.featureBranches(base, skip, long)...)
	snap.Tags = g.tags()
	if snap.Release != snap.Trunk {
		for _, b := range snap.Branches {
			if b.Name == snap.Trunk {
				g.tagSources(snap.Tags, base, b.Commits)
			}
		}
	}
	snap.Ahead = g.ahead(release, base)
	snap.LastPublic = g.lastPublic()
	snap.SincePublic = g.sincePublic(snap.LastPublic, base)
	if g.keepable() {
		memo.sweep()
	}
	return snap, nil
}
