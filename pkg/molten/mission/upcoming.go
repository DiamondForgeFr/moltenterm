// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The Reviews view's upcoming work and the agents on each branch (#712, FR-REV-022, DS-REV-015). Upcoming: the ticket
// branches (workflow.branchNaming) with commits ahead of the PR target and no open PR yet, local or on origin; a branch
// whose PR merged with nothing after its head is a leftover instead (#1088, upcoming_done.go). Agents:
// each running agent terminal placed in the worktree its folder belongs to, which names the branch it works on; a
// linked worktree on a ticket branch with recent activity and no agent terminal is reported as a background agent
// (an agent run inside another agent, a Claude Code worktree agent for instance), a heuristic the view says as
// "probably active". A linked worktree a running panel's sub-agent works in, by its own files (#1035), is that
// sub-agent's instead: its parent, tool, model, task and real state. The answer is cached per project: the view asks
// on each of its own refreshes, never on a timer.

const (
	UpcomingCommand = "moltenmissionupcoming"

	UpcomingAgentPanel      = "panel"
	UpcomingAgentBackground = "background"
	UpcomingAgentSubagent   = "subagent"

	upcomingMaxAge         = 20 * time.Second
	upcomingForcedInterval = 5 * time.Second
	upcomingTicketsMaxAge  = time.Minute
	upcomingGitTimeout     = 15 * time.Second
	upcomingGhTimeout      = 10 * time.Second
	// The newest candidate branches whose commits are counted; older ones are not listed.
	upcomingMaxBranches = 20
	// A linked worktree whose last commit or changed file is younger than this has a background agent, probably. Must
	// match BackgroundActivityMs in frontend/moltenterm-shell/reviews/reviews-upcoming-model.ts (#2879).
	BackgroundActivityWindow = 10 * time.Minute
	// The changed files of a worktree whose times are read, and the worktrees read, per answer.
	backgroundMaxFiles = 100
	backgroundMaxTrees = 12
	// The ended sub-agents tied to a card by their task only, the newest: a long lead session starts hundreds.
	upcomingMaxTaskAgents = 100

	ticketStateClosed = "CLOSED"
	ticketStatusDone  = "done"
)

var taskNumberRe = regexp.MustCompile(`(?i)(?:#|\bPR\s*)\d`)

var ticketStatusNameRe = regexp.MustCompile(`^[\p{L}\p{N} _-]{1,40}$`)

type UpcomingRequest struct {
	Dir   string `json:"dir"`
	Force bool   `json:"force,omitempty"`
}

type UpcomingBranch struct {
	Branch string `json:"branch"`
	Ticket int    `json:"ticket"`
	// Commits ahead of the PR target.
	Ahead int `json:"ahead"`
	// Remote: only on origin, no local branch.
	Remote   bool   `json:"remote,omitempty"`
	Worktree string `json:"worktree,omitempty"`
	// The branch's last commit, in Unix milliseconds.
	CommitAt int64  `json:"commitat,omitempty"`
	Title    string `json:"title,omitempty"`
	Url      string `json:"url,omitempty"`
	// The ticket's board Status as named on the board, "" when unknown (no project scope, not on a board).
	Status string `json:"status,omitempty"`
	// AfterPr: the branch's PR closed in the window (#1088), merged or not (AfterState, UpcomingAfter…); AfterCount: the
	// branch's commits after that PR's head, -1 when git cannot count them.
	AfterPr    int    `json:"afterpr,omitempty"`
	AfterState string `json:"afterstate,omitempty"`
	AfterCount int    `json:"aftercount,omitempty"`
}

// BranchAgent is an agent working on a branch: a terminal's (Kind panel, BlockId set) or, probably, a background one.
type BranchAgent struct {
	Branch    string `json:"branch"`
	Worktree  string `json:"worktree"`
	Kind      string `json:"kind"`
	BlockId   string `json:"blockid,omitempty"`
	Agent     string `json:"agent,omitempty"`
	FirstName string `json:"firstname,omitempty"`
	// Started: since when a panel is on the branch (#1841: never before it entered the worktree, the worktree or the
	// branch existed), a sub-agent's run start, in Unix milliseconds.
	Started int64 `json:"started,omitempty"`
	// Visiting (#1841): a panel whose session only ran commands in the worktree and wrote nothing there since it came;
	// it does not work on the branch.
	Visiting bool `json:"visiting,omitempty"`
	// ActiveAt: a background agent's last sign of activity, in Unix milliseconds.
	ActiveAt int64 `json:"activeat,omitempty"`
	// ParentBlockId: the panel agent that probably started a background agent, when one stands out.
	ParentBlockId   string `json:"parentblockid,omitempty"`
	ParentFirstName string `json:"parentfirstname,omitempty"`
	// A sub-agent's (#1035): its model, its task, and its state (companion.SubagentRunning, SubagentQuiet,
	// SubagentDone); ActiveAt is then its last write, or its end. Effort (#1848) is the effort level its own files
	// record; Model and Effort of a signed background agent are those of its signature. "" when unknown, never a guess.
	Model       string `json:"model,omitempty"`
	Effort      string `json:"effort,omitempty"`
	Description string `json:"description,omitempty"`
	State       string `json:"state,omitempty"`
	// Stopped (#3169): a done sub-agent that was stopped, on evidence, before it finished; ActiveAt is then the stop.
	Stopped bool `json:"stopped,omitempty"`
	// Waiting (#3095): a running sub-agent whose turn ended and that waits only on background commands of its own, not on
	// a sub-agent of its own. It can still resume, but it does no work on the branch now.
	Waiting bool `json:"waiting,omitempty"`
	// AgentId (#1955): a sub-agent's id in its CLI, the one its lead resumes it by.
	AgentId string `json:"agentid,omitempty"`
	// Signed (#1603): a background agent named by its work's signature (FirstName, AgentName: the CLI's name as
	// signed, Agent when the catalog knows it); BlockId is then the signer's session when it is still open.
	Signed    bool   `json:"signed,omitempty"`
	AgentName string `json:"agentname,omitempty"`
}

// PaneSubagent is a sub-agent of a running agent panel, as its own files describe it.
type PaneSubagent struct {
	ParentBlockId   string
	ParentFirstName string
	Agent           string
	companion.SubagentIdentity
}

