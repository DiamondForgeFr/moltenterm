// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeGhApi is a gh that logs its calls and answers `gh api --include` as GitHub does: an ETag, the quota headers, and a
// 304 (which gh reports as a failure) when If-None-Match carries the ETag it holds.
type fakeGhApi struct {
	lock      sync.Mutex
	calls     [][]string
	etag      string
	body      string
	limit     int
	remaining int
	reset     time.Time
	resource  string
	// Not an `api` call, or none of its business: what the other commands print.
	other func(args []string) ([]byte, error)
}

func (f *fakeGhApi) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls = append(f.calls, append([]string{dir}, args...))
	if args[0] != "api" {
		if f.other != nil {
			return f.other(args)
		}
		return nil, nil
	}
	sent := ""
	for i, arg := range args {
		if arg == "-H" && i+1 < len(args) {
			sent = strings.TrimPrefix(args[i+1], "If-None-Match: ")
		}
	}
	notModified := sent != "" && sent == f.etag
	if !notModified {
		f.remaining--
	}
	headers := fmt.Sprintf("Etag: %s\r\nX-Ratelimit-Limit: %d\r\nX-Ratelimit-Remaining: %d\r\nX-Ratelimit-Reset: %d\r\nX-Ratelimit-Resource: %s\r\n\r\n",
		f.etag, f.limit, f.remaining, f.reset.Unix(), f.resource)
	if notModified {
		return []byte("HTTP/1.1 304 Not Modified\n" + headers), errors.New("gh " + strings.Join(args, " ") + ": gh: HTTP 304")
	}
	return []byte("HTTP/1.1 200 OK\n" + headers + f.body), nil
}

func (f *fakeGhApi) change(etag string, body string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.etag, f.body = etag, body
}

func (f *fakeGhApi) callLines() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	rtn := []string{}
	for _, call := range f.calls {
		rtn = append(rtn, strings.Join(call[1:], " "))
	}
	return rtn
}

func makeFakeGhApi() *fakeGhApi {
	return &fakeGhApi{etag: `W/"v1"`, body: `[{"number":1}]`, limit: 5000, remaining: 4000, reset: time.Now().Add(time.Hour), resource: GithubResourceCore}
}

