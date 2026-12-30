// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentqueue keeps the queue of agent launches of every project of this computer (#2985, FR-MC-054). A session
// that would start more agents than `agents.available` (pkg/molten/resources) puts the launch here with `molten agent
// queue add` and goes on; MoltenTerm starts each queued launch as a real background agent, in its own worktree, as soon as
// the budget gives an agent's room.
//
// The queue is the app's, not the session's: wavesrv keeps it in one file of its data folder (Store), so it survives the
// session's end, the app's restart and the computer's sleep. A launch is claimed in the file (StateStarting) before the
// launcher is called, so it is started once; a launch found claimed when MoltenTerm starts again is looked for among the
// terminals (a start interrupted after its terminal opened) before it is counted as a failed try. A launch that fails to
// start goes back to the head of its project's queue with its error, is tried again after a backoff, and waits for the
// developer after MaxTries (a failure of this computer's setting is not counted).
//
// What it starts is bounded: only the ticket's own branch (TicketBranch), only a ticket that is an open issue of the
// project's own repository, at most MaxProjectLaunches waiting per project and MaxLaunches in all. Agents and sessions
// add, list, move and remove; starting a launch above the budget (start-now) is the developer's, from a window only.
//
// The order is one function (Order): priority, then the --after dependencies, then arrival, and round-robin between the
// projects. FR-MC-055 (#2986) gives the runner a Scheduler (pkg/molten/scheduler) that orders the launches from the
// developer's priorities instead, and answers with Order when none is set.
//
// The Snapshot is the contract of `molten agent queue list --json`, of the moltenagentqueuelist command and of the
// molten:agentqueue event (every field name lowercase, with no underscore):
//
//	{
//	  "at": 1764673200000,                     unix ms of the look
//	  "available": 0,                          agents that may start now, the launches being started counted
//	  "reason": "loaded",                      why none may start: loaded | memory | agentlimit ("" when one may)
//	  "launches": [                            every launch, the waiting ones in their start order first
//	    {
//	      "id": "q1a2b3c4d", "dir": "/path/to/project", "ticket": 2985, "title": "...",
//	      "provider": "claude", "route": "eeaef03a067f", "tier": "build", "branch": "feature/2985-agent-launch-queue",
//	      "priority": "normal", "after": 2984,
//	      "state": "waiting",                  waiting | starting | started | held
//	      "position": 1, "projectposition": 1, place in the start order, of every project and of its own (1 is next)
//	      "why": "after", "waitingfor": 2984,  queue | loaded | memory | agentlimit | after | ticket | retry | failed | starting ("" once started)
//	      "tries": 1, "error": "...",          failed starts, and the last one's error
//	      "errorcode": "branchleft",           what failed, as a code the window words: branchleft | noworkspace | noagent | worktree | ticket | other
//	      "ticketurl": "https://...",          the ticket's page on GitHub, once read
//	      "retryat": 0,                        unix ms before which a failed start is not tried again
//	      "createdat": 0, "startedat": 0,      unix ms
//	      "over": false,                       started above the budget, on the developer's word
//	      "workspaceid": "", "tabid": "", "blockid": "", "worktree": "", "agentname": ""   once started
//	    }
//	  ]
//	}
package agentqueue

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	RouteId = "molten:agentqueue"
	// Event carries the Snapshot after every change of the queue; its scopes are the projects' folders.
	Event = "molten:agentqueue"

	AddCommand      = "moltenagentqueueadd"
	ListCommand     = "moltenagentqueuelist"
	MoveCommand     = "moltenagentqueuemove"
	RemoveCommand   = "moltenagentqueueremove"
	StartNowCommand = "moltenagentqueuestartnow"

	PriorityHigh   = "high"
	PriorityNormal = "normal"
	PriorityLow    = "low"

	// StateWaiting: in the queue. StateStarting: claimed by the launcher, which is opening its worktree and its terminal.
	// StateStarted: its agent was started (the row stays a while, for the window's transition). StateHeld: it failed to
	// start MaxTries times and waits for the developer (start-now tries it again, remove drops it).
	StateWaiting  = "waiting"
	StateStarting = "starting"
	StateStarted  = "started"
	StateHeld     = "held"

	// Why a launch waits, as codes the window words in the interface language. WhyQueue: other launches start first.
	// WhyLoaded, WhyMemory, WhyAgentLimit: the budget gives no agent's room (the computer's load is extreme, it is short of
	// memory, or its agents fill their places; a `warn` memory pressure or a loaded computer alone hold nothing, #3066).
	// WhyAfter: the ticket it follows (WaitingFor) has no merged pull request yet. WhyFailed:
	// it failed to start MaxTries times. WhyStarting: the launcher works on it.
	// WhyTicket: its ticket is not known yet to be an open issue of the project's own repository (closed, of another
	// repository, or GitHub could not be read). WhyRetry: its last start failed and it waits until RetryAt.
	// WhyFinishing: a heavy run that finishes work, of its priority or a better one, waits for a place: the agents' room is
	// kept for it (#2986).
	WhyFinishing  = "finishing"
	WhyQueue      = "queue"
	WhyLoaded     = "loaded"
	WhyMemory     = "memory"
	WhyAgentLimit = "agentlimit"
	WhyAfter      = "after"
	WhyTicket     = "ticket"
	WhyRetry      = "retry"
	WhyFailed     = "failed"
	WhyStarting   = "starting"

	// What failed to start, as codes the window words in the interface language (#2995, FR-MC-056 AC5): Launch.Error holds
	// the launcher's raw English line, which the window never shows. ErrorBranchLeft: the ticket's branch is left from an
	// earlier try. ErrorNoWorkspace, ErrorNoAgent: this computer's setting (no workspace linked to the project, the agent
	// not installed). ErrorWorktree: the worktree could not be made. ErrorTicket: the ticket is not an open issue of the
	// project's repository. ErrorOther: anything else, which MoltenTerm's log details.
	ErrorBranchLeft  = "branchleft"
	ErrorNoWorkspace = "noworkspace"
	ErrorNoAgent     = "noagent"
	ErrorWorktree    = "worktree"
	ErrorTicket      = "ticket"
	ErrorOther       = "other"

	// MaxTries: a launch that failed to start this many times waits for the developer. A failure of this computer's
	// setting (EnvironmentError: no workspace linked, the agent not installed) is not counted.
	MaxTries = 3

	// MaxProjectLaunches and MaxLaunches bound what waits in the queue, for one project and in all: past them, add
	// refuses and the session does the work itself or waits.
	MaxProjectLaunches = 20
	MaxLaunches        = 100

	// What start-now answers. StartNowConfirm: the computer has no room and the developer did not confirm starting above
	// the budget (Reason says why it has none).
	StartNowStarted = "started"
	StartNowConfirm = "confirm"
	StartNowFailed  = "failed"

	MoveUp     = "up"
	MoveDown   = "down"
	MoveTop    = "top"
	MoveBottom = "bottom"

	// MaxBriefBytes bounds a brief: it is a text for an agent, not a file to carry.
	MaxBriefBytes = 512 * 1024
	maxTitleRunes = 200
	maxErrorRunes = 300
)

