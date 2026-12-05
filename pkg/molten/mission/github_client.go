// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The one door of wavesrv to GitHub (#2850). Every `gh` the app starts goes through a GithubClient, which does three
// things for the reads and leaves the writes alone:
//   - Identical reads in flight run once; the others wait for the answer (a Mission panel, the Reviews report and Upcoming
//     ask the same things at the same time).
//   - A `gh api` GET is a conditional request: the answer's ETag is kept, the next ask sends it back in If-None-Match,
//     and GitHub's 304 costs no quota and returns the kept body.
//   - Every `gh api` answer feeds the shared quota budget (github_quota.go), which spaces the reads out when little is
//     left.
const (
	githubEtagEntries = 256
	githubEtagBytes   = 32 << 20
	githubEtagBodyMax = 4 << 20
)

// GithubStats counts what the client did, for the tests and the diagnostics.
type GithubStats struct {
	// Started: the gh programs the client started.
	Started int
	// Shared: reads answered by an identical read already in flight.
	Shared int
	// NotModified: conditional reads GitHub answered 304, served from the kept body.
	NotModified int
	// Waited: reads that waited for their turn on the quota budget.
	Waited int
	// Refused: reads not started because the budget said no.
	Refused int
}

type githubFlight struct {
	done chan struct{}
	out  []byte
	err  error
	// The leader's own context ended: a waiter whose context lives asks again instead of taking that failure.
	abandoned bool
}

type githubEtag struct {
	etag string
	body []byte
	at   time.Time
}

var (
	githubClientOnce  sync.Once
	githubClientValue *GithubClient
)

type runsDirectKey struct{}

// runsDirect tells ExecRunnerInput the call comes from the GithubClient: it runs the program itself.
func runsDirect(ctx context.Context) bool {
	direct, _ := ctx.Value(runsDirectKey{}).(bool)
	return direct
}

// sharedGithubClient is the one client of the process: ExecRunnerInput sends every gh call through it.
func sharedGithubClient() *GithubClient {
	githubClientOnce.Do(func() {
		githubClientValue = MakeGithubClient(func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
			return ExecRunnerInput(context.WithValue(ctx, runsDirectKey{}, true), dir, nil, name, args...)
		})
	})
	return githubClientValue
}

type GithubClient struct {
	inner  Runner
	budget *githubBudget
	now    func() time.Time

	lock      sync.Mutex
	flights   map[string]*githubFlight
	etags     map[string]*githubEtag
	etagBytes int
	workflows map[string]*ghWorkflowNames
	stats     GithubStats
}

func MakeGithubClient(inner Runner) *GithubClient {
	return &GithubClient{inner: inner, budget: makeGithubBudget(), now: time.Now,
		flights: map[string]*githubFlight{}, etags: map[string]*githubEtag{}, workflows: map[string]*ghWorkflowNames{}}
}

// Run is a Runner: a call to any program but gh goes to the inner runner as it is.
func (g *GithubClient) Run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name != "gh" {
		return g.inner(ctx, dir, name, args...)
	}
	call := classifyGhCall(args)
	if !call.readOnly {
		return g.start(ctx, dir, args)
	}
	return g.single(ctx, call.key(ctx, dir), func() ([]byte, error) { return g.read(ctx, dir, call) })
}

func (g *GithubClient) Stats() GithubStats {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.stats
}

func (g *GithubClient) count(change func(stats *GithubStats)) {
	g.lock.Lock()
	defer g.lock.Unlock()
	change(&g.stats)
}

func (g *GithubClient) start(ctx context.Context, dir string, args []string) ([]byte, error) {
	g.count(func(stats *GithubStats) { stats.Started++ })
	return g.inner(ctx, dir, "gh", args...)
}

// joinFlight says whether the caller leads the read: the first of identical reads does, the others wait on its flight.
func (g *GithubClient) joinFlight(key string) (*githubFlight, bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	if flight := g.flights[key]; flight != nil {
		g.stats.Shared++
		return flight, false
	}
	flight := &githubFlight{done: make(chan struct{})}
	g.flights[key] = flight
	return flight, true
}