// testdata/github holds what gh printed or was answered (see its README): *.response.json is a GitHub answer and
// *.gh.json is what gh 2.106.0 printed for it when it asked for the fields the panels read.
func readGithubTestdata(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "github", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func sameJson(t *testing.T, got []byte, want []byte) {
	t.Helper()
	var gotValue, wantValue any
	if err := json.Unmarshal(got, &gotValue); err != nil {
		t.Fatalf("what the collector keeps is not JSON: %v\n%s", err, got)
	}
	if err := json.Unmarshal(want, &wantValue); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(gotValue, wantValue) {
		t.Fatalf("not what gh prints\n got: %s\nwant: %s", got, want)
	}
}

func TestParseGhAnswerReadsWhatGhPrints(t *testing.T) {
	t.Parallel()
	// gh prints the status line with \n and each header with \r\n; git keeps the fixtures with \n (.gitattributes), so
	// both forms are read.
	for name, form := range map[string]func(string) string{
		"as stored": func(text string) string { return text },
		"as gh prints it": func(text string) string {
			status, headers, _ := strings.Cut(text, "\n")
			return status + "\n" + strings.ReplaceAll(headers, "\n", "\r\n")
		},
	} {
		ok := form(string(readGithubTestdata(t, "api_include_200.txt")))
		answer := parseGhAnswer([]byte(ok))
		if !answer.ok || answer.status != http.StatusOK || answer.header.Get("Etag") != `W/"abc"` || string(answer.body) != `[{"number":1,"title":"1.0.1"}]` {
			t.Fatalf("the 200 answer of gh, %s: %+v", name, answer)
		}
		if answer.header.Get("X-Ratelimit-Remaining") != "4990" || answer.header.Get("X-Ratelimit-Resource") != "core" {
			t.Fatalf("quota headers, %s: %v", name, answer.header)
		}
		answer = parseGhAnswer([]byte(form(string(readGithubTestdata(t, "api_include_304.txt")))))
		if !answer.ok || answer.status != http.StatusNotModified || len(answer.body) != 0 || answer.header.Get("Etag") != `W/"abc"` {
			t.Fatalf("the 304 answer of gh, %s: %+v", name, answer)
		}
	}
	if got := parseGhAnswer([]byte(`[{"number":1}]`)); got.ok {
		t.Fatalf("a body without headers is no answer with headers: %+v", got)
	}
	if got := parseGhAnswer(nil); got.ok {
		t.Fatalf("nothing: %+v", got)
	}
}

func TestClassifyGhCall(t *testing.T) {
	t.Parallel()
	cases := []struct {
		args                    []string
		readOnly, headers, rest bool
		resource, host          string
	}{
		{[]string{"pr", "list", "--state", "open"}, true, false, false, GithubResourceGraphql, ""},
		{[]string{"pr", "list", "--repo", "ghe.example.com/a/b"}, true, false, false, GithubResourceGraphql, "ghe.example.com"},
		{[]string{"run", "list", "--limit", "30"}, true, false, false, GithubResourceCore, ""},
		{[]string{"pr", "ready", "12"}, false, false, false, "", ""},
		{[]string{"pr", "merge", "12"}, false, false, false, "", ""},
		{[]string{"run", "rerun", "5", "--failed"}, false, false, false, "", ""},
		{[]string{"pr", "view", "12", "--web"}, false, false, false, "", ""},
		{[]string{"pr", "checks", "12", "--watch"}, false, false, false, "", ""},
		{[]string{"issue", "create", "--title", "x"}, false, false, false, "", ""},
		{[]string{"api", "repos/{owner}/{repo}/milestones?state=open&per_page=20"}, true, true, true, GithubResourceCore, ""},
		{[]string{"api", "repos/a/b/milestones", "--hostname", "ghe.example.com"}, true, true, true, GithubResourceCore, "ghe.example.com"},
		{[]string{"api", "-X", "GET", "search/issues", "-f", "q=x"}, true, true, true, GithubResourceSearch, ""},
		{[]string{"api", "rate_limit"}, true, true, true, "", ""},
		{[]string{"api", "-X", "POST", "repos/a/b/statuses/abc", "-f", "state=success"}, false, false, false, "", ""},
		{[]string{"api", "-X", "PATCH", "repos/a/b/issues/1", "-f", "body=x"}, false, false, false, "", ""},
		{[]string{"api", "repos/a/b/issues", "-f", "title=x"}, false, false, false, "", ""},
		{[]string{"api", "--paginate", "repos/a/b/issues", "--jq", ".[]"}, true, false, false, GithubResourceCore, ""},
		{[]string{"api", "repos/a/b/pulls/1", "-i"}, true, false, false, GithubResourceCore, ""},
		{[]string{"api", "graphql", "-F", "owner={owner}", "-f", "query=query{viewer{login}}"}, true, true, false, GithubResourceGraphql, ""},
		{[]string{"api", "graphql", "-f", "query=mutation{addStar(input:{}){clientMutationId}}"}, false, false, false, "", ""},
		{[]string{"api", "graphql", "-F", "query=@file.graphql"}, false, false, false, "", ""},
		{[]string{"api", "--surprise", "repos/a/b"}, false, false, false, "", ""},
		{[]string{"api"}, false, false, false, "", ""},
		{[]string{"auth", "status"}, false, false, false, "", ""},
		{nil, false, false, false, "", ""},
	}
	for _, c := range cases {
		got := classifyGhCall(c.args)
		if got.readOnly != c.readOnly || got.headers != c.headers || got.rest != c.rest || got.resource != c.resource || got.host != c.host {
			t.Errorf("classify(%v) = readOnly %v headers %v rest %v resource %q host %q, want %v %v %v %q %q", c.args,
				got.readOnly, got.headers, got.rest, got.resource, got.host, c.readOnly, c.headers, c.rest, c.resource, c.host)
		}
	}
}

// A repeated call with no change gets a 304 and returns the cached body (#2850).
func TestConditionalReadReturnsTheKeptBodyOn304(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhApi()
	client := MakeGithubClient(gh.run)
	dir := t.TempDir()
	ask := func() string {
		out, err := client.Run(context.Background(), dir, "gh", "api", "repos/{owner}/{repo}/milestones?state=open&per_page=20")
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	if got := ask(); got != `[{"number":1}]` {
		t.Fatalf("first read: %q", got)
	}
	if got := ask(); got != `[{"number":1}]` {
		t.Fatalf("a 304 returns the kept body: %q", got)
	}
	if got := ask(); got != `[{"number":1}]` {
		t.Fatalf("and again: %q", got)
	}
	calls := gh.callLines()
	if len(calls) != 3 || strings.Contains(calls[0], "If-None-Match") || !strings.Contains(calls[1], `-H If-None-Match: W/"v1"`) || !strings.Contains(calls[2], `-H If-None-Match: W/"v1"`) {
		t.Fatalf("calls: %v", calls)
	}
	if got := client.Stats(); got.NotModified != 2 || got.Started != 3 {
		t.Fatalf("stats: %+v", got)
	}
	gh.lock.Lock()
	spent := 4000 - gh.remaining
	gh.lock.Unlock()
	if spent != 1 {
		t.Fatalf("only the first read counted against the quota, %d did", spent)
	}
}

func TestConditionalReadFollowsAChange(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhApi()
	client := MakeGithubClient(gh.run)
	dir := t.TempDir()
	ask := func() string {
		out, err := client.Run(context.Background(), dir, "gh", "api", "repos/a/b/milestones")
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	ask()
	ask()
	gh.change(`W/"v2"`, `[{"number":2}]`)
	if got := ask(); got != `[{"number":2}]` {
		t.Fatalf("a changed answer replaces the kept one: %q", got)
	}
	ask()
	calls := gh.callLines()
	if last := calls[len(calls)-1]; !strings.Contains(last, `If-None-Match: W/"v2"`) {
		t.Fatalf("the new ETag is the one sent: %v", calls)
	}
}

// What a read is kept under: the folder (gh reads its repository) and every argument.
func TestConditionalReadsAreKeptPerFolderAndArguments(t *testing.T) {
	t.Parallel()
	gh := makeFakeGhApi()
	client := MakeGithubClient(gh.run)
	one, two := t.TempDir(), t.TempDir()
	for _, call := range []struct{ dir, endpoint string }{{one, "repos/a/b/milestones"}, {two, "repos/a/b/milestones"}, {one, "repos/a/b/issues"}} {
		if _, err := client.Run(context.Background(), call.dir, "gh", "api", call.endpoint); err != nil {
			t.Fatal(err)
		}
	}
	for _, line := range gh.callLines() {
		if strings.Contains(line, "If-None-Match") {
			t.Fatalf("a read kept for another folder or endpoint was sent: %v", gh.callLines())
		}
	}
}

func TestAnErrorNamesTheArgumentsAskedAndNotTheOnesRun(t *testing.T) {
	t.Parallel()
	failing := func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		return []byte("HTTP/1.1 404 Not Found\nContent-Type: application/json\r\n\r\n{\"message\":\"Not Found\"}"), errors.New("gh " + strings.Join(args, " ") + ": gh: Not Found (HTTP 404)")
	}
	client := MakeGithubClient(failing)
	out, err := client.Run(context.Background(), t.TempDir(), "gh", "api", "repos/a/b/nothing")
	if err == nil || err.Error() != "gh api repos/a/b/nothing: gh: Not Found (HTTP 404)" {
		t.Fatalf("the error: %v", err)
	}
	if errors.Unwrap(err) == nil {
		t.Fatalf("the cause stays reachable: %v", err)
	}
	if string(out) != `{"message":"Not Found"}` {
		t.Fatalf("the body of a failed answer comes without its headers: %q", out)
	}
	missing := MakeGithubClient(func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		return nil, &MissingProgramError{Name: "gh"}
	})
	_, err = missing.Run(context.Background(), t.TempDir(), "gh", "api", "repos/a/b/nothing")
	var program *MissingProgramError
	if !errors.As(err, &program) {
		t.Fatalf("a missing gh stays a MissingProgramError: %T %v", err, err)
	}
}

// slowGh holds every call until it is released, and counts them.
type slowGh struct {
	lock     sync.Mutex
	started  int
	release  chan struct{}
	answer   string
	err      error
	started1 chan struct{}
}

func makeSlowGh(answer string) *slowGh {
	return &slowGh{release: make(chan struct{}), answer: answer, started1: make(chan struct{})}
}

func (s *slowGh) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	s.lock.Lock()
	s.started++
	first := s.started == 1
	s.lock.Unlock()
	if first {
		close(s.started1)
	}
	select {
	case <-s.release:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return []byte(s.answer), s.err
}

func (s *slowGh) startedCount() int {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.started
}

// Two identical calls in flight run once (#2850).
func TestIdenticalReadsInFlightRunOnce(t *testing.T) {
	t.Parallel()
	gh := makeSlowGh(`[{"number":7}]`)
	client := MakeGithubClient(gh.run)
	dir := t.TempDir()
	const askers = 5
	var wg sync.WaitGroup
	answers := make([]string, askers)
	errs := make([]error, askers)
	ask := func(i int) {
		defer wg.Done()
		out, err := client.Run(context.Background(), dir, "gh", "pr", "list", "--state", "open", "--json", "number")
		answers[i], errs[i] = string(out), err
	}
	wg.Add(1)
	go ask(0)
	<-gh.started1
	for i := 1; i < askers; i++ {
		wg.Add(1)
		go ask(i)
	}
	waitUntil(t, "the other askers to wait on the first", func() bool { return client.Stats().Shared == askers-1 })
	close(gh.release)
	wg.Wait()
	for i := range answers {
		if errs[i] != nil || answers[i] != `[{"number":7}]` {
			t.Fatalf("asker %d: %q, %v", i, answers[i], errs[i])
		}
	}
	if gh.startedCount() != 1 || client.Stats().Started != 1 {
		t.Fatalf("gh started %d times for %d identical reads", gh.startedCount(), askers)
	}
	out, err := client.Run(context.Background(), dir, "gh", "pr", "list", "--state", "open", "--json", "number")
	if err != nil || string(out) != `[{"number":7}]` || gh.startedCount() != 2 {
		t.Fatalf("a read once the first ended is a new read: %q, %v, %d starts", out, err, gh.startedCount())
	}
}

func TestReadsThatDifferRunApartAndWritesNeverShare(t *testing.T) {
	t.Parallel()
	gh := makeSlowGh(`ok`)
	client := MakeGithubClient(gh.run)
	dirA, dirB := t.TempDir(), t.TempDir()
	var wg sync.WaitGroup
	start := func(dir string, args ...string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			client.Run(context.Background(), dir, "gh", args...)
		}()
	}
	start(dirA, "pr", "list")
	start(dirB, "pr", "list")
	start(dirA, "pr", "list", "--state", "closed")
	start(dirA, "pr", "ready", "12")
	start(dirA, "pr", "ready", "12")
	waitUntil(t, "five calls to start", func() bool { return gh.startedCount() == 5 })
	close(gh.release)
	wg.Wait()
	if got := client.Stats(); got.Shared != 0 || got.Started != 5 {
		t.Fatalf("stats: %+v", got)
	}
}