var (
	idPattern    = regexp.MustCompile(`^q[0-9a-f]{8,16}$`)
	routePattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,80}$`)
	tierPattern  = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
	refPattern   = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,200}$`)
)

// Launch is one queued launch, as the file keeps it.
type Launch struct {
	Id string `json:"id"`
	// Dir is the project's main checkout, where its worktree is cut from.
	Dir      string `json:"dir"`
	Ticket   int    `json:"ticket"`
	Title    string `json:"title,omitempty"`
	Provider string `json:"provider"`
	// Route is the delegation's route id (`sf agents route --record`), Tier the agent tier it names, when given.
	Route    string `json:"route"`
	Tier     string `json:"tier,omitempty"`
	Branch   string `json:"branch"`
	Priority string `json:"priority"`
	// After is the ticket whose pull request must be merged before this launch starts.
	After int `json:"after,omitempty"`
	// Milestone is the ticket's milestone, read with the ticket: the developer's priorities may name it (FR-MC-055).
	Milestone string `json:"milestone,omitempty"`
	// Pin is the place the developer gave the launch by hand inside its priority (1 first), 0 when none (#2986).
	Pin int64 `json:"pin,omitempty"`
	// BriefFile is MoltenTerm's own copy of the brief, in its data folder: the session's file may be gone by the start.
	BriefFile string `json:"brieffile"`
	State     string `json:"state"`
	Tries     int    `json:"tries,omitempty"`
	Error     string `json:"error,omitempty"`
	// ErrorCode is what Error says, as a code the window words (the Error* constants).
	ErrorCode string `json:"errorcode,omitempty"`
	// TicketUrl is the ticket's page on GitHub, kept once read so every window links the ticket without asking.
	TicketUrl string `json:"ticketurl,omitempty"`
	// Seq is the arrival order within a priority; a move or a failed start changes it.
	Seq       int64 `json:"seq"`
	CreatedAt int64 `json:"createdat"`
	UpdatedAt int64 `json:"updatedat"`
	ClaimedAt int64 `json:"claimedat,omitempty"`
	StartedAt int64 `json:"startedat,omitempty"`
	// RetryAt: after a failed start, the launch is not tried again before this time (unix ms).
	RetryAt int64 `json:"retryat,omitempty"`
	// ByHand: the developer started it (start-now), not the queue; Over: above the budget.
	ByHand bool `json:"byhand,omitempty"`
	Over   bool `json:"over,omitempty"`
	// Where the agent was started.
	WorkspaceId string `json:"workspaceid,omitempty"`
	TabId       string `json:"tabid,omitempty"`
	BlockId     string `json:"blockid,omitempty"`
	Worktree    string `json:"worktree,omitempty"`
	AgentName   string `json:"agentname,omitempty"`
	// The agent that queued the launch (#3169): its terminal and its first name then, "" when no named agent did.
	LeadBlockId string `json:"leadblockid,omitempty"`
	LeadName    string `json:"leadname,omitempty"`
}