// UpcomingDraft is an open draft PR's branch (#954): its ticket's board Status and its last commit tell whose turn
// the draft is, the developer's or an agent's started outside MoltenTerm.
type UpcomingDraft struct {
	Branch string `json:"branch"`
	Ticket int    `json:"ticket,omitempty"`
	Status string `json:"status,omitempty"`
	// The branch's last commit (local or on origin, the newest), in Unix milliseconds.
	CommitAt int64 `json:"commitat,omitempty"`
}

type UpcomingAnswer struct {
	Dir      string           `json:"dir"`
	Target   string           `json:"target,omitempty"`
	Branches []UpcomingBranch `json:"branches"`
	Agents   []BranchAgent    `json:"agents"`
	// TaskAgents (#3169): sub-agents that ended, on no branch, whose task names a ticket or a pull request (TaskSubagents).
	TaskAgents []BranchAgent   `json:"taskagents,omitempty"`
	Drafts     []UpcomingDraft `json:"drafts,omitempty"`
	// Leftovers: the branches of merged PRs that hold nothing new (#1088), with what is left of them.
	Leftovers []UpcomingLeftover `json:"leftovers"`
	// PrBranches: the other branches of the tickets that have an open PR, listed on its card, never Upcoming (#1172).
	PrBranches []UpcomingPrBranch `json:"prbranches,omitempty"`
	// Starters: the linked worktrees whose work an agent terminal still running started (#2572).
	Starters []UpcomingStarter `json:"starters,omitempty"`
	// Carries: for each open PR and each branch of a sub-agent at work that may work for it, whether git says the branch
	// carries the PR's work (FR-REV-037, upcoming_carries.go). A pair git could not answer for is not listed.
	Carries []UpcomingCarry `json:"carries,omitempty"`
	// HumanTesting: whether the project's workflow has a Human Testing column (UpcomingHumanTestingYes, …No), ""
	// when it declares none (#1172).
	HumanTesting string      `json:"humantesting,omitempty"`
	Error        string      `json:"error,omitempty"`
	ErrorText    *uimsg.Text `json:"errortext,omitempty"`
	TicketsError string      `json:"ticketserror,omitempty"`
	At           int64       `json:"at"`
}

// AgentPlace is a running agent terminal and where it works.
type AgentPlace struct {
	BlockId   string
	Agent     string
	FirstName string
	Started   int64
	// Cwd: the terminal's local folder; Link: the worktree MoltenTerm linked it to (molten:worktree).
	Cwd  string
	Link string
	// Work: where the agent's adapter reads its session works now (#1476: a Codex command's workdir in a ticket's
	// worktree), "" when unknown; it places the agent when it is in another worktree than Link or Cwd.
	Work string
	// Pid: the agent's process when the process tree found it (0 otherwise); a worktree lock's pid names its owner
	// (#1143).
	Pid int32
	// Review: a review session's terminal, read-only, never the one working on the branch.
	Review bool
	// local: a terminal of this computer, whose session's transcript can be read for Work.
	local bool
}

type upcomingTicket struct {
	Title  string
	Url    string
	Closed bool
	Status string
}

// UpcomingEnv is what the upcoming work reads outside git; the tests give fakes.
type UpcomingEnv struct {
	Run      Runner
	Now      func() time.Time
	Snapshot func(dir string) (Snapshot, bool)
	Agents   func(ctx context.Context) []AgentPlace
	// WorkFolders fills the places' Work, which reads the sessions' transcripts: only for an answer being computed
	// (#2142). nil: Agents gives Work.
	WorkFolders func(places []AgentPlace) []AgentPlace
	// FileTime: a file's modification time, in Unix milliseconds (0 when it cannot be read).
	FileTime func(path string) int64
	// Subagents: the sub-agents of the running agent panels, their worktrees' symlinks resolved.
	Subagents func(places []AgentPlace) []PaneSubagent
	// ReviewTreesDir: the folder of the project's review worktrees (molten.ReviewTreesDir), nil when unknown (#1121).
	ReviewTreesDir func(projectDir string) string
	// Procs: the process table, read once per answer that has a lock held by a live process (#1143); nil: none.
	Procs func() ProcFacts
	// StartersFile: where the worktrees' starters are kept (#2572); "": only for wavesrv's life.
	StartersFile string
}

type upcomingState struct {
	answer UpcomingAnswer
	at     time.Time
	// places: the agent terminals the answer placed (placesKey); other ones make it out of date at once (#1077). Where
	// their sessions work (Work) is not part of it: reading it costs every transcript's end (#2142), so a session that
	// moves to another worktree shows there at the next computed answer.
	places    string
	ticketKey string
	ticketsAt time.Time
	tickets   map[int]upcomingTicket
	ticketErr string
	// The commits each candidate has ahead of the target, by the two commits (aheadKey): the last answer's, so a branch
	// nobody touched costs no git call (#2844).
	ahead map[string]int
	// Whether a sub-agent's branch carries an open PR's work, by the commits it was read for (carryOf, upcoming_carries.go).
	carries map[string]bool
	// The pull requests looked up by head for the candidates the snapshot names no closed one for, by branch and tip
	// (#2962, upcoming_prlookup.go).
	prLookups map[string]prLookup
}

type Upcoming struct {
	env    UpcomingEnv
	lock   sync.Mutex
	states map[string]*upcomingState
	// One computation per project at a time.
	running map[string]*sync.Mutex
	// Where each agent terminal was last placed, and since when (#1841), by its block.
	seen map[string]panelSeen
	// The session that started each linked worktree's work (#2572).
	starters *StarterBook
}

func MakeUpcoming(env UpcomingEnv) *Upcoming {
	if env.Now == nil {
		env.Now = time.Now
	}
	if env.FileTime == nil {
		env.FileTime = fileTimeMs
	}
	return &Upcoming{
		env: env, states: map[string]*upcomingState{}, running: map[string]*sync.Mutex{}, seen: map[string]panelSeen{},
		starters: MakeStarterBook(env.StartersFile),
	}
}

// liveLeads: the agent terminals that run an agent now, review sessions aside.
func liveLeads(places []AgentPlace) map[string]bool {
	rtn := map[string]bool{}
	for _, p := range places {
		if !p.Review && p.Agent != "" && p.BlockId != "" {
			rtn[p.BlockId] = true
		}
	}
	return rtn
}

