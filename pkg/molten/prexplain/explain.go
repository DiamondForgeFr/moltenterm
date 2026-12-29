// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package prexplain writes the explanation of a pull request (FR-REV-039, #3129): a title, the goal and what was done
// for a person who does not code, and a technical part for the developer, in the language of the interface, whatever
// the language of the ticket. The project's coding agent writes it in its quick, text-only form (no tool, no project
// folder), from the tickets, the pull request's title and body, its commits and its diff, cut to a fixed size.
//
// Everything the agent reads is text that other people can write, so the prompt says so, the answer must hold to a strict
// JSON shape, and every field is checked, cut and cleaned here before a window sees it; an answer that does not hold is
// a failure, never shown raw. Nothing here waits for the developer and nothing blocks: a missing gh, no network, no
// agent or a timeout each leave a state the window words.
//
// The text is written once per repository, pull request, head commit, hash of the text read and language, and kept on
// disk. A new commit or an edited ticket makes a new one; until it is written, the former text comes back marked stale.
// It is written by itself unless the developer turned the explanations off (their own setting, review:explainpr, never the
// ticket summaries': a diff leaves the computer): as soon as MoltenTerm sees the pull request ready to merge (Ahead, #3140),
// and when its window opens. Both run under a cap per hour and per day; the developer's click asks for one pull request
// alone, works with the setting off and is not counted by the cap. At most one run per pull request at a time.
package prexplain

import (
	"context"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	// must match frontend/moltenterm-shell/review/explanation-client.ts
	RouteId    = "molten:prexplain"
	Event      = "molten:prexplain"
	GetCommand = "moltenprexplainget"

	// StateNone: no text yet, nothing is being written. StateWriting: a run is going. StateReady: Title, Goal and Done
	// are the text (Stale: written for a former head or a former ticket text). StateFailed: the last try did not give a
	// text (Reason says why). StateNoAgent: the project has no agent with a text-only form.
	StateNone    = "none"
	StateWriting = "writing"
	StateReady   = "ready"
	StateFailed  = "failed"
	StateNoAgent = "noagent"

	// Why there is no text: the window words each in one sentence.
	// ReasonAgent: no agent can write it. ReasonNoForge: gh is missing or signed out, or the pull request is not one
	// gh can read. ReasonNetwork: GitHub could not be reached or read. ReasonTimeout: the run took too long.
	// ReasonRun: the agent's run failed. ReasonInvalid: its answer did not hold to the shape. ReasonTooLarge: the diff
	// is too large to read. ReasonBusy: other explanations are being written. ReasonCap: the automatic ones are paused
	// for now (the hour's or the day's cap).
	ReasonAgent    = "agent"
	ReasonNoForge  = "noforge"
	ReasonNetwork  = "network"
	ReasonTimeout  = "timeout"
	ReasonRun      = "run"
	ReasonInvalid  = "invalid"
	ReasonTooLarge = "toolarge"
	ReasonBusy     = "busy"
	ReasonCap      = "cap"

	// The automatic runs the whole computer starts, counted when a run is claimed and kept on disk.
	maxRunsPerHour = 10
	maxRunsPerDay  = 40
	// What was read of a pull request is trusted this long; the sources are read again after it when the window asks to
	// write.
	freshFor = time.Minute
	// An automatic ask does not try a failed pull request again before this; the developer's click always does.
	retryFailed = 30 * time.Minute
	// Each phase of a run has its own limit: reading the forge, then the agent.
	defaultReadTimeout = time.Minute
	defaultRunTimeout  = 3 * time.Minute
	// At most this many runs go at once, whatever the number of pull requests.
	maxJobs = 2
	// The texts and failures kept; the oldest written go first.
	maxEntries = 300
	// The pull requests followed in memory; the least recently asked one goes first.
	maxPrs       = 64
	storeVersion = 1
	dayLayout    = "2006-01-02"
)

// Tech is the developer's part. An absent row is not shown: nothing the sources do not support is written.
type Tech struct {
	Cause    string `json:"cause,omitempty"`
	Fix      string `json:"fix,omitempty"`
	Approach string `json:"approach,omitempty"`
	Changes  string `json:"changes,omitempty"`
	Tests    string `json:"tests,omitempty"`
	Left     string `json:"left,omitempty"`
}