// StartRecord is a launch that started, as the queue's file keeps it after the launch itself left the queue (a started launch
// is pruned after startedKeep): the scheduler counts the shares of the priorities over the last of them, so a restart of
// wavesrv does not forget what each priority has had.
type StartRecord struct {
	Dir       string `json:"dir"`
	Ticket    int    `json:"ticket,omitempty"`
	Milestone string `json:"milestone,omitempty"`
	// At is when it started (unix ms).
	At int64 `json:"at"`
}

// MaxStartRecords is how many starts the file keeps: the scheduler counts its shares over its last twenty.
const MaxStartRecords = 20

// Started is what the launcher made: the agent's terminal and where it works.
type Started struct {
	WorkspaceId string
	TabId       string
	BlockId     string
	Worktree    string
	AgentName   string
}

// TicketInfo is what GitHub says of a launch's ticket in the project's own repository (origin's, never upstream's).
type TicketInfo struct {
	// Open: an open issue of that repository; a pull request, a closed issue or another repository's is not.
	Open  bool
	Title string
	// Url is the issue's page.
	Url string
	// Milestone is the title of the issue's milestone, "" when it has none.
	Milestone string
}

// Scheduler is what orders the waiting launches when the developer's priorities are in force (pkg/molten/scheduler, #2986,
// FR-MC-055). Without one the queue orders its launches with Order, as it did before the priorities existed.
type Scheduler interface {
	// Order puts the waiting launches in the order they start; held says which of them nothing may start now, which keep
	// their place.
	Order(waiting []Launch, lastStart map[string]int64, held func(Launch) bool) []Launch
	// Waits says whether the launch must wait although this computer has room: a heavy run that finishes work, of its
	// priority or a better one, waits for a place, so the agents' room is kept for it. It stops nothing that runs.
	Waits(l Launch) bool
	// Started tells that a launch started, for the shares of the starts.
	Started(l Launch)
	// Tick is called at the start of each pass, with no lock held: the scheduler tells what it must tell the developer.
	Tick(ctx context.Context)
}