// A reader whose context ended must not take the others' read with it.
func TestAWaiterAsksAgainWhenTheFirstReaderWasCanceled(t *testing.T) {
	t.Parallel()
	gh := makeSlowGh(`[{"number":9}]`)
	client := MakeGithubClient(gh.run)
	dir := t.TempDir()
	leaderCtx, cancel := context.WithCancel(context.Background())
	leaderDone := make(chan error, 1)
	go func() {
		_, err := client.Run(leaderCtx, dir, "gh", "pr", "list")
		leaderDone <- err
	}()
	<-gh.started1
	type result struct {
		out []byte
		err error
	}
	waiter := make(chan result, 1)
	go func() {
		out, err := client.Run(context.Background(), dir, "gh", "pr", "list")
		waiter <- result{out, err}
	}()
	waitUntil(t, "the second reader to wait on the first", func() bool { return client.Stats().Shared == 1 })
	cancel()
	if err := <-leaderDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("the canceled reader: %v", err)
	}
	waitUntil(t, "the second reader to ask again", func() bool { return gh.startedCount() == 2 })
	close(gh.release)
	got := <-waiter
	if got.err != nil || string(got.out) != `[{"number":9}]` {
		t.Fatalf("the second reader: %q, %v", got.out, got.err)
	}
	if client.Stats().Shared != 0 {
		t.Fatalf("a read that ran again is not a shared one: %+v", client.Stats())
	}
}