func (t Tech) empty() bool {
	return t == Tech{}
}

// Explanation is what a window gets: the contract of frontend/moltenterm-shell/review/review-explanation.ts, then Reason
// and Retry, which word a missing text. The number of files, the lines and the files' list are never here: the window
// reads them from GitHub or git. Nothing names the agent.
type Explanation struct {
	State string `json:"state"`
	// Lang is the language the text is written in.
	Lang  string `json:"lang,omitempty"`
	Stale bool   `json:"stale,omitempty"`
	Title string `json:"title,omitempty"`
	Goal  string `json:"goal,omitempty"`
	Done  string `json:"done,omitempty"`
	Tech  *Tech  `json:"tech,omitempty"`
	// Head is the head commit the text was written for, "" with no text: the window compares it with the one it shows.
	Head string `json:"head,omitempty"`
	// Reason: why a text is missing or could not be renewed (Reason…), "" when nothing is wrong. Retry: an automatic try
	// later may help, which a failure that is final (a diff too large) says it does not; the developer's click tries again
	// whatever it was.
	Reason string `json:"reason,omitempty"`
	Retry  bool   `json:"retry,omitempty"`
}

type GetRequest struct {
	// Dir is the project's folder: gh runs there and the project's coding agent is the one it chose.
	Dir string `json:"dir"`
	// Repo is "owner/name".
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	// Lang is the interface language the text is written in; none is written, none is returned, without it.
	Lang string `json:"lang"`
	// HeadOid is the head the window shows: a text written for another head is stale.
	HeadOid string `json:"headoid,omitempty"`
	// Tickets are the numbers of the tickets the window knows the pull request belongs to, read besides those GitHub
	// says it closes (maxTickets at most).
	Tickets []int `json:"tickets,omitempty"`
	// Auto: the window is open on the pull request. The text is written by itself unless the developer turned the
	// explanations off.
	Auto bool `json:"auto,omitempty"`
	// Explain: the developer's click. The text is written for this pull request, the setting on or off, and the cap does
	// not count it.
	Explain bool `json:"explain,omitempty"`
}

// Signal tells the windows that a pull request's explanation changed: they ask for it again.
type Signal struct {
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	Rev    int64  `json:"rev"`
}

// Env is what the service reads and runs; the tests give fakes.
type Env struct {
	Now func() time.Time
	// Gh runs the user's gh in dir and returns its standard output; an error carries what it printed on stderr.
	Gh func(ctx context.Context, dir string, args ...string) ([]byte, error)
	// ValidDir: an existing local folder.
	ValidDir func(dir string) bool
	// Agent is the project's coding agent when it has a text-only form; "" when none can write the text.
	Agent func(dir string) string
	// ExplainOn: the explanations are not turned off (ExplainSetting): their own setting, never the ticket summaries'. A
	// nil ExplainOn writes nothing by itself.
	ExplainOn func() bool
	// RunPrint runs that agent's text-only form on the prompt, in no project's folder.
	RunPrint func(ctx context.Context, agent string, prompt string) ([]byte, error)
	// RecordUse adds a run's time to the agent's use.
	RecordUse func(agent string, ended time.Time, d time.Duration)
	Publish   func(sig Signal)
	// Load and Save keep the texts and the counts of the cap across restarts; nil keeps them in memory.
	Load func() StoreFile
	Save func(file StoreFile)
	// Nonce marks where the data of a prompt starts and ends; nothing a pull request holds can know it.
	Nonce func() string
	// ReadTimeout and RunTimeout bound the two phases of a run; zero is the default.
	ReadTimeout time.Duration
	RunTimeout  time.Duration
}

type prKey struct {
	repo   string
	number int
}

type entryKey struct {
	repo   string
	number int
	head   string
	hash   string
	lang   string
}

// failure is a try that gave no text.
type failure struct {
	at     time.Time
	reason string
	retry  bool
}

// snapshot is what the last read of a pull request found: the head and the hash of the text read.
type snapshot struct {
	head string
	hash string
	at   time.Time
}