// EnvironmentError is a failed start that comes from this computer's setting, not from the launch (no workspace linked to
// the project, the agent not installed): it is tried again later and never counted towards MaxTries.
type EnvironmentError struct {
	Err error
}

func (e *EnvironmentError) Error() string {
	return e.Err.Error()
}

func (e *EnvironmentError) Unwrap() error {
	return e.Err
}

// Environment marks err as a failure of this computer's setting.
func Environment(err error) error {
	if err == nil {
		return nil
	}
	return &EnvironmentError{Err: err}
}

// CodedError is a failed start that says what failed as a code (the Error* constants), for the window to word.
type CodedError struct {
	Code string
	Err  error
}

func (e *CodedError) Error() string {
	return e.Err.Error()
}

func (e *CodedError) Unwrap() error {
	return e.Err
}

// Coded marks err with the code of what failed.
func Coded(code string, err error) error {
	if err == nil {
		return nil
	}
	return &CodedError{Code: code, Err: err}
}

// ErrorCodeOf is the code of a failed start, ErrorOther when the launcher gave none.
func ErrorCodeOf(err error) string {
	var coded *CodedError
	if errors.As(err, &coded) && coded.Code != "" {
		return coded.Code
	}
	return ErrorOther
}

// Row is a launch as the Snapshot shows it.
type Row struct {
	Launch
	Position        int    `json:"position,omitempty"`
	ProjectPosition int    `json:"projectposition,omitempty"`
	Why             string `json:"why,omitempty"`
	WaitingFor      int    `json:"waitingfor,omitempty"`
}

// Snapshot is the queue at one look.
type Snapshot struct {
	At        int64  `json:"at"`
	Available int    `json:"available"`
	Reason    string `json:"reason,omitempty"`
	Launches  []Row  `json:"launches"`
}

// AddRequest is `molten agent queue add`. Brief is the brief's text, read by wsh from the file the session named.
type AddRequest struct {
	Dir      string `json:"dir"`
	Ticket   int    `json:"ticket"`
	Title    string `json:"title,omitempty"`
	Provider string `json:"provider"`
	Route    string `json:"route"`
	Tier     string `json:"tier,omitempty"`
	Branch   string `json:"branch,omitempty"`
	Priority string `json:"priority,omitempty"`
	After    int    `json:"after,omitempty"`
	Brief    string `json:"brief"`
	// Token is the asking terminal's own (WAVETERM_JWT), which says whose sub-agent the launch is; never kept.
	Token string `json:"token,omitempty"`
}

// AddAnswer is the queued launch and its place.
type AddAnswer struct {
	Id              string `json:"id"`
	Position        int    `json:"position"`
	ProjectPosition int    `json:"projectposition"`
	Launch          Row    `json:"launch"`
}

type MoveRequest struct {
	Id    string `json:"id"`
	Where string `json:"where"`
}

type IdRequest struct {
	Id string `json:"id"`
}

// ListRequest filters the Snapshot to one project when Dir is set.
type ListRequest struct {
	Dir string `json:"dir,omitempty"`
}

// StartNowRequest is the developer's start-now; Confirmed: they were told the computer is loaded and start it anyway.
type StartNowRequest struct {
	Id        string `json:"id"`
	Confirmed bool   `json:"confirmed,omitempty"`
}

type StartNowAnswer struct {
	Status  string `json:"status"`
	Reason  string `json:"reason,omitempty"`
	Message string `json:"message,omitempty"`
	// ErrorCode is what Message says of a failed start, as a code the window words (the Error* constants).
	ErrorCode string `json:"errorcode,omitempty"`
	Launch    *Row   `json:"launch,omitempty"`
}

func validPriority(p string) bool {
	return p == PriorityHigh || p == PriorityNormal || p == PriorityLow
}

// priorityRank orders the priorities, the highest first.
func priorityRank(p string) int {
	switch p {
	case PriorityHigh:
		return 0
	case PriorityLow:
		return 2
	}
	return 1
}