func (g *GithubClient) landFlight(key string, flight *githubFlight, out []byte, err error, abandoned bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	delete(g.flights, key)
	flight.out, flight.err, flight.abandoned = out, err, abandoned
	close(flight.done)
}

func (g *GithubClient) unshare() {
	g.count(func(stats *GithubStats) { stats.Shared-- })
}

// lead runs the read of a flight. A panic of the read still lands the flight (as abandoned, so the readers waiting on it
// ask again) before it goes on.
func (g *GithubClient) lead(ctx context.Context, key string, flight *githubFlight, read func() ([]byte, error)) ([]byte, error) {
	landed := false
	defer func() {
		if !landed {
			g.landFlight(key, flight, nil, nil, true)
		}
	}()
	out, err := read()
	landed = true
	g.landFlight(key, flight, out, err, err != nil && ctx.Err() != nil)
	return out, err
}

func (g *GithubClient) single(ctx context.Context, key string, read func() ([]byte, error)) ([]byte, error) {
	for {
		flight, leader := g.joinFlight(key)
		if leader {
			return g.lead(ctx, key, flight, read)
		}
		select {
		case <-flight.done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		if flight.abandoned && ctx.Err() == nil {
			g.unshare()
			continue
		}
		return append([]byte(nil), flight.out...), flight.err
	}
}

// read runs one read: the budget lets it through, then it goes out as a conditional request when it is a REST GET.
func (g *GithubClient) read(ctx context.Context, dir string, call ghCall) ([]byte, error) {
	waited, err := g.budget.admit(ctx, call.host, call.resource)
	if err != nil {
		g.count(func(stats *GithubStats) { stats.Refused++ })
		return nil, err
	}
	if waited {
		g.count(func(stats *GithubStats) { stats.Waited++ })
	}
	if list, ok := parseGhRunList(call.args); ok {
		return g.runList(ctx, dir, list, call.args)
	}
	if !call.headers {
		return g.start(ctx, dir, call.args)
	}
	return g.readWithHeaders(ctx, dir, call)
}

func (g *GithubClient) readWithHeaders(ctx context.Context, dir string, call ghCall) ([]byte, error) {
	key := call.key(ctx, dir)
	var kept *githubEtag
	if call.rest {
		kept = g.keptEtag(key)
	}
	// The flags go last: the command and its endpoint stay the first arguments, where a reader of the process list (and a
	// test's fake gh) looks for them.
	args := append(append([]string{}, call.args...), "-i")
	if kept != nil {
		args = append(args, "-H", "If-None-Match: "+kept.etag)
	}
	out, err := g.start(ctx, dir, args)
	err = namedAsAsked(err, args, call.args)
	answer := parseGhAnswer(out)
	if !answer.ok {
		return out, err
	}
	g.budget.observe(call.host, answer.header)
	if answer.status == http.StatusNotModified && kept != nil {
		g.count(func(stats *GithubStats) { stats.NotModified++ })
		return append([]byte(nil), kept.body...), nil
	}
	if err == nil && call.rest && answer.status >= 200 && answer.status < 300 {
		if etag := answer.header.Get("Etag"); etag != "" {
			g.keepEtag(key, etag, answer.body)
		}
	}
	return answer.body, err
}

func (g *GithubClient) keptEtag(key string) *githubEtag {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.etags[key]
}

func (g *GithubClient) keepEtag(key string, etag string, body []byte) {
	if len(body) > githubEtagBodyMax {
		return
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	if prev := g.etags[key]; prev != nil {
		g.etagBytes -= len(prev.body)
	}
	g.etags[key] = &githubEtag{etag: etag, body: append([]byte(nil), body...), at: g.now()}
	g.etagBytes += len(body)
	for len(g.etags) > githubEtagEntries || g.etagBytes > githubEtagBytes {
		oldest := ""
		for name, entry := range g.etags {
			if oldest == "" || entry.at.Before(g.etags[oldest].at) {
				oldest = name
			}
		}
		g.etagBytes -= len(g.etags[oldest].body)
		delete(g.etags, oldest)
	}
}

// askedError is a failure of the command line the caller asked for, not of the one the client ran in its place: the
// text names the caller's arguments, the cause stays reachable.
type askedError struct {
	text  string
	cause error
}

func (e *askedError) Error() string { return e.text }

func (e *askedError) Unwrap() error { return e.cause }

// namedAsAsked rewrites the arguments an error names, from the ones the client ran (with --include and
// If-None-Match) to the ones the caller asked for.
func namedAsAsked(err error, ran []string, asked []string) error {
	if err == nil {
		return nil
	}
	ranText, askedText := "gh "+strings.Join(ran, " "), "gh "+strings.Join(asked, " ")
	if text := err.Error(); strings.HasPrefix(text, ranText) {
		return &askedError{text: askedText + strings.TrimPrefix(text, ranText), cause: err}
	}
	return err
}

// ghAnswer is what `gh api --include` prints: the status line, the headers, an empty line, the body.
type ghAnswer struct {
	ok     bool
	status int
	header http.Header
	body   []byte
}

func parseGhAnswer(out []byte) ghAnswer {
	if !bytes.HasPrefix(out, []byte("HTTP/")) {
		return ghAnswer{}
	}
	end, gap := bytes.Index(out, []byte("\r\n\r\n")), 4
	if end < 0 {
		end, gap = bytes.Index(out, []byte("\n\n")), 2
	}
	if end < 0 {
		return ghAnswer{}
	}
	lines := strings.Split(string(out[:end]), "\n")
	status := strings.Fields(lines[0])
	if len(status) < 2 {
		return ghAnswer{}
	}
	code, err := strconv.Atoi(status[1])
	if err != nil {
		return ghAnswer{}
	}
	header := http.Header{}
	for _, line := range lines[1:] {
		name, value, found := strings.Cut(strings.TrimRight(line, "\r"), ":")
		if found {
			header.Add(name, strings.TrimSpace(value))
		}
	}
	return ghAnswer{ok: true, status: code, header: header, body: out[end+gap:]}
}

// ghCall is what the client knows about a gh command line: whether it only reads, which quota it counts in and whether
// its answer can carry headers.
type ghCall struct {
	args     []string
	readOnly bool
	// rest: a `gh api` GET that can be conditional.
	rest bool
	// headers: a `gh api` call whose answer can be asked with its headers (--include).
	headers  bool
	resource string
	host     string
}

func (c ghCall) key(ctx context.Context, dir string) string {
	var key strings.Builder
	key.WriteString(dir)
	for _, kv := range runEnvOf(ctx) {
		key.WriteByte(0)
		key.WriteString(kv)
	}
	for _, arg := range c.args {
		key.WriteByte(0)
		key.WriteString(arg)
	}
	return key.String()
}

// The gh commands that only read, by command and subcommand.
var ghReadOnlyCommands = map[string]map[string]string{
	"pr":       {"list": GithubResourceGraphql, "view": GithubResourceGraphql, "status": GithubResourceGraphql, "checks": GithubResourceGraphql, "diff": GithubResourceCore},
	"issue":    {"list": GithubResourceGraphql, "view": GithubResourceGraphql, "status": GithubResourceGraphql},
	"run":      {"list": GithubResourceCore, "view": GithubResourceCore},
	"release":  {"list": GithubResourceGraphql, "view": GithubResourceCore},
	"repo":     {"view": GithubResourceGraphql, "list": GithubResourceGraphql},
	"workflow": {"list": GithubResourceCore, "view": GithubResourceCore},
	"label":    {"list": GithubResourceGraphql},
}

// A flag that makes a read something else: a browser opened, a command that waits for the end of a run.
var ghNotAReadFlags = map[string]bool{"--web": true, "-w": true, "--watch": true}

func classifyGhCall(args []string) ghCall {
	if len(args) == 0 {
		return ghCall{args: args}
	}
	if args[0] == "api" {
		return classifyGhApi(args)
	}
	call := ghCall{args: args}
	if len(args) < 2 {
		return call
	}
	resource, ok := ghReadOnlyCommands[args[0]][args[1]]
	if !ok {
		return call
	}
	for i, arg := range args[2:] {
		if ghNotAReadFlags[arg] {
			return call
		}
		if (arg == "--repo" || arg == "-R") && i+3 < len(args) {
			call.host = ghRepoHost(args[i+3])
		}
	}
	call.readOnly = true
	call.resource = resource
	return call
}

// ghRepoHost is the host of a --repo value: HOST/OWNER/REPO names it, OWNER/REPO means github.com.
func ghRepoHost(repo string) string {
	parts := strings.Split(repo, "/")
	if len(parts) == 3 {
		return parts[0]
	}
	return ""
}

// The `gh api` flags that take a value, and the ones that do not. Any other flag is a command line the client does not
// know, which runs as it is.
var ghApiValueFlags = map[string]bool{"-X": true, "--method": true, "-H": true, "--header": true, "-f": true, "--raw-field": true,
	"-F": true, "--field": true, "--hostname": true, "--input": true, "-q": true, "--jq": true, "-t": true, "--template": true,
	"--cache": true, "-p": true, "--preview": true}
var ghApiPlainFlags = map[string]bool{"-i": true, "--include": true, "--paginate": true, "--silent": true, "--slurp": true, "--verbose": true}

// The flags that change what `gh api` prints, so the answer cannot be read back with its headers.
var ghApiShapingFlags = map[string]bool{"-i": true, "--include": true, "--paginate": true, "--silent": true, "--slurp": true,
	"--verbose": true, "--input": true, "-q": true, "--jq": true, "-t": true, "--template": true, "--cache": true}

func classifyGhApi(args []string) ghCall {
	call := ghCall{args: args}
	method, endpoint, query := "", "", ""
	hasFields, shaped := false, false
	for i := 1; i < len(args); i++ {
		name, value, hasValue := strings.Cut(args[i], "=")
		switch {
		case ghApiValueFlags[name]:
			if !hasValue {
				i++
				if i >= len(args) {
					return call
				}
				value = args[i]
			}
			switch name {
			case "-X", "--method":
				method = strings.ToUpper(value)
			case "-f", "--raw-field", "-F", "--field":
				hasFields = true
				if key, text, found := strings.Cut(value, "="); found && key == "query" {
					query = text
				}
			case "--hostname":
				call.host = value
			}
			shaped = shaped || ghApiShapingFlags[name]
		case ghApiPlainFlags[name]:
			shaped = shaped || ghApiShapingFlags[name]
		case strings.HasPrefix(args[i], "-"):
			return call
		case endpoint == "":
			endpoint = args[i]
		default:
			return call
		}
	}
	if endpoint == "" {
		return call
	}
	graphql := strings.Trim(endpoint, "/") == "graphql"
	switch {
	case graphql:
		text := strings.TrimSpace(query)
		call.readOnly = strings.HasPrefix(text, "query") || strings.HasPrefix(text, "{")
		call.resource = GithubResourceGraphql
	case method == "GET" || (method == "" && !hasFields):
		call.readOnly = true
		call.resource = GithubResourceCore
		if strings.HasPrefix(strings.Trim(endpoint, "/"), "search/") {
			call.resource = GithubResourceSearch
		}
		if strings.Trim(endpoint, "/") == "rate_limit" {
			call.resource = ""
		}
	}
	if !call.readOnly {
		call.resource = ""
	}
	call.headers = call.readOnly && !shaped
	call.rest = call.headers && !graphql
	return call
}