// prState is what the service holds in memory about a pull request.
type prState struct {
	snap     *snapshot
	run      *job
	readFail *failure
	askedAt  time.Time
	// older are the heads a later read replaced: a window that still shows one is on an older head than GitHub's, and the
	// fresh head wins over what it says.
	older map[string]bool
	// aheadTries counts, for each head and language, the runs started ahead of any window (Ahead) in this run of the app: a
	// head is tried maxAheadTries times in a language at most, whatever ended them, so nothing a pull request does can make
	// them a loop. A run that ended before it asked the agent anything, for the setting or the cap, gives its try back.
	aheadTries map[aheadKey]int
}

// aheadKey is what a try is counted for. An empty lang counts for every language: a head that is in a fork is never
// tried, whatever the language the interface shows.
type aheadKey struct {
	head string
	lang string
}

// job is one run for a pull request: read the sources, then write.
type job struct {
	pk      prKey
	dir     string
	lang    string
	agent   string
	tickets []int
	// readOnly: only the sources are read, to see whether the text still fits them; no agent runs. It is allowed with the
	// explanations off for a pull request that has a text already. Under the service's lock only: a click turns it off.
	readOnly bool
	explicit bool
	// ahead: the head Mission Control saw ready to merge when the run was started ahead of any window (Ahead). "" for a
	// run a window asked for. The run ends without writing when what it reads is not that head, an open pull request that
	// is not a draft, from this repository.
	ahead string
	// writing: the run passed the cap and is at the agent, which the window shows. A read that finds nothing to write is
	// not shown.
	writing bool
	// placed: the run took a place in the cap, at placedAt on the day placedDay. A run that ends before the agent starts
	// gives it back.
	placed    bool
	placedAt  time.Time
	placedDay string
	settled   bool
	// changed: what a window shows may differ from before.
	changed bool
}

type Service struct {
	env     Env
	lock    sync.Mutex
	loaded  bool
	entries map[entryKey]*Entry
	prs     map[prKey]*prState
	jobs    int
	hour    []time.Time
	day     string
	dayRuns int
	rev     int64
	// saveLock orders the writes of the store: a snapshot taken earlier never lands over a later one.
	saveLock sync.Mutex
	saved    int64
	// background counts the runs, so a test waits for them before its folders go.
	background sync.WaitGroup
}

func MakeService(env Env) *Service {
	return &Service{env: env, entries: map[entryKey]*Entry{}, prs: map[prKey]*prState{}}
}

func (s *Service) now() time.Time {
	if s.env.Now != nil {
		return s.env.Now()
	}
	return time.Now()
}

func (s *Service) readTimeout() time.Duration {
	if s.env.ReadTimeout > 0 {
		return s.env.ReadTimeout
	}
	return defaultReadTimeout
}

func (s *Service) runTimeout() time.Duration {
	if s.env.RunTimeout > 0 {
		return s.env.RunTimeout
	}
	return defaultRunTimeout
}

// Get answers a pull request's explanation at once, from what is known: the text of this head and this content, else the
// former text marked stale, else the state. When the window asks to write (the developer's click, or Auto with the
// explanations not turned off), it starts a run in the background that reads the sources and writes the text; the run
// tells the windows by a Signal when the answer changed.
func (s *Service) Get(req GetRequest) Explanation {
	lang := milestones.CleanLang(req.Lang)
	req.Repo = strings.TrimSpace(req.Repo)
	dir, ok := s.cleanDir(req.Dir)
	if !ok || !validRepo(req.Repo) || req.Number <= 0 {
		return Explanation{State: StateFailed, Lang: lang, Reason: ReasonNoForge}
	}
	if lang == "" {
		return Explanation{State: StateNone}
	}
	req.HeadOid = cleanOid(req.HeadOid)
	on := s.explainOn()
	agent := ""
	if s.env.Agent != nil && s.env.RunPrint != nil {
		agent = s.env.Agent(dir)
	}
	out, start := s.look(req, dir, lang, on, agent)
	if start != nil {
		s.background.Add(1)
		go s.runJob(start)
	}
	return out
}

func (s *Service) explainOn() bool {
	return s.env.ExplainOn != nil && s.env.ExplainOn()
}

