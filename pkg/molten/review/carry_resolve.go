// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/release"
	"github.com/wavetermdev/waveterm/pkg/molten/reviewsession"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// A carry that conflicts (FR-REL-008 AC3, #2912): the fix of a pull request merged into the frozen milestone's release
// line, carried to the trunk, touches code the trunk changed. MoltenTerm opened nothing and told the developer; their
// click on Hand it to the agent starts the project's coding agent here, as the release resolve starts one
// (release_resolve.go): in a new copy of the target, detached, in MoltenTerm's data folder, never in the project's
// checkout; with a brief that names the commits, the files in conflict, the branch and the pull request body whose marker
// lets the next pass of the watch recognise the carry. The agent never pushes the trunk or the line and never merges.

const (
	CarryResolveCommand = "moltenreviewcarryresolve"

	// AgentOriginCarry: the agent carries a fix to the trunk by hand (FR-REL-008).
	AgentOriginCarry = "carry"

	carryDirName  = "carry"
	carryTreePre  = "carry-"
	carryNoticeAt = "carry:agent:"
	maxCarryPicks = 50
	maxCarryFiles = 100
	maxCarryText  = 200
	carryBodyExt  = "-body.md"
)

type CarryResolveRequest struct {
	Dir    string `json:"dir"`
	Ticket int    `json:"ticket,omitempty"`
	// Pr: the pull request merged into the line that is carried.
	Pr int `json:"pr"`
	// From: the release line; To: the branch the fix goes to; Branch: the carry's branch.
	From   string `json:"from"`
	To     string `json:"to"`
	Branch string `json:"branch"`
	// Title: the source's title; PrTitle: the carry pull request's title; Source: its line in the body.
	Title   string `json:"title,omitempty"`
	PrTitle string `json:"prtitle,omitempty"`
	Source  string `json:"source,omitempty"`
	// Commits: the commits to cherry-pick, oldest first; Mainline: 1 when the first is a merge commit.
	Commits  []string `json:"commits"`
	Mainline int      `json:"mainline,omitempty"`
	// Files: what conflicted.
	Files       []string `json:"files,omitempty"`
	Mode        string   `json:"mode"`
	WorkspaceId string   `json:"workspaceid"`
	TabName     string   `json:"tabname,omitempty"`
	Agent       string   `json:"agent,omitempty"`
}

func (req CarryResolveRequest) check() error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	if req.Pr <= 0 || req.Ticket < 0 {
		return fmt.Errorf("pr must be the merged pull request that is carried")
	}
	for what, ref := range map[string]string{"from": req.From, "to": req.To, "branch": req.Branch} {
		if !reviewsession.ValidRef(ref) {
			return fmt.Errorf("%s must be a branch name", what)
		}
	}
	if req.From == req.To {
		return fmt.Errorf("a fix is carried from one branch to another")
	}
	if len(req.Commits) == 0 || len(req.Commits) > maxCarryPicks {
		return fmt.Errorf("commits must list the commits to carry, at most %d", maxCarryPicks)
	}
	for _, sha := range req.Commits {
		if !reviewsession.IsOid(sha) {
			return fmt.Errorf("each commit must be a commit id")
		}
	}
	if req.Mainline < 0 || req.Mainline > 1 {
		return fmt.Errorf("mainline must be 0 or 1")
	}
	if len(req.Files) > maxCarryFiles {
		return fmt.Errorf("files must list at most %d files", maxCarryFiles)
	}
	return req.restartRequest().checkStart()
}

func (req CarryResolveRequest) restartRequest() RestartRequest {
	return RestartRequest{PrKey: PrKey{}, Dir: req.Dir, HeadRef: req.To, BaseRef: req.To, Start: true,
		Mode: req.Mode, WorkspaceId: req.WorkspaceId, TabName: req.TabName, Agent: req.Agent}
}

