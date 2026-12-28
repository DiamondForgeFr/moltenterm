// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// The clock of these tests is a value they move: nothing here waits on wall time, whatever the load of the machine.
type clock struct {
	lock sync.Mutex
	now  time.Time
}

func (c *clock) Now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.now
}

func (c *clock) Add(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.now = c.now.Add(d)
}

var epoch = time.Date(2026, time.December, 20, 9, 0, 0, 0, time.UTC)

const (
	testRepo = "example/shop"
	// Every secret of these tests is made of pieces, so no scanner reads one in the source.
	fakeAwsKey    = "AKIA" + "IOSFODNN7EXAMPLE"
	fakeSlack     = "xoxb" + "-123456789012-abcdefghijkl"
	fakeStripe    = "sk_" + "live_" + "abcdefghij1234567890"
	fakeJwtHead   = "eyJhbGciOi" + "JIUzI1NiJ9"
	fakePemHead   = "-----BEGIN " + "PRIVATE KEY-----"
	fakeOpaque    = "q8Zr4Tn2Lx9Vb6Hc3Jd5Kf7Mg1Pw0Sa8Ye2Ru4Io6Uh"
	fakeMailbox   = "someone" + "@example.test"
	fakeLinkHttp  = "https://" + "evil.example/approve"
	fakeMentionAt = "@" + "reviewer-bot"
)

func ghToken() string {
	return "ghp_" + strings.Repeat("a1B2", 9)
}

type fakePr struct {
	title        string
	body         string
	head         string
	headRef      string
	state        string
	commits      []ghCommit
	closing      []int
	changedFiles int
	additions    int
	deletions    int
	fork         bool
	// forkUnsaid: gh's answer does not say whether the head is in a fork.
	forkUnsaid bool
	draft      bool
}

// fakeGh answers gh's calls from fixtures the test changes between runs, and counts them.
type fakeGh struct {
	lock   sync.Mutex
	prs    map[int]*fakePr
	issues map[int]*ghIssue
	files  map[int][]ghFile
	// parts: the answer of the sub-tickets query, nil for an error.
	parts []byte
	// fail: a command ("pr", "issue", "files", "graphql") that answers this error.
	fail map[string]error
	// hold keeps the read of a pull request going until it is closed or the call's context ends.
	hold chan struct{}
	// holdFiles keeps the read of the changed files going the same way, and filesAt gets a token each time one arrives: a
	// run that is at the diff has taken its place in the cap.
	holdFiles chan struct{}
	filesAt   chan struct{}
	log       []string
}

func headOf(n int) string {
	return fmt.Sprintf("%040x", 0xabc000+n)
}

func makeGh() *fakeGh {
	return &fakeGh{prs: map[int]*fakePr{}, issues: map[int]*ghIssue{}, files: map[int][]ghFile{}, fail: map[string]error{}}
}

func (g *fakeGh) prLocked(n int) *fakePr {
	p := g.prs[n]
	if p == nil {
		p = &fakePr{
			title: fmt.Sprintf("fix(#41): the checkout total of pull request %d", n), head: headOf(n), headRef: "fix/41-checkout-total", state: "OPEN",
			body:    "The total of a cart was added twice at checkout.\n\nTests: added one.",
			commits: []ghCommit{{MessageHeadline: "fix(#41): count the cart total once", MessageBody: "The loop and the sum both added the items."}},
			closing: []int{41}, changedFiles: 3, additions: 30, deletions: 4,
		}
		g.prs[n] = p
	}
	return p
}

// update changes what gh answers.
func (g *fakeGh) update(change func(g *fakeGh)) {
	g.lock.Lock()
	defer g.lock.Unlock()
	change(g)
}

// deliverAPart makes a pull request one that GitHub says closes nothing (it is not into the default branch, or its body
// says "Part of"), for the ticket the window names.
func deliverAPart(g *fakeGh, pr int, ticket int) {
	p := g.prLocked(pr)
	p.closing = nil
	p.body = fmt.Sprintf("Part of #%d.\n\nThe first step of the total fix.", ticket)
}

func (g *fakeGh) calls() []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return append([]string(nil), g.log...)
}

func (g *fakeGh) count(prefix string) int {
	n := 0
	for _, call := range g.calls() {
		if strings.HasPrefix(call, prefix) {
			n++
		}
	}
	return n
}