// ValidId tells whether id is a launch id.
func ValidId(id string) bool {
	return idPattern.MatchString(id)
}

// validBranch is a conservative check of a branch name: the launcher hands it to git.
func validBranch(b string) bool {
	if !refPattern.MatchString(b) || strings.HasPrefix(b, "-") || strings.HasPrefix(b, "/") || strings.HasSuffix(b, "/") {
		return false
	}
	if strings.Contains(b, "..") || strings.Contains(b, "//") || strings.HasSuffix(b, ".lock") || strings.HasSuffix(b, ".") {
		return false
	}
	for _, part := range strings.Split(b, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}

// TicketBranch tells whether branch is the ticket's own: feature/<ticket>-… or fix/<ticket>-…, the workflow's match. A
// launch never works on any other branch: not the trunk, not the pull requests' target, not another ticket's.
func TicketBranch(branch string, ticket int) bool {
	if ticket <= 0 || !validBranch(branch) {
		return false
	}
	for _, prefix := range []string{"feature/", "fix/"} {
		rest, ok := strings.CutPrefix(branch, prefix)
		if !ok {
			continue
		}
		number := fmt.Sprint(ticket)
		if rest == number || strings.HasPrefix(rest, number+"-") {
			return true
		}
	}
	return false
}

// check validates what a request holds by itself; the folder and the provider are checked by the runner.
func (req AddRequest) check() error {
	if req.Ticket <= 0 {
		return fmt.Errorf("--ticket must be the ticket's number")
	}
	if !routePattern.MatchString(req.Route) {
		return fmt.Errorf("--route must be the route id `sf agents route --record` printed")
	}
	if req.Tier != "" && !tierPattern.MatchString(req.Tier) {
		return fmt.Errorf("--tier must be a tier name such as build or plan")
	}
	if req.Branch != "" && !TicketBranch(req.Branch, req.Ticket) {
		return fmt.Errorf("--branch must be the ticket's own branch, feature/%d-<description> or fix/%d-<description>, not %q", req.Ticket, req.Ticket, req.Branch)
	}
	if req.Priority != "" && !validPriority(req.Priority) {
		return fmt.Errorf("--priority must be high, normal or low")
	}
	if req.After < 0 || (req.After > 0 && req.After == req.Ticket) {
		return fmt.Errorf("--after must be the number of another ticket")
	}
	if strings.TrimSpace(req.Brief) == "" {
		return fmt.Errorf("the brief is empty")
	}
	if len(req.Brief) > MaxBriefBytes {
		return fmt.Errorf("the brief is %d bytes, more than %d", len(req.Brief), MaxBriefBytes)
	}
	if !utf8.ValidString(req.Brief) {
		return fmt.Errorf("the brief is not text")
	}
	return nil
}

// CleanLine makes text one line, bounded.
func CleanLine(text string, max int) string {
	line := strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(line) <= max {
		return line
	}
	runes := []rune(line)
	return string(runes[:max-1]) + "…"
}

var slugDrop = regexp.MustCompile(`[^a-z0-9]+`)

// slug is a branch's description part from a title.
func slug(title string) string {
	s := strings.Trim(slugDrop.ReplaceAllString(strings.ToLower(title), "-"), "-")
	if len(s) > 40 {
		s = strings.TrimRight(s[:40], "-")
	}
	return s
}

// DefaultBranch is the branch of a launch the session named none for: the project's feature naming, the ticket first.
func DefaultBranch(pattern string, ticket int, title string) string {
	description := slug(title)
	if description == "" {
		description = "agent-launch"
	}
	if strings.TrimSpace(pattern) == "" || !strings.Contains(pattern, "{N}") {
		pattern = "feature/{N}-{description}"
	}
	branch := strings.NewReplacer("{N}", fmt.Sprint(ticket), "{description}", description).Replace(strings.TrimSpace(pattern))
	if !TicketBranch(branch, ticket) {
		return fmt.Sprintf("feature/%d-%s", ticket, description)
	}
	return branch
}