// carryKey: one agent per carry at a time.
func (req CarryResolveRequest) carryKey() PrKey {
	return PrKey{Repo: "carry:" + filepath.Clean(req.Dir) + "@" + req.Branch}
}

func carryNoticeKey(f agentFollow) string {
	return carryNoticeAt + strings.ToLower(f.req.Dir) + "@" + f.origin.Branch + ":"
}

// oneLine keeps what the client sent to one short line: it goes in a brief and a prompt, never as it came.
func oneLine(text string, limit int) string {
	text = strings.Join(strings.FieldsFunc(text, func(r rune) bool { return r < 0x20 || r == 0x7f }), " ")
	if runes := []rune(text); len(runes) > limit {
		text = string(runes[:limit]) + "…"
	}
	return strings.TrimSpace(text)
}

// shellQuote makes text one word a shell passes on as it is: in single quotes nothing is interpolated, so a pull request
// title that holds $(…), backticks or a double quote cannot run anything when the agent pastes the line of the brief.
func shellQuote(text string) string {
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}

func (req CarryResolveRequest) clean() CarryResolveRequest {
	req.Dir = filepath.Clean(req.Dir)
	req.Title, req.PrTitle, req.Source = oneLine(req.Title, maxCarryText), oneLine(req.PrTitle, maxCarryText), oneLine(req.Source, 2*maxCarryText)
	files := make([]string, 0, len(req.Files))
	for _, name := range req.Files {
		if name = oneLine(name, maxCarryText); name != "" {
			files = append(files, name)
		}
	}
	req.Files = files
	return req
}

func (req CarryResolveRequest) what() string {
	return fmt.Sprintf("the fix of #%d", req.Pr)
}

// carryPromptLine holds the rules that must hold even if the brief is not read; it fits the guarded typing path.
func carryPromptLine(req CarryResolveRequest, briefPath string) string {
	return fmt.Sprintf("Carrying %s from %s to %s conflicts (%d files). Resolve it in your copy: branch %s, git cherry-pick -x, "+
		"push, then a PR into %s. Never push %s or %s, never merge, never force-push. Brief: %s",
		req.what(), req.From, req.To, len(req.Files), req.Branch, req.To, req.To, req.From, briefPath)
}

