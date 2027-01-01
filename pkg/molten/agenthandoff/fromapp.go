// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// A request MoltenTerm itself writes to an agent (#1143): the developer's click in a window is its approval, so no
// pair approval is asked, and its text is MoltenTerm's own, never taken from a page or a file. It goes the handoffs'
// way: a brief in MoltenTerm's data folder, a short prompt typed when the receiver's prompt is idle, queued until then
// (#1092), whatever the agentic CLI. The receiver ends with one outcome line next to the brief, which tells MoltenTerm
// what became of the request.

const (
	// AppName is the sender of a request MoltenTerm writes, in the logs and the name of its folder. The agent reads
	// agentrequest.SignedName.
	AppName = "MoltenTerm"
	// OutcomeFileName: the receiver's one outcome line, next to the brief.
	OutcomeFileName = "outcome.txt"

	errAppNotStarted = "the agent handoffs are not started"
)

// AppRequest is a request MoltenTerm writes to the agent in ToBlockId. Closing replaces the brief's ending, which asks
// for the outcome line, when MoltenTerm does not follow that line (#1779).
type AppRequest struct {
	ToBlockId string
	Goal      string
	Context   string
	Closing   string
	// Key names the task (#2145): a request whose key is already queued for the receiver is not queued twice, the
	// answer names the brief that waits.
	Key string
	// Applies tells whether the request still applies to the world it was written for (the PR is open, its head is the
	// one asked about, a problem remains). It is asked before a queued request is typed, now and then while it waits,
	// and before the developer is told it did not arrive: false drops the request without a word. nil: it always
	// applies. A request that waits an hour is not the request the developer clicked.
	Applies func(ctx context.Context) bool
	// Resend is the notification action that sends the request again, offered when it expired and still applies.
	Resend *molten.NotificationAction
	// About is what the Conversation view says of the request (FR-CONV-007); without one, what ctx carries
	// (agentrequest.With), else the goal as it is.
	About agentrequest.Request
}

// LeadQuery names the lead agent a piece of work belongs to (#1779). FirstName and Agent come from the work's
// signature, BlockId from the sub-agent registry's parent session; ProjectDir is the project the work belongs to.
type LeadQuery struct {
	FirstName  string
	BlockId    string
	Agent      string
	ProjectDir string
}

// LeadFound is the running agent a LeadQuery names, and where it is.
type LeadFound struct {
	BlockId     string
	FirstName   string
	Agent       string
	AgentName   string
	State       string
	TabId       string
	WorkspaceId string
	// WorkspaceName: filled by AppAgents, for a list the developer picks from.
	WorkspaceName string
	Folder        string
	ProjectDir    string
}

// AppSent is where a request went: its delivery status (StatusDelivered, StatusTyped or StatusQueued), the receiver's
// first name, the brief and the outcome line's path.
type AppSent struct {
	Status      string
	To          string
	BriefPath   string
	OutcomePath string
}

var shared = struct {
	lock    sync.Mutex
	manager *Manager
}{}

func setShared(m *Manager) {
	shared.lock.Lock()
	defer shared.lock.Unlock()
	shared.manager = m
}

func sharedManager() *Manager {
	shared.lock.Lock()
	defer shared.lock.Unlock()
	return shared.manager
}

// SendFromApp sends MoltenTerm's own request through the running handoffs.
func SendFromApp(ctx context.Context, req AppRequest) (AppSent, error) {
	Start()
	m := sharedManager()
	if m == nil {
		return AppSent{}, errors.New(errAppNotStarted)
	}
	return m.SendFromApp(ctx, req)
}

// FindLead says which running agent a LeadQuery names, through the running handoffs.
func FindLead(ctx context.Context, q LeadQuery) (LeadFound, bool) {
	Start()
	m := sharedManager()
	if m == nil {
		return LeadFound{}, false
	}
	return m.FindLead(ctx, q)
}

// AppAgents lists the running local agents MoltenTerm's own requests may go to, with their terminals and where they
// are (#2336), through the running handoffs.
func AppAgents(ctx context.Context) []LeadFound {
	Start()
	m := sharedManager()
	if m == nil {
		return nil
	}
	return m.AppAgents(ctx)
}

// NameLocks lists the first names locked for a project, in the order they were locked (FR-CONT-014), through the
// running handoffs.
func NameLocks() []molten.AgentNameLock {
	Start()
	m := sharedManager()
	if m == nil {
		return nil
	}
	return m.env.NameLocks()
}

// AppAgents: the running local agents with a first name, each with its terminal and where it is.
func (m *Manager) AppAgents(ctx context.Context) []LeadFound {
	var rtn []LeadFound
	for _, e := range m.activeParties(ctx) {
		loc, err := m.env.Locate(ctx, e.blockId)
		if err != nil || !loc.Local {
			continue
		}
		rtn = append(rtn, LeadFound{BlockId: e.blockId, FirstName: e.FirstName, Agent: e.Agent, AgentName: e.AgentName,
			State: e.State, TabId: loc.TabId, WorkspaceId: loc.WorkspaceId, WorkspaceName: loc.WorkspaceName, Folder: loc.Folder,
			ProjectDir: loc.ProjectDir})
	}
	return rtn
}