func (s *Service) cleanDir(dir string) (string, bool) {
	dir = strings.TrimSpace(dir)
	if dir == "" || strings.ContainsRune(dir, 0) || !filepath.IsAbs(dir) {
		return "", false
	}
	dir = filepath.Clean(dir)
	if s.env.ValidDir != nil && !s.env.ValidDir(dir) {
		return "", false
	}
	return dir, true
}

func (s *Service) look(req GetRequest, dir string, lang string, on bool, agent string) (Explanation, *job) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.loadLocked()
	now := s.now()
	pk := prKey{repo: req.Repo, number: req.Number}
	pr := s.prLocked(pk, now)
	head, hash := pr.believed(req.HeadOid)
	exact, former, failed := s.findLocked(pk, lang, head, hash)
	explicit := req.Explain
	auto := req.Auto && on
	capped := s.cappedLocked(now)
	if pr.run != nil && explicit {
		// A click that finds the read-only check of a window running turns it into the run that writes: the check would
		// otherwise end without writing, and the click would be lost. The run reads this flag under the lock, as the check
		// ends (adopt), so it ends either as a check that the click did not join or as a run that writes.
		switch {
		case !pr.run.readOnly:
			pr.run.explicit = true
		case agent != "":
			pr.run.readOnly, pr.run.explicit, pr.run.agent, pr.run.lang = false, true, agent, lang
		}
	}
	fail := latestFailure(failed, pr.readFail)

	var start *job
	busy := false
	write := (explicit || auto) && agent != ""
	// What is read of the forge is sent nowhere, so a window that opens on a pull request that has a text already may read
	// it with the explanations off, to tell the text as former when the head moved or the ticket was edited. No agent runs.
	see := req.Auto && !write && (exact != nil || former != nil)
	if (write || see) && pr.run == nil {
		// A fresh read is trusted for a minute; the developer's click reads again when the window shows another head.
		verify := pr.snap == nil || now.Sub(pr.snap.at) >= freshFor || (explicit && req.HeadOid != "" && pr.snap.head != req.HeadOid)
		switch {
		case !write:
			if verify && s.jobs < maxJobs {
				start = &job{pk: pk, dir: dir, lang: lang, tickets: cleanTickets(req.Tickets), readOnly: true}
				pr.run = start
				s.jobs++
			}
		case exact != nil && !verify:
		case !explicit && capped:
		case !explicit && fail != nil && (!fail.retry || now.Sub(fail.at) < retryFailed):
		case s.jobs >= maxJobs:
			busy = explicit
		default:
			start = &job{pk: pk, dir: dir, lang: lang, agent: agent, tickets: cleanTickets(req.Tickets), explicit: explicit}
			pr.run = start
			s.jobs++
		}
	}

	out := Explanation{Lang: lang}
	text := exact
	if text == nil {
		text = former
	}
	if text != nil {
		out.Head = text.Head
		out.Title, out.Goal, out.Done = text.Title, text.Goal, text.Done
		if !text.Tech.empty() {
			tech := text.Tech
			out.Tech = &tech
		}
		out.Stale = exact == nil
	}
	writing := pr.run != nil && (pr.run.writing || pr.run.explicit)
	switch {
	case exact != nil:
		out.State = StateReady
	case writing:
		out.State = StateWriting
	case busy:
		out.State = StateFailed
		out.Reason, out.Retry = ReasonBusy, true
		if former != nil {
			out.State = StateReady
		}
	case fail != nil:
		out.Reason, out.Retry = fail.reason, fail.retry
		out.State = StateFailed
		if former != nil {
			out.State = StateReady
		}
	case agent == "":
		out.State = StateNoAgent
		out.Reason = ReasonAgent
		if former != nil {
			out.State = StateReady
		}
	default:
		out.State = StateNone
		if auto && capped {
			out.Reason = ReasonCap
		}
		if former != nil {
			out.State = StateReady
		}
	}
	return out, start
}

func latestFailure(a *failure, b *failure) *failure {
	switch {
	case a == nil:
		return b
	case b == nil:
		return a
	case b.at.After(a.at):
		return b
	}
	return a
}