func renderCarryBrief(req CarryResolveRequest, tree string, bodyPath string, commit string, outcomePath string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Carry %s from %s to %s\n\n", req.what(), req.From, req.To)
	b.WriteString("MoltenTerm wrote this brief when the developer clicked Hand it to the agent on a carry that conflicts: a pull request " +
		"was merged into the release line, its fix must reach the trunk too, and cherry-picking it onto the trunk conflicts. " +
		"MoltenTerm opened nothing and pushed nothing. The developer asks you to do the carry by hand, within the rules below; " +
		"MoltenTerm tells them what you did. " + agentrequest.Provenance + "You work under the developer's usual permissions.\n\n")
	if req.Source != "" {
		fmt.Fprintf(&b, "- Source: %s\n", req.Source)
	}
	if req.Ticket > 0 {
		fmt.Fprintf(&b, "- Ticket: #%d\n", req.Ticket)
	}
	fmt.Fprintf(&b, "- Merged into: %s (the release line)\n- Goes to: %s\n- Branch to make: %s\n", req.From, req.To, req.Branch)
	fmt.Fprintf(&b, "- Project: %s\n- Your copy of origin/%s (detached): %s\n", req.Dir, req.To, tree)
	if len(req.Files) > 0 {
		b.WriteString("- Files that conflict:\n")
		for _, name := range req.Files {
			fmt.Fprintf(&b, "  - `%s`\n", name)
		}
	}
	pick := "git cherry-pick -x"
	if req.Mainline > 0 {
		pick += " -m 1"
	}
	b.WriteString("- Commits to carry, oldest first:\n")
	for _, sha := range req.Commits {
		fmt.Fprintf(&b, "  - `%s`\n", sha)
	}
	b.WriteString("\n## Rules\n\n")
	fmt.Fprintf(&b, "- Never push to %s, %s or main, never force-push, never merge a pull request, never change a ticket's status.\n", req.To, req.From)
	b.WriteString("- Never touch the project's main checkout or another worktree: work only in your copy.\n")
	b.WriteString("- Keep what the fix does, not what its lines look like: the trunk may have moved the code, so carry the intent onto the trunk's version.\n\n")
	b.WriteString("## Steps\n\n")
	fmt.Fprintf(&b, "1. In your copy, make the branch: `git switch -c %s`. When origin has a branch of that name already (`git ls-remote --heads origin %s`), someone began this carry: read it first, and if it is not the carry of this pull request, end the name with -2.\n", req.Branch, req.Branch)
	fmt.Fprintf(&b, "2. Carry the commits in order with `%s <commit>`: `-x` writes the original's id in the message, which is how MoltenTerm recognises the carry. Resolve each conflict, `git add`, `git cherry-pick --continue`.\n", pick)
	fmt.Fprintf(&b, "3. Run the project's checks that cover the files you changed. A commit you write yourself follows the project's format `%s`.\n", commit)
	fmt.Fprintf(&b, "4. Push the branch, plain: `git push -u origin %s`.\n", req.Branch)
	fmt.Fprintf(&b, "5. Open the pull request into %s: `gh pr create --base %s --head %s --title %s --body-file %s`. Do not edit the body file: its marker line is how the watch knows this pull request carries the fix, so it never opens a second one.\n", req.To, req.To, req.Branch, shellQuote(req.PrTitle), shellQuote(bodyPath))
	fmt.Fprintf(&b, "6. Last, write one line in the developer's language to %s: what you did (\"carried #%d to %s: PR #<n>, merge it\"). When you stop for a decision, or give up, start the line with `needs you:` and say why. Then end your turn: MoltenTerm tells the developer.\n", outcomePath, req.Pr, req.To)
	return b.String()
}

// carryBrief writes the brief and the pull request's body in MoltenTerm's data folder, never in the project:
// <data>/molten/reviews/local/carry/<project digest>-<branch>.md, the body beside it; the last outcome line goes.
func (r *Restarter) carryBrief(req CarryResolveRequest, tree string) (string, string, error) {
	dir := filepath.Join(r.env.DataDir, "molten", "reviews", releaseNoRepo, carryDirName)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", "", err
	}
	project := filepath.Base(reviewsession.ReviewTreesDir(r.env.DataDir, req.Dir))
	base := filepath.Join(dir, unsafeNameRe.ReplaceAllString(project, "-")+"-"+unsafeNameRe.ReplaceAllString(req.Branch, "-"))
	path, bodyPath := base+".md", base+carryBodyExt
	outcome := investigateOutcomePath(path)
	if err := os.Remove(outcome); err != nil && !os.IsNotExist(err) {
		return "", "", err
	}
	source := req.Source
	if source == "" {
		source = fmt.Sprintf("#%d %s", req.Pr, req.Title)
	}
	body := release.CarryBody(req.Pr, req.Ticket, req.From, req.To, strings.TrimSpace(source))
	if err := os.WriteFile(bodyPath, []byte(body+"\n"), 0600); err != nil {
		return "", "", err
	}
	text := renderCarryBrief(req, tree, bodyPath, r.commitFormat(req.Dir, req.Ticket), outcome)
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		return "", "", err
	}
	return path, bodyPath, nil
}