// FindLead resolves the lead among the running local agents. A session whose terminal the registry names is the lead
// whatever its name; a signature's first name only counts for an agent of the same CLI in the same project, since
// first names are given again once a session ends and another session may hold it now. The project is matched exactly,
// never by one folder lying in the other (#2960): a first name may come from a pull request's text, and this path has no
// workspace check, so an agent whose project is a wide folder (the home folder) must not answer for every repository.
func (m *Manager) FindLead(ctx context.Context, q LeadQuery) (LeadFound, bool) {
	active := m.activeParties(ctx)
	var found activeAgent
	switch {
	case q.BlockId != "":
		for _, e := range active {
			if e.blockId == q.BlockId {
				found = e
				break
			}
		}
	case cleanLine(q.FirstName) != "":
		e, ok := resolve(active, cleanLine(q.FirstName))
		if !ok || (q.Agent != "" && e.Agent != q.Agent) {
			return LeadFound{}, false
		}
		found = e
	}
	if found.blockId == "" {
		return LeadFound{}, false
	}
	loc, err := m.env.Locate(ctx, found.blockId)
	if err != nil || !loc.Local {
		return LeadFound{}, false
	}
	if q.BlockId == "" && q.ProjectDir != "" && loc.ProjectDir != "" && !samePath(loc.ProjectDir, q.ProjectDir) {
		return LeadFound{}, false
	}
	return LeadFound{BlockId: found.blockId, FirstName: found.FirstName, Agent: found.Agent, AgentName: found.AgentName,
		State: found.State, TabId: loc.TabId, WorkspaceId: loc.WorkspaceId, Folder: loc.Folder, ProjectDir: loc.ProjectDir}, true
}

// OutcomePathOf is the outcome line's path of a brief.
func OutcomePathOf(briefPath string) string {
	if briefPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(briefPath), OutcomeFileName)
}

// SendFromApp delivers MoltenTerm's request to a running local agent; a pane without one cannot take it.
func (m *Manager) SendFromApp(ctx context.Context, req AppRequest) (AppSent, error) {
	run, ok := m.env.Run(req.ToBlockId)
	if !ok || !run.Running {
		return AppSent{}, errors.New("no agent runs in that terminal")
	}
	loc, err := m.env.Locate(ctx, req.ToBlockId)
	if err != nil {
		return AppSent{}, fmt.Errorf("the agent's terminal could not be found")
	}
	if !loc.Local {
		return AppSent{}, errors.New(errRemote)
	}
	brief, err := cleanBrief(Brief{Goal: req.Goal, Context: req.Context}, loc.Folder)
	if err != nil {
		return AppSent{}, err
	}
	brief.Closing = cut(cleanBlock(req.Closing), maxContextLen)
	from := Party{FirstName: AppName, App: true, Came: describedBy(ctx, req).Came()}
	to := m.party(req.ToBlockId, run, true, loc)
	if path, queued := m.queuedWithKey(req.ToBlockId, req.Key); queued {
		m.logf("%s MoltenTerm to=%q already queued, not queued twice: %s\n", logPrefix, to.callName(), path)
		return AppSent{Status: StatusQueued, To: to.FirstName, BriefPath: path, OutcomePath: OutcomePathOf(path)}, nil
	}
	path, err := writeBrief(m.env.DataDir(), from, to, brief, m.now())
	if err != nil {
		return AppSent{}, fmt.Errorf("MoltenTerm could not write the brief: %v", err)
	}
	d := &delivery{from: from, to: to, line: promptLine(from, brief, path), briefPath: path, queuedAt: m.now(),
		key: req.Key, applies: req.Applies, resend: req.Resend, about: aboutApp(ctx, req, brief, path)}
	res, err := m.deliver(ctx, d)
	if err != nil {
		return AppSent{}, err
	}
	m.logf("%s MoltenTerm to=%q %s: %s\n", logPrefix, to.callName(), res.Status, path)
	return AppSent{Status: res.Status, To: to.FirstName, BriefPath: path, OutcomePath: OutcomePathOf(path)}, nil
}

// renderAppBrief: MoltenTerm's request, its goal and context, and the outcome line that ends it.
func renderAppBrief(from Party, to Party, b Brief, now time.Time, outcomePath string) string {
	came, wrote := "", "MoltenTerm wrote this request itself"
	switch from.Came {
	case agentrequest.CameByClick:
		came, wrote = ", on the developer's click", "MoltenTerm wrote this request itself when the developer clicked in its window"
	case agentrequest.CameAlone:
		came, wrote = ", without a click of the developer's", "MoltenTerm wrote this request by itself, without a click of the developer's"
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "# Request from %s to %s\n\n", agentrequest.SignedName, to.callName())
	fmt.Fprintf(&sb, "- **From:** Brokk, the voice of %s%s\n", AppName, came)
	fmt.Fprintf(&sb, "- **To:** %s (you)\n", partyLine(to))
	fmt.Fprintf(&sb, "- **Sent:** %s\n", now.Format("2006-01-02 15:04"))
	fmt.Fprintf(&sb, "\n%s: no agent, no page and no model wrote it. ", wrote)
	sb.WriteString("It lives in MoltenTerm's data folder, outside every project: do not copy it into a project.\n")
	sb.WriteString("\n## Goal\n\n")
	sb.WriteString(b.Goal)
	sb.WriteString("\n")
	if b.Context != "" {
		sb.WriteString("\n## Context\n\n")
		sb.WriteString(b.Context)
		sb.WriteString("\n")
	}
	sb.WriteString("\n## Then\n\n")
	if b.Closing != "" {
		sb.WriteString(b.Closing)
		sb.WriteString("\n")
		return sb.String()
	}
	fmt.Fprintf(&sb, "Last, write one line to %s: what you did. When you leave something for the developer (a question, "+
		"a decision, work to finish first), start the line with `needs you:` and say why in a few words, in the developer's "+
		"language. Then end your turn: MoltenTerm shows the developer that line and takes them to your terminal.\n", outcomePath)
	return sb.String()
}