func fileTimeMs(path string) int64 {
	info, err := os.Lstat(path)
	if err != nil {
		return 0
	}
	return info.ModTime().UnixMilli()
}

func (u *Upcoming) projectLock(dir string) *sync.Mutex {
	u.lock.Lock()
	defer u.lock.Unlock()
	m := u.running[dir]
	if m == nil {
		m = &sync.Mutex{}
		u.running[dir] = m
	}
	return m
}

// placesKey names the agent terminals and their folders, in a stable order.
func placesKey(places []AgentPlace) string {
	parts := make([]string, 0, len(places))
	for _, p := range places {
		parts = append(parts, fmt.Sprintf("%s|%s|%s|%d|%s|%s|%t", p.BlockId, p.Agent, p.FirstName, p.Started, p.Link, p.Cwd, p.Review))
	}
	sort.Strings(parts)
	return strings.Join(parts, "\n")
}

func (u *Upcoming) places(ctx context.Context) []AgentPlace {
	if u.env.Agents == nil {
		return nil
	}
	return u.env.Agents(ctx)
}

// cached answers with a fresh enough answer, or nil when one is due. An answer computed with other agent terminals
// is never fresh: the agents a restart restores, or one starting, show at the next ask, forced or not (#1077).
func (u *Upcoming) cached(dir string, force bool, places string) *UpcomingAnswer {
	u.lock.Lock()
	defer u.lock.Unlock()
	state := u.states[dir]
	if state == nil || state.at.IsZero() || state.places != places {
		return nil
	}
	age := u.env.Now().Sub(state.at)
	if age < upcomingMaxAge && (!force || age < upcomingForcedInterval) {
		answer := state.answer
		return &answer
	}
	return nil
}

func (u *Upcoming) stateOf(dir string) *upcomingState {
	u.lock.Lock()
	defer u.lock.Unlock()
	state := u.states[dir]
	if state == nil {
		if len(u.states) >= maxProjects {
			u.states = map[string]*upcomingState{}
		}
		state = &upcomingState{}
		u.states[dir] = state
	}
	return state
}

func (u *Upcoming) store(dir string, answer UpcomingAnswer, places string) {
	u.lock.Lock()
	defer u.lock.Unlock()
	if state := u.states[dir]; state != nil {
		state.answer = answer
		state.at = u.env.Now()
		state.places = places
	}
}

// Get answers with the project's upcoming branches and the agents on its branches.
func (u *Upcoming) Get(req UpcomingRequest) (UpcomingAnswer, error) {
	if err := checkDir(req.Dir); err != nil {
		return UpcomingAnswer{}, err
	}
	dir := filepath.Clean(req.Dir)
	placesCtx, cancelPlaces := context.WithTimeout(context.Background(), upcomingGitTimeout)
	defer cancelPlaces()
	places := u.places(placesCtx)
	key := placesKey(places)
	if answer := u.cached(dir, req.Force, key); answer != nil {
		return *answer, nil
	}
	m := u.projectLock(dir)
	m.Lock()
	defer m.Unlock()
	if answer := u.cached(dir, req.Force, key); answer != nil {
		return *answer, nil
	}
	if u.env.WorkFolders != nil {
		places = u.env.WorkFolders(places)
	}
	answer := u.compute(dir, places)
	u.store(dir, answer, key)
	return answer, nil
}

func (u *Upcoming) compute(dir string, places []AgentPlace) UpcomingAnswer {
	answer := UpcomingAnswer{Dir: dir, Branches: []UpcomingBranch{}, Agents: []BranchAgent{}, Leftovers: []UpcomingLeftover{}, At: u.env.Now().UnixMilli()}
	var snap Snapshot
	ok := false
	if u.env.Snapshot != nil {
		snap, ok = u.env.Snapshot(dir)
	}
	if !ok {
		snap = Snapshot{Dir: dir}
	}
	answer.Target, _ = reviewTarget(snap)
	answer.HumanTesting = readHumanTesting(dir)
	ctx, cancel := context.WithTimeout(context.Background(), upcomingGitTimeout)
	defer cancel()
	g := &gitReader{ctx: ctx, run: u.env.Run, dir: dir}
	trees, err := listTrees(g)
	if err != nil {
		answer.Error = err.Error()
		answer.ErrorText = uimsg.TextOf(err)
		return answer
	}
	ticketRes := ticketref.For(dir)
	answer.Agents = u.panelsOnBranch(ctx, g, trees, places, MatchBranchAgents(trees, places))
	if u.env.Subagents != nil {
		subs := u.env.Subagents(places)
		panels := atWork(answer.Agents)
		answer.Agents = append(answer.Agents, SubagentBranchAgents(trees, panels, subs)...)
		answer.Agents = append(answer.Agents, UnplacedSubagents(trees, panels, subs)...)
		answer.TaskAgents = TaskSubagents(trees, panels, subs)
	}
	targetRef := answer.Target
	if _, err := g.out("rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+answer.Target); err == nil {
		targetRef = "refs/remotes/origin/" + answer.Target
	}
	procs := u.procsReader()
	answer.Agents = append(answer.Agents, u.backgroundAgents(ctx, trees, atWork(answer.Agents), places, ticketRes, backgroundFacts{
		procs: procs, targetRef: targetRef, prBodies: openPrBodies(snap),
	})...)
	if len(trees) > 0 {
		answer.Agents = tieAgentsToPrs(g, answer.Agents, snap, trees[0].path)
	}
	starters := u.starters.Note(trees, answer.Agents, liveLeads(places), answer.At)
	answer.Agents, answer.Starters = WithStarters(trees, answer.Agents, places, starters)
	refs := parseBranchRefs(g.lines("for-each-ref", "--format=%(refname)%00%(committerdate:unix)%00%(objectname)", "refs/heads", "refs/remotes/origin"))
	heads, known := openPrHeads(snap)
	if !known {
		// Without the open PRs every branch would look upcoming: say nothing rather than something wrong.
		return answer
	}
	candidates := UpcomingCandidates(refs, heads, ticketRes, answer.Target, trees, agentBranches(answer.Agents))
	ownerOf := lockOwners(places, answer.Agents, procs)
	shas := refShas(refs)
	state := u.stateOf(dir)
	closed := u.withLookedUpPrs(dir, snap, state, candidates, closedPrsByBranch(snap), shas)
	locals := parseLocalBranches(g.lines("for-each-ref", "--format="+localBranchFormat, "refs/heads"))
	gone := goneUpstreams(locals)
	remotes := remoteBranches(refs)
	prTickets := openPrTickets(snap, ticketRes)
	branches := make([]UpcomingBranch, 0, len(candidates))
	targetSha := shas[targetRef]
	if targetSha == "" {
		targetSha = shas["refs/heads/"+targetRef]
	}
	aheadNow := map[string]int{}
	for _, c := range candidates {
		ref := candidateRef(c)
		done := classifyDone(g, closed, c, ref, targetRef)
		if done.leftover {
			leftover, shown := withTreeLock(LeftoverOf(c, done.pr, remotes, answer.Target), trees, ownerOf)
			if shown {
				answer.Leftovers = append(answer.Leftovers, leftover)
			}
			continue
		}
		if !done.found && goneMerged(g, c, gone, targetRef, ref) {
			continue
		}
		c = withAfter(c, done)
		ahead, ok := u.aheadOf(g, state, aheadNow, aheadKey(targetSha, shas[ref]), targetRef, ref)
		if !ok {
			continue
		}
		c.Ahead = ahead
		if c.Ahead == 0 && !agentBranches(answer.Agents)[c.Branch] {
			continue
		}
		if other, ok := prBranchOf(c, prTickets); ok {
			answer.PrBranches = append(answer.PrBranches, other)
			continue
		}
		branches = append(branches, c)
	}
	u.keepAhead(state, aheadNow)
	reviewTrees := ""
	if u.env.ReviewTreesDir != nil {
		reviewTrees = realPath(u.env.ReviewTreesDir(dir))
	}
	answer.Leftovers = ExtraLeftovers(g, closed, answer.Leftovers, ExtraLeftoverFacts{
		Trees: trees, Locals: locals,
		Upcoming: upcomingNames(candidates), Target: answer.Target, TargetRef: targetRef, ReviewTrees: reviewTrees,
	})
	drafts := OpenDrafts(snap, refs, ticketRes)
	tickets, ticketErr := u.tickets(dir, snap, branches, drafts)
	answer.TicketsError = ticketErr
	answer.Branches = ApplyUpcomingTickets(branches, tickets)
	answer.Drafts = ApplyDraftTickets(drafts, tickets)
	answer.Carries = u.carriesOf(g, state, snap, ticketRes, answer.Agents, shas)
	return answer
}