func (g *fakeGh) run(ctx context.Context, _ string, args ...string) ([]byte, error) {
	g.lock.Lock()
	hold, holdFiles, filesAt := g.hold, g.holdFiles, g.filesAt
	g.lock.Unlock()
	if hold != nil && len(args) > 0 && args[0] == "pr" {
		select {
		case <-hold:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if holdFiles != nil && len(args) > 1 && args[0] == "api" && strings.HasPrefix(args[1], "repos/") {
		filesAt <- struct{}{}
		select {
		case <-holdFiles:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	g.log = append(g.log, strings.Join(args, " "))
	switch {
	case len(args) >= 3 && args[0] == "pr" && args[1] == "view":
		if err := g.fail["pr"]; err != nil {
			return nil, err
		}
		n, _ := strconv.Atoi(args[2])
		return g.prAnswer(n)
	case len(args) >= 3 && args[0] == "issue" && args[1] == "view":
		if err := g.fail["issue"]; err != nil {
			return nil, err
		}
		n, _ := strconv.Atoi(args[2])
		issue := g.issues[n]
		if issue == nil {
			issue = &ghIssue{Number: n, Title: fmt.Sprintf("The checkout total is wrong (%d)", n), Body: "Customers see a total twice as large as their cart.\n\n- The total matches the cart.", State: "OPEN", Labels: []ghLabel{{Name: "bug"}}}
		}
		return json.Marshal(issue)
	case len(args) >= 2 && args[0] == "api" && strings.HasPrefix(args[1], "repos/"):
		if err := g.fail["files"]; err != nil {
			return nil, err
		}
		return g.filesAnswer(args[1])
	case len(args) >= 2 && args[0] == "api" && args[1] == "graphql":
		if err := g.fail["graphql"]; err != nil {
			return nil, err
		}
		if g.parts == nil {
			return nil, errors.New("gh api graphql: no sub-tickets")
		}
		return g.parts, nil
	}
	return nil, fmt.Errorf("the fake gh does not know %v", args)
}

func (g *fakeGh) prAnswer(n int) ([]byte, error) {
	p := g.prLocked(n)
	closing := []map[string]any{}
	for _, c := range p.closing {
		closing = append(closing, map[string]any{"number": c, "repository": map[string]any{"name": "shop", "owner": map[string]any{"login": "example"}}})
	}
	answer := map[string]any{
		"number": n, "title": p.title, "body": p.body, "state": p.state, "isDraft": p.draft, "headRefOid": p.head,
		"headRefName": p.headRef, "baseRefName": "develop", "commits": p.commits,
		"closingIssuesReferences": closing, "changedFiles": p.changedFiles, "additions": p.additions, "deletions": p.deletions,
	}
	if !p.forkUnsaid {
		answer["isCrossRepository"] = p.fork
	}
	return json.Marshal(answer)
}

func pageOf(path string) (int, int) {
	var perPage, page int
	query := path[strings.Index(path, "?")+1:]
	for _, kv := range strings.Split(query, "&") {
		key, value, _ := strings.Cut(kv, "=")
		switch key {
		case "per_page":
			perPage, _ = strconv.Atoi(value)
		case "page":
			page, _ = strconv.Atoi(value)
		}
	}
	return perPage, page
}

func (g *fakeGh) filesAnswer(path string) ([]byte, error) {
	var n int
	if _, err := fmt.Sscanf(path, "repos/"+testRepo+"/pulls/%d/files", &n); err != nil {
		return nil, fmt.Errorf("unexpected files path %q", path)
	}
	files := g.files[n]
	if files == nil {
		files = defaultFiles()
	}
	perPage, page := pageOf(path)
	lo, hi := (page-1)*perPage, page*perPage
	if lo > len(files) {
		lo = len(files)
	}
	if hi > len(files) {
		hi = len(files)
	}
	return json.Marshal(files[lo:hi])
}

func patchOf(lines ...string) string {
	return "@@ -1,3 +1,4 @@\n" + strings.Join(lines, "\n")
}

func defaultFiles() []ghFile {
	return []ghFile{
		{Filename: "docs/cart.md", Status: "modified", Additions: 2, Deletions: 0, Patch: patchOf("+The total counts each item once.")},
		{Filename: "package-lock.json", Status: "modified", Additions: 400, Deletions: 300, Patch: patchOf("+  \"lockfileVersion\": 3,")},
		{Filename: "src/cart/total.test.ts", Status: "added", Additions: 12, Deletions: 0, Patch: patchOf("+it(\"counts the items once\", () => {", "+    expect(total(cart)).toBe(30);", "+});")},
		{Filename: "src/cart/total.ts", Status: "modified", Additions: 6, Deletions: 4, Patch: patchOf(" export function total(cart: Cart) {", "-    return sum(cart.items) + sum(cart.items);", "+    return sum(cart.items);", " }")},
		{Filename: ".env.production", Status: "modified", Additions: 1, Deletions: 1, Patch: patchOf("-API_KEY=old", "+API_KEY=new")},
		{Filename: "assets/logo.png", Status: "added", Additions: 0, Deletions: 0},
	}
}

// fakeAgent stands for the project's coding agent in its text-only form: it records every prompt, answers from answer
// (a valid explanation in the prompt's language by default), and holds a run while hold is open.
type fakeAgent struct {
	lock    sync.Mutex
	prompts []string
	agents  []string
	answer  func(prompt string) ([]byte, error)
	hold    chan struct{}
	started chan struct{}
}

func makeAgent() *fakeAgent {
	return &fakeAgent{started: make(chan struct{}, 64)}
}

const (
	validEnglish = `{"title":"The cart total is counted once","goal":"Customers saw their cart total counted twice at checkout.","done":"The total now adds each item one time, so the amount matches the cart.","tech":{"cause":"The total helper summed the items once in the loop and once again after it.","fix":"The second sum was removed.","tests":"A new test checks a cart of three items against its expected total."}}`
	validFrench  = `{"title":"Le total du panier est compté une fois","goal":"Les clients voyaient le total de leur panier compté deux fois à la caisse.","done":"Le total additionne maintenant chaque article une seule fois, donc le montant correspond au panier.","tech":{"cause":"L'aide du total sommait les articles dans la boucle puis encore après.","fix":"La seconde somme a été retirée.","tests":"Un nouveau test vérifie un panier de trois articles."}}`
)

func (a *fakeAgent) run(ctx context.Context, agent string, prompt string) ([]byte, error) {
	a.lock.Lock()
	a.prompts = append(a.prompts, prompt)
	a.agents = append(a.agents, agent)
	hold, answer := a.hold, a.answer
	a.lock.Unlock()
	a.started <- struct{}{}
	if hold != nil {
		select {
		case <-hold:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if answer != nil {
		return answer(prompt)
	}
	if strings.Contains(prompt, "in French") {
		return []byte(validFrench), nil
	}
	return []byte(validEnglish), nil
}

// holdRuns keeps every run going until the returned function is called, which a failing test's cleanup does as well: a run
// held forever would wait for its timeout.
func (a *fakeAgent) holdRuns(t *testing.T) func() {
	t.Helper()
	hold := make(chan struct{})
	a.lock.Lock()
	a.hold = hold
	a.lock.Unlock()
	var once sync.Once
	release := func() { once.Do(func() { close(hold) }) }
	t.Cleanup(release)
	return release
}

// drain forgets the runs that started so far: the next token of started is the next run's.
func (a *fakeAgent) drain() {
	for {
		select {
		case <-a.started:
		default:
			return
		}
	}
}

func (a *fakeAgent) count() int {
	a.lock.Lock()
	defer a.lock.Unlock()
	return len(a.prompts)
}

func (a *fakeAgent) last() string {
	a.lock.Lock()
	defer a.lock.Unlock()
	if len(a.prompts) == 0 {
		return ""
	}
	return a.prompts[len(a.prompts)-1]
}

func (a *fakeAgent) setAnswer(answer func(prompt string) ([]byte, error)) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.answer = answer
}

type fixture struct {
	t     *testing.T
	svc   *Service
	gh    *fakeGh
	agent *fakeAgent
	clock *clock
	dir   string

	lock      sync.Mutex
	agentName string
	// turnedOff: the developer set review:explainpr to false; unset, which is the fixture's start, is on.
	turnedOff bool
	stored    StoreFile
	saves     int
	signals   []Signal
	uses      []string
}

type fixtureOption func(env *Env)

// makeFixture is a developer with a project whose coding agent can write, and the explanations as they are left unset: on.
func makeFixture(t *testing.T, options ...fixtureOption) *fixture {
	t.Helper()
	f := &fixture{t: t, gh: makeGh(), agent: makeAgent(), clock: &clock{now: epoch}, dir: t.TempDir(), agentName: "claude"}
	env := Env{
		Now:      f.clock.Now,
		Gh:       f.gh.run,
		ValidDir: func(string) bool { return true },
		Agent: func(string) string {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.agentName
		},
		ExplainOn: func() bool {
			f.lock.Lock()
			defer f.lock.Unlock()
			return !f.turnedOff
		},
		RunPrint: f.agent.run,
		RecordUse: func(agent string, _ time.Time, _ time.Duration) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.uses = append(f.uses, agent)
		},
		Publish: func(sig Signal) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.signals = append(f.signals, sig)
		},
		Load: func() StoreFile {
			f.lock.Lock()
			defer f.lock.Unlock()
			return f.stored
		},
		Save: func(file StoreFile) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.stored = file
			f.saves++
		},
		Nonce: func() string { return "n0nce" },
	}
	for _, option := range options {
		option(&env)
	}
	f.svc = MakeService(env)
	// A run still going when a test ends writes into folders that are gone: wait for it first.
	t.Cleanup(f.svc.waitIdle)
	return f
}

// holdGh keeps the read of a pull request waiting at GitHub until the returned function is called, which a failing test's
// cleanup does as well.
func (f *fixture) holdGh(t *testing.T) func() {
	t.Helper()
	hold := make(chan struct{})
	f.gh.update(func(g *fakeGh) { g.hold = hold })
	var once sync.Once
	release := func() { once.Do(func() { close(hold) }) }
	t.Cleanup(release)
	return release
}

// holdFiles keeps the read of the changed files of a run waiting at GitHub until the returned function is called, which a
// failing test's cleanup does as well. Each run that arrives there leaves a token in the returned channel.
func (f *fixture) holdFiles(t *testing.T) (release func(), arrived <-chan struct{}) {
	t.Helper()
	hold := make(chan struct{})
	at := make(chan struct{}, 64)
	f.gh.update(func(g *fakeGh) { g.holdFiles, g.filesAt = hold, at })
	var once sync.Once
	release = func() { once.Do(func() { close(hold) }) }
	t.Cleanup(release)
	return release, at
}

// turnOn is the developer's click that turns the setting back on.
func (f *fixture) turnOn() {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.turnedOff = false
}

// tries are the tries counted ahead for a pull request's head in a language.
func (f *fixture) tries(n int, lang string) int {
	f.svc.lock.Lock()
	defer f.svc.lock.Unlock()
	pr := f.svc.prs[prKey{repo: testRepo, number: n}]
	if pr == nil {
		return 0
	}
	return pr.aheadTried(headOf(n), lang)
}

// turnOff is the developer's one click on the setting.
func (f *fixture) turnOff() {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.turnedOff = true
}

func (f *fixture) setAgent(name string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.agentName = name
}

func (f *fixture) store() StoreFile {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.stored
}

func (f *fixture) signalCount() int {
	f.lock.Lock()
	defer f.lock.Unlock()
	return len(f.signals)
}

// request is a window open on pull request 7 of the shop, in English, showing its first head.
func (f *fixture) request(over ...func(*GetRequest)) GetRequest {
	req := GetRequest{Dir: f.dir, Repo: testRepo, Number: 7, Lang: "en", HeadOid: headOf(7), Tickets: []int{41}}
	for _, o := range over {
		o(&req)
	}
	return req
}

func (f *fixture) get(over ...func(*GetRequest)) Explanation {
	return f.svc.Get(f.request(over...))
}

// getSettled asks, waits for the run the ask started, then looks again without asking for anything.
func (f *fixture) getSettled(over ...func(*GetRequest)) Explanation {
	f.t.Helper()
	f.svc.Get(f.request(over...))
	f.svc.waitIdle()
	req := f.request(over...)
	req.Auto, req.Explain = false, false
	return f.svc.Get(req)
}

func auto(req *GetRequest)    { req.Auto = true }
func explain(req *GetRequest) { req.Explain = true }
func inFrench(req *GetRequest) {
	req.Lang = "fr"
}

func onPr(number int) func(*GetRequest) {
	return func(req *GetRequest) {
		req.Number = number
		req.HeadOid = headOf(number)
	}
}

func onHead(head string) func(*GetRequest) {
	return func(req *GetRequest) { req.HeadOid = head }
}
