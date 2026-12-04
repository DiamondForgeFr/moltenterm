// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package secfix

import (
	"fmt"
	"slices"
	"sort"
	"strings"
)

// The security fix (FR-REV-036 AC9 to AC13): one per set of advisories, kept per project. This file holds what a fix is
// and what the developer's consent to start one on its own is; it starts nothing, so the launcher in pkg/molten/review and
// the Integration list's answer read the same record.

// The setting that lets MoltenTerm start the fix without a click, and the developer's confirmation of it, written by the
// window in the client's meta. A terminal cannot write molten:* keys on the client (pkg/molten/metaguard) nor set the
// setting (pkg/wshrpc/wshserver configguard); an agent writing settings.json by hand gets the setting without the
// confirmation, which counts as off. Must match frontend/moltenterm-shell/settings/settings-catalog.ts ConfirmConsentKeys.
const (
	SettingKey = "review:securityfix"
	ConsentKey = "molten:securityfix"
)

// What the developer said about starting the fix on its own: never asked (the block asks once), no (MoltenTerm only offers
// it), or yes.
const (
	ConsentUnasked = "unasked"
	ConsentOff     = "off"
	ConsentOn      = "on"
)

// ConsentOf reads the developer's answer from the setting (nil when unset) and the client's meta. The setting alone never
// turns it on: the confirmation must be there too.
func ConsentOf(setting *bool, clientMeta map[string]any) string {
	if setting == nil {
		return ConsentUnasked
	}
	if !*setting {
		return ConsentOff
	}
	if at, ok := clientMeta[ConsentKey].(float64); ok && at > 0 {
		return ConsentOn
	}
	return ConsentOff
}

// The states of a fix. Waiting: starting it is held back (Reason says why); Working: its agent works; NeedsYou: it waits
// for the developer (Reason says why, Outcome is the agent's own line); Ready: its pull request is ready for the
// developer's merge; Merged: it landed; Stopped and Failed: it ended, and is never started again on its own.
const (
	FixWaiting  = "waiting"
	FixWorking  = "working"
	FixNeedsYou = "needsyou"
	FixReady    = "ready"
	FixMerged   = "merged"
	FixStopped  = "stopped"
	FixFailed   = "failed"
)

// Why a fix waits or needs the developer, as codes the window words in the interface language.
const (
	ReasonMachineBusy  = "machinebusy"
	ReasonAgentLimit   = "agentlimit"
	ReasonLaunchFailed = "launchfailed"
	ReasonNoAgent      = "noagent"
	ReasonNoWorkspace  = "noworkspace"
	ReasonAgentOutcome = "outcome"
	ReasonNoPr         = "nopr"
	ReasonChecksFailed = "checksfailed"
	ReasonNewAdvisory  = "newadvisory"
	ReasonAgentGone    = "agentgone"
	ReasonPrClosed     = "prclosed"
	ReasonNotReady     = "notready"
	// ReasonStalled: its agent showed no sign of work for a while and opened no pull request (#2819). ReasonTicketClosed: the
	// fix's ticket was closed while no pull request of its own was there, so the fix ended.
	ReasonStalled      = "stalled"
	ReasonTicketClosed = "ticketclosed"
)

// What a fix does with the advisories: it bumps the dependency to the fixed version, or records that they do not apply
// (a review with its evidence, never an exception). Read from the PR once the agent says which.
const (
	ResolutionBump          = "bump"
	ResolutionNotApplicable = "notapplicable"
)

// What became of a pull request the merge of a fix unblocked (FR-REV-036 AC15). Updated: its head held none of the fix, so
// its branch was updated onto the trunk and its checks run again with it; Rerun: it held the fix already, so its failed
// checks were run again; Handed: the rebase went to the agent that works on its branch (Agent names it), typed now;
// Queued: that agent is busy, the rebase reaches it when its task is done; Waits: someone works on it and cannot be
// reached, so it was left alone; Conflicts: it conflicts with the trunk and nobody works on it, so it needs a rebase
// asked; Left: none of its checks fails, so it was left alone; Gone: it merged or closed since; Failed: it could not be
// updated or its checks rerun (Detail says why).
const (
	UnblockUpdated   = "updated"
	UnblockRerun     = "rerun"
	UnblockHanded    = "handed"
	UnblockQueued    = "queued"
	UnblockWaits     = "waits"
	UnblockConflicts = "conflicts"
	UnblockLeft      = "left"
	UnblockGone      = "gone"
	UnblockFailed    = "failed"
)