// tickets reads the candidate tickets' titles, states and board Status, at most once a minute for the same tickets.
func (u *Upcoming) tickets(dir string, snap Snapshot, branches []UpcomingBranch, drafts []UpcomingDraft) (map[int]upcomingTicket, string) {
	numbers := map[int]bool{}
	for _, b := range branches {
		if b.Ticket > 0 {
			numbers[b.Ticket] = true
		}
	}
	for _, d := range drafts {
		if d.Ticket > 0 {
			numbers[d.Ticket] = true
		}
	}
	gh := snap.Github
	if len(numbers) == 0 || gh == nil || gh.State != GithubStateOk || gh.Repo == "" {
		return nil, ""
	}
	sorted := make([]int, 0, len(numbers))
	for n := range numbers {
		sorted = append(sorted, n)
	}
	sort.Ints(sorted)
	repoRef := ghRepoRef(gh.Repo, gh.Url)
	key := fmt.Sprintf("%s:%v", repoRef, sorted)
	state := u.stateOf(dir)
	if tickets, errMsg, fresh := u.knownTickets(state, key); fresh {
		return tickets, errMsg
	}
	ctx, cancel := context.WithTimeout(context.Background(), upcomingGhTimeout)
	defer cancel()
	tickets, err := ReadUpcomingTickets(ctx, u.env.Run, dir, repoRef, sorted)
	errMsg := ""
	if err != nil {
		errMsg = err.Error()
	}
	u.keepTickets(state, key, tickets, errMsg)
	return tickets, errMsg
}

func (u *Upcoming) knownTickets(state *upcomingState, key string) (map[int]upcomingTicket, string, bool) {
	u.lock.Lock()
	defer u.lock.Unlock()
	if state.ticketKey != key || u.env.Now().Sub(state.ticketsAt) >= upcomingTicketsMaxAge {
		return nil, "", false
	}
	return state.tickets, state.ticketErr, true
}

func (u *Upcoming) keepTickets(state *upcomingState, key string, tickets map[int]upcomingTicket, errMsg string) {
	u.lock.Lock()
	defer u.lock.Unlock()
	state.ticketKey, state.ticketsAt, state.tickets, state.ticketErr = key, u.env.Now(), tickets, errMsg
}

func listTrees(g *gitReader) ([]treeEntry, error) {
	out, err := g.out("worktree", "list", "--porcelain")
	if err != nil {
		return nil, uimsg.Errorf(uimsg.Make("mission.upcoming.noTrees"), "the project's worktrees could not be listed")
	}
	trees := parseTrees(out)
	for i := range trees {
		trees[i].path = realPath(trees[i].path)
	}
	return trees, nil
}

type treeEntry struct {
	path string
	// The short branch name, "" for a detached head.
	branch   string
	detached bool
	// locked, with git's lock reason when one was given (#1121).
	locked     bool
	lockReason string
}

func parseTrees(out string) []treeEntry {
	var rtn []treeEntry
	for _, line := range strings.Split(out, "\n") {
		if path, ok := strings.CutPrefix(line, "worktree "); ok {
			rtn = append(rtn, treeEntry{path: path})
			continue
		}
		if len(rtn) == 0 {
			continue
		}
		last := &rtn[len(rtn)-1]
		if ref, ok := strings.CutPrefix(line, "branch refs/heads/"); ok {
			last.branch = ref
		} else if line == "detached" {
			last.detached = true
		} else if line == "locked" {
			last.locked = true
		} else if reason, ok := strings.CutPrefix(line, "locked "); ok {
			last.locked, last.lockReason = true, reason
		}
	}
	return rtn
}

type branchRef struct {
	name     string
	remote   bool
	commitAt int64
	// The commit the branch points at.
	sha string
}