// A read that panics must not leave the readers waiting on it for ever.
func TestAFlightLandsEvenWhenItsReadPanics(t *testing.T) {
	t.Parallel()
	client := MakeGithubClient(nil)
	func() {
		defer func() {
			if recover() == nil {
				t.Error("the panic goes on")
			}
		}()
		client.single(context.Background(), "key", func() ([]byte, error) { panic("boom") })
	}()
	if len(client.flights) != 0 {
		t.Fatalf("a flight is left: %v", client.flights)
	}
	out, err := client.single(context.Background(), "key", func() ([]byte, error) { return []byte("ok"), nil })
	if err != nil || string(out) != "ok" {
		t.Fatalf("the next read of the key: %q, %v", out, err)
	}
}

func TestKeptEtagsAreBounded(t *testing.T) {
	t.Parallel()
	client := MakeGithubClient(nil)
	now := time.Unix(1000, 0)
	client.now = func() time.Time { now = now.Add(time.Second); return now }
	for i := 0; i < githubEtagEntries+40; i++ {
		client.keepEtag(fmt.Sprintf("key-%d", i), `W/"x"`, []byte("body"))
	}
	if len(client.etags) != githubEtagEntries {
		t.Fatalf("%d entries kept, the most is %d", len(client.etags), githubEtagEntries)
	}
	if client.keptEtag("key-0") != nil || client.keptEtag(fmt.Sprintf("key-%d", githubEtagEntries+39)) == nil {
		t.Fatal("the oldest entries go first")
	}
	client.keepEtag("huge", `W/"x"`, make([]byte, githubEtagBodyMax+1))
	if client.keptEtag("huge") != nil {
		t.Fatal("a body over the limit is not kept")
	}
	big := make([]byte, githubEtagBodyMax)
	for i := 0; i < githubEtagBytes/githubEtagBodyMax+3; i++ {
		client.keepEtag(fmt.Sprintf("big-%d", i), `W/"x"`, big)
	}
	if client.etagBytes > githubEtagBytes {
		t.Fatalf("%d bytes kept, the most is %d", client.etagBytes, githubEtagBytes)
	}
}