// Unblocked is what became of one pull request of the block a merged fix unblocks.
type Unblocked struct {
	Pr      int    `json:"pr"`
	Outcome string `json:"outcome"`
	// Agent is the first name (else the name) of the agent that has the rebase, for Handed, Queued and Waits.
	Agent string `json:"agent,omitempty"`
	// Detail is why it failed, cleaned to one line.
	Detail string `json:"detail,omitempty"`
}

// Acted: MoltenTerm did something that brings the pull request's checks back: it updated it, reran its checks, or gave the
// rebase to its agent.
func (u Unblocked) Acted() bool {
	switch u.Outcome {
	case UnblockUpdated, UnblockRerun, UnblockHanded, UnblockQueued:
		return true
	}
	return false
}

// mergedCovers is how long a merged fix still stands for its advisories: the scan on the trunk turns green only after the
// trunk's own CI ran on the merge, and until then the failure it fixed is still the last one it shows.
const mergedCovers = 3 * 60 * 60 * 1000

// maxKeptFixes bounds what a project keeps: its fixes in flight, and the latest ended ones.
const maxKeptFixes = 24

// Fix is the fix of one set of advisories.
type Fix struct {
	// Fingerprint keys the set the fix was started for; Ids are the advisories it covers now (a new one that appeared while
	// it was in flight joins them).
	Fingerprint string   `json:"fingerprint"`
	Ids         []string `json:"ids"`
	// Dir is the project the fix is of.
	Dir    string `json:"dir"`
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
	// Auto: started without a click, under the developer's consent. External: someone else's work, not MoltenTerm's: a
	// pull request or an agent that was there first. MoltenTerm only follows it, never starts, readies or stops anything.
	Auto     bool `json:"auto,omitempty"`
	External bool `json:"external,omitempty"`
	Ticket   int  `json:"ticket,omitempty"`
	// TicketNew: MoltenTerm made the ticket (it is not one the project had).
	TicketNew bool   `json:"ticketnew,omitempty"`
	TicketUrl string `json:"ticketurl,omitempty"`
	Pr        int    `json:"pr,omitempty"`
	PrUrl     string `json:"prurl,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Trunk     string `json:"trunk,omitempty"`
	Repo      string `json:"repo,omitempty"`
	// Tree is the worktree MoltenTerm made for the agent.
	Tree string `json:"tree,omitempty"`
	// What the fix does (Resolution…), once known.
	Resolution string `json:"resolution,omitempty"`
	// The agent that works on it and the terminal it works in.
	Agent       string `json:"agent,omitempty"`
	AgentName   string `json:"agentname,omitempty"`
	WorkspaceId string `json:"workspaceid,omitempty"`
	TabId       string `json:"tabid,omitempty"`
	BlockId     string `json:"blockid,omitempty"`
	// Outcome is the agent's last line, cleaned to one line.
	Outcome string `json:"outcome,omitempty"`
	// FixedBy is an open pull request of the repository, not the fix's own, that fixes its advisories (#2819): it cites them
	// and its own scan does not fail. It merges first, and the developer's Stop of MoltenTerm's run follows it instead.
	FixedBy    int    `json:"fixedby,omitempty"`
	FixedByUrl string `json:"fixedbyurl,omitempty"`
	// Extra are advisories that joined after the agent started and that it has not been told of yet.
	Extra []string `json:"extra,omitempty"`
	// Unblocks are the pull requests the fix's merge unblocks (the shared block's, the fix's own left out), as the last
	// assessment held them when the fix became ready and when it merged: the block goes once they are green, this stays.
	Unblocks []int `json:"unblocks,omitempty"`
	// Unblocking is true while the step after the merge works on them: it is claimed by the change that ends the fix as
	// merged, under the store's lock, so it runs once whoever sees the merge first. Unblocked is what the step did with each of
	// them, and UnblockedAt (Unix ms) when it ended: the panel says it, and the summary notification was told once from it.
	// A fix that ended some other way before its pull request merged (stopped, failed) keeps that state and gets no step.
	Unblocking  bool        `json:"unblocking,omitempty"`
	Unblocked   []Unblocked `json:"unblocked,omitempty"`
	UnblockedAt int64       `json:"unblockedat,omitempty"`
	// Tries is how many times starting it failed before an agent was there; RetryAt (Unix ms) is when it may be tried
	// again without the developer.
	Tries   int   `json:"tries,omitempty"`
	RetryAt int64 `json:"retryat,omitempty"`
	// StartedAt is when the fix was begun, UpdatedAt its last change, MergedAt when its pull request landed (Unix ms).
	StartedAt int64 `json:"startedat"`
	UpdatedAt int64 `json:"updatedat"`
	MergedAt  int64 `json:"mergedat,omitempty"`
	// ReadiedAt is when MoltenTerm claimed the call that takes the fix's pull request out of draft (Unix ms), in the store and
	// before the call is made. ReadyConfirmed: the call was seen to have worked (it answered, or the pull request was read as
	// not a draft), so a draft after that is the developer's doing and is not marked ready again. ReadyRetried: the claim was
	// made once more, because the process may have stopped between the claim and the call (a claim never confirmed); it is
	// made at most once more.
	ReadiedAt      int64 `json:"readiedat,omitempty"`
	ReadyConfirmed bool  `json:"readyconfirmed,omitempty"`
	ReadyRetried   bool  `json:"readyretried,omitempty"`
}

// NormalizeIds gives ids their one spelling, once each, sorted.
func NormalizeIds(ids []string) []string {
	set := map[string]bool{}
	for _, id := range ids {
		if normalized := NormalizeId(id); normalized != "" {
			set[normalized] = true
		}
	}
	rtn := make([]string, 0, len(set))
	for id := range set {
		rtn = append(rtn, id)
	}
	sort.Strings(rtn)
	return rtn
}

// Active: the fix is in flight, so no other one starts and its advisories are covered.
func (f Fix) Active() bool {
	switch f.State {
	case FixWaiting, FixWorking, FixNeedsYou, FixReady:
		return true
	}
	return false
}

// Stalled: MoltenTerm's own fix waits for the developer because its agent is gone or showed no sign of work, and nothing of
// it is there to merge (#2819). It holds no other pull request: no evidence of work is never "at work".
func (f Fix) Stalled() bool {
	if f.State != FixNeedsYou || f.External || f.Pr > 0 {
		return false
	}
	switch f.Reason {
	case ReasonStalled, ReasonAgentGone, ReasonNoPr:
		return true
	}
	return false
}

// Ended: the fix will not change on its own any more.
func (f Fix) Ended() bool {
	return f.State == FixMerged || f.State == FixStopped || f.State == FixFailed
}

// Covers tells whether every one of the advisories is one the fix was started for, took in since, or that joined it while
// it was in flight (Extra): the set it stands for.
func (f Fix) Covers(ids []string) bool {
	return covers(ids, f.Ids, f.Extra)
}

// CoversFixed is Covers for what the fix's work really holds: its own advisories, not the ones that only joined its set.
func (f Fix) CoversFixed(ids []string) bool {
	return covers(ids, f.Ids)
}

func covers(ids []string, sets ...[]string) bool {
	if len(ids) == 0 {
		return false
	}
	for _, id := range ids {
		id = NormalizeId(id)
		found := false
		for _, set := range sets {
			found = found || slices.Contains(set, id)
		}
		if !found {
			return false
		}
	}
	return true
}

// Plan says what a set of advisories calls for given the project's fixes.
const (
	// PlanLaunch: nothing stands for these advisories, a fix may be started.
	PlanLaunch = "launch"
	// PlanCovered: a fix stands for them (in flight, or merged a short while ago).
	PlanCovered = "covered"
	// PlanAddendum: a fix is in flight for other advisories; these join it.
	PlanAddendum = "addendum"
	// PlanHeld: the developer stopped the fix for this set, or it failed: it is not started again on its own.
	PlanHeld = "held"
)

// PlanOf decides what advisories call for, among fixes, at now (Unix ms). The Fix it returns is the one that decided: the
// covering fix, the one the advisories join, or the stopped or failed one that holds them.
func PlanOf(fixes []Fix, ids []string, now int64) (string, Fix) {
	var inFlight, covering *Fix
	for i := range fixes {
		fix := &fixes[i]
		if fix.Active() {
			if inFlight == nil || fix.StartedAt < inFlight.StartedAt {
				inFlight = fix
			}
			if fix.Covers(ids) {
				covering = fix
			}
		}
	}
	if covering != nil {
		return PlanCovered, *covering
	}
	if inFlight != nil {
		return PlanAddendum, *inFlight
	}
	var held, merged *Fix
	for i := range fixes {
		fix := &fixes[i]
		switch {
		case (fix.State == FixStopped || fix.State == FixFailed) && fix.Covers(ids):
			if held == nil || fix.UpdatedAt > held.UpdatedAt {
				held = fix
			}
		case fix.State == FixMerged && fix.CoversFixed(ids) && now-fix.MergedAt < mergedCovers:
			if merged == nil || fix.MergedAt > merged.MergedAt {
				merged = fix
			}
		}
	}
	if merged != nil {
		return PlanCovered, *merged
	}
	if held != nil {
		return PlanHeld, *held
	}
	return PlanLaunch, Fix{}
}

// FixOfBlock is the fix that stands for a block's advisories, or false: one in flight first, else the latest that ended.
func FixOfBlock(fixes []Fix, block Block) (Fix, bool) {
	ids := Ids(block.Advisories)
	var best *Fix
	for i := range fixes {
		fix := &fixes[i]
		if !fix.Covers(ids) && fix.Fingerprint != block.Fingerprint {
			continue
		}
		if best == nil || (fix.Active() && !best.Active()) || (fix.Active() == best.Active() && fix.UpdatedAt > best.UpdatedAt) {
			best = fix
		}
	}
	if best == nil {
		return Fix{}, false
	}
	return *best, true
}

// Slug is the part of a branch name that says what the fix is for: the advisories' ids, in lower case, bounded.
func Slug(ids []string) string {
	var parts []string
	for _, id := range ids {
		if clean := strings.ToLower(NormalizeId(id)); clean != "" {
			parts = append(parts, clean)
		}
		if len(parts) == 2 {
			break
		}
	}
	slug := strings.Join(parts, "-")
	if len(ids) > len(parts) && slug != "" {
		slug += fmt.Sprintf("-and-%d-more", len(ids)-len(parts))
	}
	if slug == "" {
		return "dependency-advisories"
	}
	return slug
}

// TicketTitle is the title of the ticket of a set of advisories.
func TicketTitle(ids []string) string {
	shown := ids
	more := 0
	if len(shown) > 3 {
		shown, more = ids[:3], len(ids)-3
	}
	title := "Dependency advisories: " + strings.Join(shown, ", ")
	if more > 0 {
		title += fmt.Sprintf(" and %d more", more)
	}
	return title
}

// markdownCell keeps a text that came from a report in one table cell: the advisory texts are cleaned already, and the
// pipe is the only character that would break the table.
func markdownCell(text string) string {
	text = strings.ReplaceAll(CleanLine(text, maxFieldRunes), "|", "/")
	if text == "" {
		return "-"
	}
	return text
}

// AdvisoryTable is the advisories as a Markdown table: what a ticket, a comment and a brief show of them. It carries only
// what the scan reported, cleaned.
func AdvisoryTable(advisories []Advisory) string {
	sorted := append([]Advisory{}, advisories...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Id != sorted[j].Id {
			return sorted[i].Id < sorted[j].Id
		}
		return sorted[i].Package < sorted[j].Package
	})
	var b strings.Builder
	b.WriteString("| Advisory | Package | Installed | Fixed in | Severity | Summary |\n| --- | --- | --- | --- | --- | --- |\n")
	for _, a := range sorted {
		fmt.Fprintf(&b, "| %s | %s | %s | %s | %s | %s |\n", markdownCell(a.Id), markdownCell(a.Package), markdownCell(a.Version),
			markdownCell(strings.Join(a.FixedVersions(), ", ")), markdownCell(a.Severity), markdownCell(a.Summary))
	}
	return b.String()
}

// TicketBody is the body of the ticket MoltenTerm makes for a set of advisories: what failed, the advisories, and what is
// asked. prs are the pull requests the scan blocks (their numbers); trunkFailing: the same scan fails on the trunk.
func TicketBody(advisories []Advisory, check string, trunk string, trunkFailing bool, prs []int) string {
	var b strings.Builder
	b.WriteString("The project's dependency scan")
	if check = CleanLine(check, 80); check != "" {
		fmt.Fprintf(&b, " (%s)", check)
	}
	b.WriteString(" fails on these advisories, and the failure is not the fault of the pull requests it blocks.\n\n")
	b.WriteString(AdvisoryTable(advisories))
	b.WriteString("\n")
	if trunkFailing && trunk != "" {
		fmt.Fprintf(&b, "The same scan fails on `%s`.\n", CleanLine(trunk, 60))
	}
	if len(prs) > 0 {
		var names []string
		for _, n := range prs {
			names = append(names, fmt.Sprintf("#%d", n))
		}
		fmt.Fprintf(&b, "Blocked pull requests: %s.\n", strings.Join(names, ", "))
	}
	b.WriteString("\nWhat is asked: bump each dependency to its fixed version (an advisory lists one for each affected line of a package: " +
		"the one of the installed line, never a lower version than the installed one). When a package has no fixed version, or the advisory does not apply " +
		"here, record a review of its applicability with the evidence, under the project's dependency policy. An exception is never an agent's: " +
		"it needs a human reviewer.\n\nOpened by MoltenTerm from the Integration panel. MoltenTerm never merges the fix.\n")
	return b.String()
}

// AddendumComment is the comment a set's ticket gets when advisories join it while its fix is in flight.
func AddendumComment(advisories []Advisory) string {
	return "More advisories join this set while its fix is in flight:\n\n" + AdvisoryTable(advisories)
}