func parseBranchRefs(lines []string) []branchRef {
	var rtn []branchRef
	for _, line := range lines {
		parts := strings.SplitN(line, "\x00", 3)
		if len(parts) < 2 {
			continue
		}
		at, _ := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64)
		sha := ""
		if len(parts) == 3 {
			sha = strings.TrimSpace(parts[2])
		}
		if name, ok := strings.CutPrefix(parts[0], "refs/heads/"); ok {
			rtn = append(rtn, branchRef{name: name, commitAt: at * 1000, sha: sha})
		} else if name, ok := strings.CutPrefix(parts[0], "refs/remotes/origin/"); ok && name != "HEAD" {
			rtn = append(rtn, branchRef{name: name, remote: true, commitAt: at * 1000, sha: sha})
		}
	}
	return rtn
}

// refShas are the commits the listed branches point at, by their full ref name.
func refShas(refs []branchRef) map[string]string {
	rtn := make(map[string]string, len(refs))
	for _, ref := range refs {
		if ref.sha == "" {
			continue
		}
		if ref.remote {
			rtn["refs/remotes/origin/"+ref.name] = ref.sha
		} else {
			rtn["refs/heads/"+ref.name] = ref.sha
		}
	}
	return rtn
}

// aheadKey names the count of commits between two commits; empty when one of them is not known, which keeps nothing.
func aheadKey(targetSha string, headSha string) string {
	if targetSha == "" || headSha == "" {
		return ""
	}
	return targetSha + ".." + headSha
}

// aheadOf counts a candidate's commits ahead of the target: from what the last answer counted for the same two commits,
// else with git. ok is false when git could not count. now collects the counts this answer used.
func (u *Upcoming) aheadOf(g *gitReader, state *upcomingState, now map[string]int, key string, targetRef string, ref string) (int, bool) {
	if key != "" {
		u.lock.Lock()
		count, ok := state.ahead[key]
		u.lock.Unlock()
		if ok {
			now[key] = count
			return count, true
		}
	}
	out, err := g.out("rev-list", "--count", targetRef+".."+ref)
	if err != nil {
		return 0, false
	}
	count, _ := strconv.Atoi(strings.TrimSpace(out))
	if key != "" {
		now[key] = count
	}
	return count, true
}

// keepAhead keeps the counts the answer just used, and none of the others.
func (u *Upcoming) keepAhead(state *upcomingState, counts map[string]int) {
	u.lock.Lock()
	defer u.lock.Unlock()
	state.ahead = counts
}

// openPrHeads: the head branches of the repository's open PRs in the collector's snapshot, whatever their base; false
// when GitHub was not read (or the PRs could not be).
func openPrHeads(snap Snapshot) (map[string]bool, bool) {
	gh := snap.Github
	if gh == nil || gh.State != GithubStateOk || gh.Errors["prs"] != "" {
		return nil, false
	}
	var prs []ghReviewPr
	if len(gh.Prs) > 0 {
		if err := json.Unmarshal(gh.Prs, &prs); err != nil {
			return nil, false
		}
	}
	heads := map[string]bool{}
	for _, pr := range prs {
		if !pr.IsCrossRepository {
			heads[pr.HeadRefName] = true
		}
	}
	return heads, true
}

// OpenDrafts: the open draft PRs of the repository in the collector's snapshot, with their ticket (closing issue,
// else the branch name) and their branch's last commit.
func OpenDrafts(snap Snapshot, refs []branchRef, ticketRes *ticketref.Resolver) []UpcomingDraft {
	gh := snap.Github
	if gh == nil || gh.State != GithubStateOk || len(gh.Prs) == 0 {
		return nil
	}
	var prs []ghReviewPr
	if err := json.Unmarshal(gh.Prs, &prs); err != nil {
		return nil
	}
	commitAt := map[string]int64{}
	for _, ref := range refs {
		if ref.commitAt > commitAt[ref.name] {
			commitAt[ref.name] = ref.commitAt
		}
	}
	var rtn []UpcomingDraft
	for _, pr := range prs {
		if !pr.IsDraft || pr.IsCrossRepository {
			continue
		}
		ticket, _ := prTicket(ticketRes, pr.ClosingIssuesReferences, pr.HeadRefName)
		rtn = append(rtn, UpcomingDraft{Branch: pr.HeadRefName, Ticket: ticket, CommitAt: commitAt[pr.HeadRefName]})
	}
	return rtn
}

// ApplyDraftTickets gives each draft its ticket's board Status.
func ApplyDraftTickets(drafts []UpcomingDraft, tickets map[int]upcomingTicket) []UpcomingDraft {
	for i, d := range drafts {
		if ticket, ok := tickets[d.Ticket]; ok {
			drafts[i].Status = ticket.Status
		}
	}
	return drafts
}

// agentBranches: the branches an agent works on; a finished sub-agent no longer does.
func agentBranches(agents []BranchAgent) map[string]bool {
	rtn := map[string]bool{}
	for _, a := range agents {
		if a.Kind == UpcomingAgentSubagent && a.State == companion.SubagentDone {
			continue
		}
		rtn[a.Branch] = true
	}
	return rtn
}

var subagentStateRank = map[string]int{companion.SubagentRunning: 2, companion.SubagentQuiet: 1, companion.SubagentDone: 0}

// SubagentBranchAgents places each sub-agent in the linked worktree its own files name (#1035): one per worktree
// without an agent panel, the running one first, then the most recently written.
func SubagentBranchAgents(trees []treeEntry, panels []BranchAgent, subs []PaneSubagent) []BranchAgent {
	if len(trees) < 2 {
		return nil
	}
	busy := map[string]bool{}
	for _, a := range panels {
		busy[a.Worktree] = true
	}
	best := map[string]PaneSubagent{}
	for _, s := range subs {
		tree, ok := subagentTree(trees, busy, s)
		if !ok {
			continue
		}
		have, ok := best[tree.path]
		if ok {
			if subagentStateRank[have.State] > subagentStateRank[s.State] {
				continue
			}
			if subagentStateRank[have.State] == subagentStateRank[s.State] && have.LastWrite >= s.LastWrite {
				continue
			}
		}
		best[tree.path] = s
	}
	var rtn []BranchAgent
	for _, tree := range trees[1:] {
		s, ok := best[tree.path]
		if !ok {
			continue
		}
		rtn = append(rtn, subagentAgent(s, tree.branch, tree.path))
	}
	return rtn
}