// AskCarryResolve is the developer's click on Hand it to the agent on the notification of a carry that conflicts: a new
// agent starts in its own copy of the target with the carry's brief.
func (r *Restarter) AskCarryResolve(ctx context.Context, req CarryResolveRequest) (RestartResult, error) {
	if err := req.check(); err != nil {
		return RestartResult{}, err
	}
	req = req.clean()
	key := req.carryKey()
	if !r.claim(key) {
		return RestartResult{Status: RestartBusy, Reason: RestartReasonInFlight,
			Message: "An agent is already being started for this carry."}, nil
	}
	defer r.release(key)
	if release.CarryHanded(req.Dir, release.CarrySourceKey(req.Pr)) {
		return RestartResult{Status: RestartBusy, Reason: RestartReasonInFlight, Branch: req.Branch,
			Message: "An agent already works on this carry."}, nil
	}
	rreq := req.restartRequest()
	result := RestartResult{Branch: req.Branch}
	agent, choice := r.pickAgent(ctx, rreq)
	noteChoice(&result, choice)
	if agent == "" {
		result.Status = RestartNoAgent
		if choice.Missing {
			result.Reason = RestartReasonAgentMissing
			result.Message = choice.MissingText() + ". Nothing was started."
			return result, nil
		}
		result.Message = agentchoice.NoneText() + ". Nothing was started."
		return result, nil
	}
	if r.env.OpenTerminal == nil || r.env.AgentTab == nil {
		result.Status, result.Reason, result.Message = RestartFailed, RestartReasonTerminal, "MoltenTerm cannot open terminals yet: try again in a moment."
		return result, nil
	}
	tree, err := r.detachedCopy(ctx, req.Dir, req.To, carryTreePre+unsafeNameRe.ReplaceAllString(req.Branch, "-"))
	if err != nil {
		result.Status, result.Reason, result.Message = RestartFailed, RestartReasonWorktree, err.Error()
		return result, nil
	}
	result.Worktree, result.WorktreeCreated = tree, true
	briefPath, _, err := r.carryBrief(req, tree)
	if err != nil {
		r.git(ctx, req.Dir, "worktree", "remove", "--force", tree)
		result.Status, result.Reason, result.Message = RestartFailed, RestartReasonBrief, fmt.Sprintf("the brief could not be written: %v", err)
		return result, nil
	}
	result.BriefPath = briefPath
	origin := AgentOrigin{Kind: AgentOriginCarry, Number: req.Pr, Branch: req.Branch, Base: req.To, From: req.From, Ticket: req.Ticket,
		Mode: req.Mode, At: r.env.Now().UnixMilli()}
	name := req.TabName
	if name == "" {
		name = "Carry #" + strconv.Itoa(req.Pr)
	}
	tabId, err := r.env.AgentTab(ctx, req.WorkspaceId, name, waveobj.MetaMapType{AgentTabMetaKey: "carry:" + req.Branch},
		req.Mode == AgentModeBackground)
	if err != nil {
		r.git(ctx, req.Dir, "worktree", "remove", "--force", tree)
		result.Status, result.Reason, result.Message = RestartFailed, RestartReasonTerminal, fmt.Sprintf("The agent's tab could not be made: %v", err)
		return result, nil
	}
	line := carryPromptLine(req, briefPath)
	meta := waveobj.MetaMapType{
		waveobj.MetaKey_View:       "term",
		waveobj.MetaKey_Controller: "shell",
		waveobj.MetaKey_CmdCwd:     tree,
		molten.WorktreeMetaKey:     tree,
		OriginMetaKey:              origin,
	}
	blockId, _, err := r.openAgent(describe(ctx, aboutCarry(req, briefPath)), tabId, meta, agent, nil, line)
	result.BlockId, result.Agent, result.AgentName = blockId, agent, molten.AgentDisplayName(agent)
	result.TabId, result.Hidden = tabId, req.Mode == AgentModeBackground
	if blockId == "" {
		if r.env.CloseTab != nil {
			if cerr := r.env.CloseTab(ctx, tabId); cerr == nil {
				result.TabId = ""
			}
		}
		r.git(ctx, req.Dir, "worktree", "remove", "--force", tree)
		result.Status, result.Reason = RestartFailed, RestartReasonNotStarted
		result.Message = fmt.Sprintf("The agent was not started (%v).", err)
		return result, nil
	}
	release.MarkCarryHanded(req.Dir, release.CarrySourceKey(req.Pr))
	r.startFollow(agentFollow{req: rreq, origin: origin, tree: tree, created: true, blockId: blockId, tabId: tabId,
		agent: agent, outcomePath: investigateOutcomePath(briefPath)})
	result.Status = RestartStarted
	result.Message = fmt.Sprintf("%s started in %s.", result.AgentName, tree)
	return result, nil
}