// believed is the head and the hash the next text would be written for, as far as is known: the last read's when it is
// for the head the window shows, or when the window shows a head that read has replaced (GitHub's fresh head wins over the
// window's hint), else the window's head alone (it is newer than any read, or unknown, and its hash is unknown until a
// read).
func (p *prState) believed(windowHead string) (string, string) {
	if p.snap != nil && (windowHead == "" || p.snap.head == windowHead || p.older[windowHead]) {
		return p.snap.head, p.snap.hash
	}
	return windowHead, ""
}

const maxOlderHeads = 16

// replaced notes that a read found a head where another stood.
func (p *prState) replaced(before string, now string) {
	if p.older == nil || len(p.older) >= maxOlderHeads {
		p.older = map[string]bool{}
	}
	p.older[before] = true
	delete(p.older, now)
}

func (s *Service) prLocked(pk prKey, now time.Time) *prState {
	p := s.prs[pk]
	if p == nil {
		s.evictLocked()
		p = &prState{}
		s.prs[pk] = p
	}
	p.askedAt = now
	return p
}

func (s *Service) evictLocked() {
	if len(s.prs) < maxPrs {
		return
	}
	var oldest prKey
	var oldestAt time.Time
	found := false
	for pk, p := range s.prs {
		if p.run != nil {
			continue
		}
		if !found || p.askedAt.Before(oldestAt) {
			oldest, oldestAt, found = pk, p.askedAt, true
		}
	}
	if found {
		delete(s.prs, oldest)
	}
}

// findLocked looks for the text of this head and content (exact), the newest text of another (former), and the failure of
// this head and content. An unknown head matches the newest text; an unknown hash matches the head alone.
func (s *Service) findLocked(pk prKey, lang string, head string, hash string) (exact *Entry, former *Entry, failed *failure) {
	var exactAt, formerAt, failedAt int64
	for key, e := range s.entries {
		if key.repo != pk.repo || key.number != pk.number || key.lang != lang {
			continue
		}
		matches := head == "" || (key.head == head && (hash == "" || key.hash == hash))
		switch {
		case e.Title != "" && matches:
			if exact == nil || e.At > exactAt {
				exact, exactAt = e, e.At
			}
		case e.Title != "":
			if former == nil || e.At > formerAt {
				former, formerAt = e, e.At
			}
		case matches && e.FailedAt > 0:
			if failed == nil || e.FailedAt > failedAt {
				failed, failedAt = &failure{at: time.UnixMilli(e.FailedAt), reason: e.Reason, retry: e.Retry}, e.FailedAt
			}
		}
	}
	return exact, former, failed
}

// cappedLocked: the hour's or the day's count of automatic runs is reached.
func (s *Service) cappedLocked(now time.Time) bool {
	recent := s.hour[:0]
	for _, at := range s.hour {
		if now.Sub(at) < time.Hour {
			recent = append(recent, at)
		}
	}
	s.hour = recent
	if len(s.hour) >= maxRunsPerHour {
		return true
	}
	day := now.Format(dayLayout)
	if s.day != day {
		s.day, s.dayRuns = day, 0
	}
	return s.dayRuns >= maxRunsPerDay
}

func (s *Service) runJob(j *job) {
	defer s.background.Done()
	defer func() {
		panichandler.PanicHandler("molten:prexplain:run", recover())
		s.finish(j, nil, &failure{at: s.now(), reason: ReasonRun, retry: true})
	}()
	s.work(j)
}

// sortedEntries are the entries in a stable order, for the store.
func sortedEntries(entries map[entryKey]*Entry) []Entry {
	rtn := make([]Entry, 0, len(entries))
	for _, e := range entries {
		rtn = append(rtn, *e)
	}
	sort.Slice(rtn, func(i, j int) bool {
		a, b := rtn[i], rtn[j]
		if a.Repo != b.Repo {
			return a.Repo < b.Repo
		}
		if a.Number != b.Number {
			return a.Number < b.Number
		}
		if a.Lang != b.Lang {
			return a.Lang < b.Lang
		}
		if a.Head != b.Head {
			return a.Head < b.Head
		}
		return a.Hash < b.Hash
	})
	return rtn
}

// waitIdle waits for the runs: for the tests, before their folders go.
func (s *Service) waitIdle() {
	s.background.Wait()
}