// subagentAgent is a sub-agent as the cards read it. One that was stopped (#3169) counts from its stop when that was
// recorded: the lead may stop it long after it last wrote.
func subagentAgent(s PaneSubagent, branch string, worktree string) BranchAgent {
	stopped := s.Stopped && s.State == companion.SubagentDone
	activeAt := s.LastWrite
	if stopped && s.Ended > 0 {
		activeAt = s.Ended
	}
	return BranchAgent{
		Branch: branch, Worktree: worktree, Kind: UpcomingAgentSubagent, Agent: s.Agent, Started: s.Started,
		ActiveAt: activeAt, ParentBlockId: s.ParentBlockId, ParentFirstName: s.ParentFirstName, Model: s.Model,
		Effort: s.Effort, Description: s.Description, State: s.State, Stopped: stopped, Waiting: waitsOnCommandsOnly(s),
		AgentId: s.AgentId,
	}
}

// waitsOnCommandsOnly (#3095): the sub-agent runs only because its turn ended on background commands of its own, which
// it waits on: none of its own sub-agents runs.
func waitsOnCommandsOnly(s PaneSubagent) bool {
	return s.State == companion.SubagentRunning && s.Waiting && !s.Awaiting
}

// subagentTree: the linked worktree without an agent panel a sub-agent works in, as SubagentBranchAgents places it.
func subagentTree(trees []treeEntry, busy map[string]bool, s PaneSubagent) (treeEntry, bool) {
	if len(trees) < 2 || s.Worktree == "" || !filepath.IsAbs(s.Worktree) {
		return treeEntry{}, false
	}
	tree, ok := treeOf(trees, filepath.Clean(s.Worktree))
	if !ok || tree.path == trees[0].path || tree.branch == "" || busy[tree.path] {
		return treeEntry{}, false
	}
	return tree, true
}

// UnplacedSubagents (#1825): the sub-agents still at work that SubagentBranchAgents places in no worktree, a
// read-only reviewer's in the main checkout or in its panel's own worktree among them. #2297: only this project's: a
// sub-agent of another project's session, outside every worktree of this one, is left out (its "#N" named another
// project's work). One in a linked worktree its lead's panel works in is on that worktree's branch (its folder is
// there); the others come on no branch, and the Integration cards tie one to a PR only when its task names the PR or
// its ticket and its lead already works on the PR's branch.
func UnplacedSubagents(trees []treeEntry, panels []BranchAgent, subs []PaneSubagent) []BranchAgent {
	busy, leads := panelsHere(panels)
	var rtn []BranchAgent
	for _, s := range subs {
		if s.State == companion.SubagentDone {
			continue
		}
		if _, placed := subagentTree(trees, busy, s); placed {
			continue
		}
		branch, worktree, here := subagentHome(trees, s)
		if !here && !leads[s.ParentBlockId] {
			continue
		}
		rtn = append(rtn, subagentAgent(s, branch, worktree))
	}
	return rtn
}

// panelsHere: the worktrees the project's panels work in, and the leads among them.
func panelsHere(panels []BranchAgent) (busy map[string]bool, leads map[string]bool) {
	busy, leads = map[string]bool{}, map[string]bool{}
	for _, a := range panels {
		busy[a.Worktree] = true
		if a.Kind == UpcomingAgentPanel && a.BlockId != "" {
			leads[a.BlockId] = true
		}
	}
	return busy, leads
}

// TaskSubagents (#3169): the sub-agents that ended and that neither SubagentBranchAgents nor UnplacedSubagents lists,
// when their task names a ticket or a pull request: a reviewer that read a ticket's code from the main checkout, a
// detached worktree or one that is gone. The newest first. They come apart from the agents of the branches, because
// they are history: nothing decides whose turn a pull request is, or who resumes it, from them. Worktree is the
// project's folder it ran in, the main checkout included, and "" when only its lead ties it to the project.
func TaskSubagents(trees []treeEntry, panels []BranchAgent, subs []PaneSubagent) []BranchAgent {
	busy, leads := panelsHere(panels)
	var rtn []BranchAgent
	for _, s := range subs {
		if s.State != companion.SubagentDone || !taskNumberRe.MatchString(s.Description) {
			continue
		}
		if _, placed := subagentTree(trees, busy, s); placed {
			continue
		}
		branch, worktree, here := subagentHome(trees, s)
		if !here && !leads[s.ParentBlockId] {
			continue
		}
		if here && worktree == "" {
			worktree = trees[0].path
		}
		rtn = append(rtn, subagentAgent(s, branch, worktree))
	}
	sort.SliceStable(rtn, func(i, j int) bool { return rtn[i].ActiveAt > rtn[j].ActiveAt })
	if len(rtn) > upcomingMaxTaskAgents {
		rtn = rtn[:upcomingMaxTaskAgents]
	}
	return rtn
}

// subagentHome (#2297): the project's worktree a sub-agent's recorded folder lies in, and its branch when it is a
// linked worktree (the main checkout's branch is the trunk, never a PR's); here is false outside every worktree.
func subagentHome(trees []treeEntry, s PaneSubagent) (branch string, worktree string, here bool) {
	if len(trees) == 0 || s.Worktree == "" || !filepath.IsAbs(s.Worktree) {
		return "", "", false
	}
	tree, ok := treeOf(trees, filepath.Clean(s.Worktree))
	if !ok {
		return "", "", false
	}
	if tree.path == trees[0].path {
		return "", "", true
	}
	return tree.branch, tree.path, true
}

// UpcomingCandidates are the ticket branches without an open PR, newest first: a local branch hides its origin twin,
// the target itself is never one. With agents, a branch an agent works on comes first, so the cap never drops it.
func UpcomingCandidates(refs []branchRef, prHeads map[string]bool, ticketRes *ticketref.Resolver, target string, trees []treeEntry, withAgent map[string]bool) []UpcomingBranch {
	byName := map[string]UpcomingBranch{}
	for _, ref := range refs {
		if ref.name == target || prHeads[ref.name] {
			continue
		}
		ticket := ticketRes.Branch(ref.name)
		if ticket == 0 {
			continue
		}
		if have, ok := byName[ref.name]; ok && !have.Remote {
			continue
		}
		byName[ref.name] = UpcomingBranch{Branch: ref.name, Ticket: ticket, Remote: ref.remote, CommitAt: ref.commitAt}
	}
	for i, tree := range trees {
		if c, ok := byName[tree.branch]; ok && i > 0 {
			c.Worktree = tree.path
			byName[tree.branch] = c
		}
	}
	rtn := make([]UpcomingBranch, 0, len(byName))
	for _, c := range byName {
		rtn = append(rtn, c)
	}
	sort.Slice(rtn, func(i, j int) bool {
		a, b := rtn[i], rtn[j]
		if withAgent[a.Branch] != withAgent[b.Branch] {
			return withAgent[a.Branch]
		}
		if a.CommitAt != b.CommitAt {
			return a.CommitAt > b.CommitAt
		}
		return a.Branch < b.Branch
	})
	if len(rtn) > upcomingMaxBranches {
		rtn = rtn[:upcomingMaxBranches]
	}
	return rtn
}