// followCarry follows a carry agent: once it stops, its outcome line goes to the developer by notification (a warning
// when it needs them, or when it stopped out of sight without one); once its terminal is gone, the copy MoltenTerm made
// goes when nothing is left in it, and the watch may carry the fix again (release.CarryHanded). False when the follow
// ends.
func (r *Restarter) followCarry(ctx context.Context, f agentFollow, st *followState) bool {
	if r.env.BlockExists != nil && !r.env.BlockExists(ctx, f.blockId) {
		release.UnmarkCarryHanded(f.req.Dir, release.CarrySourceKey(f.origin.Number))
		r.removeCopy(ctx, f, "carry #"+strconv.Itoa(f.origin.Number))
		return false
	}
	run, ok := r.agentRunOf(f.blockId)
	if ok {
		st.sawRun = true
	}
	running := ok && run.Running
	if running && run.State == molten.AgentStateWorking {
		st.sawWorking = true
		return true
	}
	if running && (run.State == molten.AgentStateWaiting || run.State == molten.AgentStateError) {
		return true
	}
	stopped := (st.sawRun && !running) || st.sawWorking || run.State == molten.AgentStateDone
	if !stopped {
		return true
	}
	name := agentName(run, f.agent)
	outcome := readOutcome(f.outcomePath)
	pr, to := strconv.Itoa(f.origin.Number), f.origin.Base
	if outcome == "" {
		if f.origin.Mode != AgentModeBackground || st.notice == "-" {
			return true
		}
		st.notice = "-"
		r.notifyCarry(ctx, f, "warning", name+" stopped on the carry of #"+pr+" without saying what it did: its terminal says.",
			uimsg.Make("notif.carry.agentSilent", "name", name, "pr", pr),
			uimsg.Make("notif.carry.agentNeedsTitle", "name", name, "pr", pr, "to", to))
		return true
	}
	if st.notice == outcome {
		return true
	}
	st.notice = outcome
	if reason, needs := outcomeNeedsYou(outcome); needs {
		r.notifyCarry(ctx, f, "warning", name+": "+reason, uimsg.Make("notif.carry.agentOutcome", "name", name, "outcome", reason),
			uimsg.Make("notif.carry.agentNeedsTitle", "name", name, "pr", pr, "to", to))
		return true
	}
	r.notifyCarry(ctx, f, "success", name+": "+outcome, uimsg.Make("notif.carry.agentOutcome", "name", name, "outcome", outcome),
		uimsg.Make("notif.carry.agentDoneTitle", "pr", pr, "to", to))
	return true
}

func (r *Restarter) notifyCarry(ctx context.Context, f agentFollow, kind string, message string, text *uimsg.Text, title *uimsg.Text) {
	pr, to := title.Vars["pr"], title.Vars["to"]
	english := map[string]string{
		"notif.carry.agentNeedsTitle": title.Vars["name"] + " needs you on the carry of #" + pr + " to " + to,
		"notif.carry.agentDoneTitle":  "Carry of #" + pr + " to " + to + " looked into",
	}[title.Code]
	r.notify(ctx, molten.NotificationInput{
		Key:         carryNoticeKey(f),
		Source:      "agent",
		Kind:        kind,
		Boss:        true,
		Title:       english,
		TitleText:   title,
		Message:     message,
		MessageText: text,
		WorkspaceId: f.req.WorkspaceId,
		TabId:       f.tabId,
		BlockId:     f.blockId,
		Actions:     []molten.NotificationAction{f.terminalAction()},
	})
}