// ApplyUpcomingTickets names each branch's ticket and drops the branches whose ticket is closed or Done: their work
// is over even if the branch was never deleted. Without ticket facts the branch stays.
func ApplyUpcomingTickets(branches []UpcomingBranch, tickets map[int]upcomingTicket) []UpcomingBranch {
	rtn := []UpcomingBranch{}
	for _, b := range branches {
		ticket, ok := tickets[b.Ticket]
		if ok {
			if ticket.Closed || strings.EqualFold(ticket.Status, ticketStatusDone) {
				continue
			}
			b.Title, b.Url, b.Status = ticket.Title, ticket.Url, ticket.Status
		}
		rtn = append(rtn, b)
	}
	return rtn
}

// treeOf is the deepest worktree holding the path ("" when none does): a linked worktree inside the main checkout
// (.claude/worktrees) wins over the main checkout.
func treeOf(trees []treeEntry, path string) (treeEntry, bool) {
	best, found := treeEntry{}, false
	for _, tree := range trees {
		if !pathInside(path, tree.path) {
			continue
		}
		if !found || len(tree.path) > len(best.path) {
			best, found = tree, true
		}
	}
	return best, found
}

func placePath(p AgentPlace) string {
	if p.Link != "" {
		return filepath.Clean(p.Link)
	}
	if filepath.IsAbs(p.Cwd) {
		return filepath.Clean(p.Cwd)
	}
	return ""
}

// placeTree is the worktree an agent terminal works in: the one its session works in (Work) when that is another
// worktree than its terminal's (#1476: a session whose commands run in a ticket's worktree is on that ticket), else its
// terminal's (Link, else Cwd). A Work outside every worktree of the project places nothing.
func placeTree(trees []treeEntry, p AgentPlace) (treeEntry, bool) {
	tree, ok := treeEntry{}, false
	if path := placePath(p); path != "" {
		tree, ok = treeOf(trees, path)
	}
	if !filepath.IsAbs(p.Work) {
		return tree, ok
	}
	if work, found := treeOf(trees, filepath.Clean(p.Work)); found && (!ok || work.path != tree.path) {
		return work, true
	}
	return tree, ok
}

// MatchBranchAgents places each running agent terminal in its worktree (placeTree) and so on that worktree's branch.
// Review session terminals and detached worktrees name no branch an agent works on. The paths are compared as given:
// the live layer resolves symlinks before.
func MatchBranchAgents(trees []treeEntry, places []AgentPlace) []BranchAgent {
	rtn := []BranchAgent{}
	for _, p := range places {
		if p.Review {
			continue
		}
		tree, ok := placeTree(trees, p)
		if !ok || tree.branch == "" {
			continue
		}
		rtn = append(rtn, BranchAgent{
			Branch: tree.branch, Worktree: tree.path, Kind: UpcomingAgentPanel, BlockId: p.BlockId, Agent: p.Agent,
			FirstName: p.FirstName, Started: p.Started,
		})
	}
	sort.SliceStable(rtn, func(i, j int) bool { return rtn[i].Started < rtn[j].Started })
	return rtn
}

// treeActivity: the newest of the worktree's last commit and its changed files' times, in Unix milliseconds.
func (u *Upcoming) treeActivity(ctx context.Context, tree string) int64 {
	g := &gitReader{ctx: ctx, run: u.env.Run, dir: tree}
	var newest int64
	if out, err := g.out("log", "-1", "--format=%ct"); err == nil {
		if at, err := strconv.ParseInt(strings.TrimSpace(out), 10, 64); err == nil {
			newest = at * 1000
		}
	}
	out, err := g.out("status", "--porcelain=v2", "--untracked-files=all", "-z")
	if err != nil {
		return newest
	}
	read := 0
	for _, entry := range strings.Split(out, "\x00") {
		if entry == "" || read >= backgroundMaxFiles {
			continue
		}
		if !(strings.HasPrefix(entry, "1 ") || strings.HasPrefix(entry, "2 ") || strings.HasPrefix(entry, "? ") || strings.HasPrefix(entry, "u ")) {
			continue
		}
		read++
		if at := u.env.FileTime(filepath.Join(tree, changePath(entry))); at > newest {
			newest = at
		}
	}
	return newest
}

// backgroundAgents finds the agents of the linked ticket worktrees no agent terminal is placed in, in the order of
// #1603: a live agent panel whose process tree works inside the worktree, then (for a worktree with recent activity)
// its signature, then its agent's own worktrees folder, else an unnamed background agent.
func (u *Upcoming) backgroundAgents(ctx context.Context, trees []treeEntry, panels []BranchAgent, places []AgentPlace, ticketRes *ticketref.Resolver, facts backgroundFacts) []BranchAgent {
	if len(trees) < 2 {
		return nil
	}
	busy := map[string]bool{}
	for _, a := range panels {
		busy[a.Worktree] = true
	}
	var cands []treeEntry
	for _, tree := range trees[1:] {
		if busy[tree.path] || tree.branch == "" || ticketRes.Branch(tree.branch) == 0 {
			continue
		}
		// The session that locked it for its agent ended (#1121): no agent runs there, however recent its files.
		if ended, _ := LockEnded(tree.lockReason); tree.locked && ended {
			continue
		}
		cands = append(cands, tree)
	}
	if len(cands) == 0 {
		return nil
	}
	var rtn []BranchAgent
	if hasAgentPids(places) && facts.procs != nil {
		rtn = LiveTreeAgents(cands, places, facts.procs())
	}
	known := append([]BranchAgent{}, panels...)
	known = append(known, rtn...)
	for _, a := range rtn {
		busy[a.Worktree] = true
	}
	activity := map[string]int64{}
	read := 0
	for _, tree := range cands {
		if busy[tree.path] || read >= backgroundMaxTrees {
			continue
		}
		read++
		activity[tree.path] = u.treeActivity(ctx, tree.path)
	}
	for _, agent := range BackgroundAgents(trees, known, places, activity, u.env.Now()) {
		sig, ok := u.treeSignature(ctx, agent.Worktree, facts.targetRef, facts.prBodies[agent.Branch])
		if ok {
			agent = SignedAgent(agent, sig, places)
		}
		rtn = append(rtn, agent)
	}
	return rtn
}

// BackgroundAgents reports the linked worktrees without an agent terminal whose activity is recent. The parent is the
// one terminal of an agent working in the main checkout when the worktree is in that agent's own worktrees folder
// (molten.AgentKind.WorktreesDir: Claude Code's .claude/worktrees).
func BackgroundAgents(trees []treeEntry, panels []BranchAgent, places []AgentPlace, activity map[string]int64, now time.Time) []BranchAgent {
	if len(trees) < 2 {
		return nil
	}
	main := trees[0]
	parents := map[string][]AgentPlace{}
	for _, p := range places {
		if p.Review || p.Agent == "" {
			continue
		}
		if tree, ok := placeTree(trees, p); ok && tree.path == main.path {
			parents[p.Agent] = append(parents[p.Agent], p)
		}
	}
	busy := map[string]bool{}
	for _, a := range panels {
		busy[a.Worktree] = true
	}
	since := now.Add(-BackgroundActivityWindow).UnixMilli()
	var rtn []BranchAgent
	for _, tree := range trees[1:] {
		at, ok := activity[tree.path]
		if !ok || busy[tree.path] || at < since {
			continue
		}
		agent := BranchAgent{Branch: tree.branch, Worktree: tree.path, Kind: UpcomingAgentBackground, ActiveAt: at}
		if kind := worktreesKind(main.path, tree.path); kind != "" {
			agent.Agent = kind
			if ps := parents[kind]; len(ps) == 1 {
				agent.ParentBlockId, agent.ParentFirstName = ps[0].BlockId, ps[0].FirstName
			}
		}
		rtn = append(rtn, agent)
	}
	return rtn
}

// worktreesKind is the agent whose own worktrees folder holds the worktree, "" when none does.
func worktreesKind(mainPath string, treePath string) string {
	for _, kind := range molten.AgentKinds {
		if kind.WorktreesDir != "" && pathInside(treePath, filepath.Join(mainPath, kind.WorktreesDir)) {
			return kind.Id
		}
	}
	return ""
}

type ghUpcomingIssue struct {
	Title        string `json:"title"`
	Url          string `json:"url"`
	State        string `json:"state"`
	ProjectItems *struct {
		Nodes []struct {
			Status *struct {
				Name string `json:"name"`
			} `json:"status"`
		} `json:"nodes"`
	} `json:"projectItems"`
}

// upcomingTicketsQuery reads the tickets' titles and states, with their board Status when withStatus. Numbers are
// integers formatted here, never text from GitHub.
func upcomingTicketsQuery(numbers []int, withStatus bool) string {
	var sb strings.Builder
	sb.WriteString("query($owner:String!,$name:String!){repository(owner:$owner,name:$name){")
	for _, n := range numbers {
		fmt.Fprintf(&sb, "t%d:issue(number:%d){title url state", n, n)
		if withStatus {
			sb.WriteString(" projectItems(first:5){nodes{status:fieldValueByName(name:\"Status\"){...on ProjectV2ItemFieldSingleSelectValue{name}}}}")
		}
		sb.WriteString("}")
	}
	sb.WriteString("}}")
	return sb.String()
}

// ReadUpcomingTickets asks GitHub, through the developer's gh, for the tickets' titles, states and board Status. A
// token without the project scope fails the Status part: the tickets are read again without it.
func ReadUpcomingTickets(ctx context.Context, run Runner, dir string, repoRef string, numbers []int) (map[int]upcomingTicket, error) {
	parts := strings.Split(repoRef, "/")
	if len(parts) < 2 {
		return nil, fmt.Errorf("no repository to read the tickets from")
	}
	tickets, err := readUpcomingTickets(ctx, run, dir, parts, numbers, true)
	if err == nil {
		return tickets, nil
	}
	return readUpcomingTickets(ctx, run, dir, parts, numbers, false)
}

func readUpcomingTickets(ctx context.Context, run Runner, dir string, parts []string, numbers []int, withStatus bool) (map[int]upcomingTicket, error) {
	owner, name := parts[len(parts)-2], parts[len(parts)-1]
	args := []string{"api", "graphql", "-f", "query=" + upcomingTicketsQuery(numbers, withStatus), "-f", "owner=" + owner, "-f", "name=" + name}
	if len(parts) == 3 {
		args = append(args, "--hostname", parts[0])
	}
	out, err := run(ctx, dir, "gh", args...)
	var answer struct {
		Data struct {
			Repository map[string]*ghUpcomingIssue `json:"repository"`
		} `json:"data"`
		Errors []struct {
			Type string `json:"type"`
		} `json:"errors"`
	}
	if jsonErr := json.Unmarshal(out, &answer); jsonErr != nil || answer.Data.Repository == nil {
		if err != nil {
			return nil, fmt.Errorf("%s", shortGhError(err))
		}
		return nil, fmt.Errorf("gh api graphql: unreadable answer")
	}
	for _, e := range answer.Errors {
		if withStatus && e.Type == "INSUFFICIENT_SCOPES" {
			return nil, fmt.Errorf("gh api graphql: the token cannot read the board")
		}
	}
	rtn := map[int]upcomingTicket{}
	for _, n := range numbers {
		node := answer.Data.Repository[fmt.Sprintf("t%d", n)]
		if node == nil {
			continue
		}
		ticket := upcomingTicket{Title: node.Title, Url: node.Url, Closed: strings.EqualFold(node.State, ticketStateClosed)}
		if node.ProjectItems != nil {
			for _, item := range node.ProjectItems.Nodes {
				if item.Status != nil && ticketStatusNameRe.MatchString(item.Status.Name) {
					ticket.Status = item.Status.Name
					break
				}
			}
		}
		rtn[n] = ticket
	}
	return rtn, nil
}
