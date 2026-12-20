// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"encoding/json"
	"fmt"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// The version a release proposes (FR-REL-011): one rule, read by `molten release plan`, by the Release menu and by the next
// station of the Project panel (the collector computes it for the snapshot, so the window words it and decides nothing).
//
//  1. With a release line open, the line's version: fixed by the line's name, for both channels.
//  2. Without one, the next open milestone, in the order #2971 settled: among the open milestones that name a version above
//     the last public release and are not tagged yet, the lowest version when it is dated or finished, otherwise the lowest
//     finished one, and when none is finished the lowest version (#2976: versions go up, a dated milestone above it never
//     jumps over it). See NextMilestone.
//  3. Without a milestone, what the commits since the last public release call for.
//
// What the commits alone would suggest is a note beside the proposal, never a second proposal and never a confirmation.

const (
	// HowMilestone: the version is the one of the next open milestone the project declared.
	HowMilestone = "milestone"
	// HowLine: the version is the one frozen on the open release line (FR-REL-007).
	HowLine = "line"
)

// ParseMilestones reads the answer of GitHub's list of open milestones; nil for an answer it cannot read.
func ParseMilestones(raw json.RawMessage) []OpenMilestone {
	if len(raw) == 0 {
		return nil
	}
	var list []OpenMilestone
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil
	}
	return list
}

// ProposalLine is the open release line a proposal is made under.
type ProposalLine struct {
	Version string
	Name    string
	Trunk   string
}

// ProposalInput is everything the rule reads. Commits are those since the last public release; Milestones the open
// ones; Line is nil without a line open. Override is the version a developer asked for, which no milestone replaces.
type ProposalInput struct {
	Rules      versions.Rules
	Tags       []string
	Commits    []versions.CommitInput
	Milestones []OpenMilestone
	Line       *ProposalLine
	Override   string
}

// Proposal is the version a channel's next release carries, and where the number comes from (How): HowLine,
// HowMilestone, or what the commits say (versions.HowDerived, HowDecision, HowOverride, HowRefused).
type Proposal struct {
	versions.PlanResult
	// The line or the milestone that set the number: its name or its title.
	Source string `json:"source,omitempty"`
	// What the commits alone would call for, when it is not the proposal: a note, never a second proposal.
	CommitsSuggest string `json:"commitssuggest,omitempty"`
	// The bump level of that suggestion (major, minor, patch), and whether it is above a milestone's number, which would
	// understate the changes: what the window words the note from, in its own language.
	CommitsLevel string `json:"commitslevel,omitempty"`
	Understates  bool   `json:"understates,omitempty"`
	// The note in English, for `molten release plan`, when the commits call for another number than the one proposed.
	Mismatch string `json:"mismatch,omitempty"`
}

// Proposals is what the window reads of the next release: the proposal of each channel, and the open milestone a
// milestone proposal comes from (nil under a line and when the number is the commits' or a chosen one).
type Proposals struct {
	Public    Proposal       `json:"public"`
	Rc        Proposal       `json:"rc"`
	Milestone *OpenMilestone `json:"milestone,omitempty"`
	// Following are the open milestones that name a version above the proposed one, each the one the rule would propose
	// once the one before it is released (the next one, then the one after it): the station
	// that comes next, and the one after it. Empty when none does, and when nothing is proposed.
	Following []OpenMilestone `json:"following,omitempty"`
}

// MaxFollowing is how many milestones after the proposed version the proposals name.
const MaxFollowing = 2

// ProposeBoth is Propose for both channels, with the milestone the number comes from and the ones that follow it.
func ProposeBoth(in ProposalInput) *Proposals {
	rtn := &Proposals{Public: Propose(in, versions.ChannelPublic), Rc: Propose(in, versions.ChannelRc)}
	if rtn.Public.How == HowMilestone {
		rtn.Milestone, _ = NextMilestone(in.Milestones, in.Rules, in.Tags)
	}
	if rtn.Public.Base != "" && rtn.Public.How != versions.HowRefused {
		if proposed, err := versions.ParseBase(rtn.Public.Base); err == nil {
			rtn.Following = milestonesAbove(in.Milestones, in.Rules, in.Tags, &proposed, MaxFollowing)
		}
	}
	return rtn
}

// NextMilestone is the open milestone the next release goes to, chosen among the ones that name a public version above the
// last public release, not tagged yet and not below versions.firstpublic; nil when none does. A milestone whose title names
// no version (Later, Backlog) never counts. The order is the one #2971 settled, and every reader of the rule shares it:
//
//  1. The lowest version wins when it is dated (a due date is the developer's commitment to that version) or finished
//     (no open issue).
//  2. Otherwise the lowest finished milestone wins, as before #2971 (#416).
//  3. When none is finished, the lowest version wins, whatever its open issues (#2976): an open milestone without a due date
//     is still the next station, and a dated milestone above it does not jump over it.
//
// A due date never orders two milestones: a higher version due earlier than a lower one waits behind it.
func NextMilestone(list []OpenMilestone, rules versions.Rules, tags []string) (*OpenMilestone, versions.Version) {
	next := pickNext(rankedMilestonesAbove(list, rules, tags, nil))
	if next == nil {
		return nil, versions.Version{}
	}
	return next.milestone, next.version
}

// pickNext applies the order of NextMilestone to milestones sorted by version, lowest first; nil for none.
func pickNext(above []rankedMilestone) *rankedMilestone {
	if len(above) == 0 {
		return nil
	}
	next := &above[0]
	if next.milestone.DueOn != "" || next.milestone.OpenIssues == 0 {
		return next
	}
	for i := 1; i < len(above); i++ {
		if above[i].milestone.OpenIssues == 0 {
			return &above[i]
		}
	}
	return next
}

type rankedMilestone struct {
	milestone *OpenMilestone
	version   versions.Version
}

// rankedMilestonesAbove are the milestones NextMilestone would pick from, lowest version first, above a version of the
// caller's instead of above the last public release when floor is given.
func rankedMilestonesAbove(list []OpenMilestone, rules versions.Rules, tags []string, floor *versions.Version) []rankedMilestone {
	var last versions.Version
	lastOk := false
	if floor != nil {
		last, lastOk = *floor, true
	} else if lastPublic := rules.LastPublic(tags); lastPublic != "" {
		last, lastOk = rules.ReleaseOf(lastPublic)
	}
	var rtn []rankedMilestone
	for i := range list {
		m := &list[i]
		v, err := versions.ParseBase(MilestoneKey(m.Title))
		if err != nil {
			continue
		}
		if lastOk && versions.Compare(v, last) <= 0 {
			continue
		}
		if _, ok := rules.ReleaseOf(rules.Tag(v.WithRc(1))); !ok {
			continue
		}
		if slices.Contains(tags, rules.Tag(v)) {
			continue
		}
		rtn = append(rtn, rankedMilestone{milestone: m, version: v})
	}
	slices.SortStableFunc(rtn, func(a, b rankedMilestone) int { return versions.Compare(a.version, b.version) })
	return rtn
}

// milestonesAbove are the next max open milestones above a version, each picked as NextMilestone would pick it once the
// version before it is released: what comes after the proposal is what the rule would propose next.
func milestonesAbove(list []OpenMilestone, rules versions.Rules, tags []string, floor *versions.Version, max int) []OpenMilestone {
	var rtn []OpenMilestone
	for len(rtn) < max {
		next := pickNext(rankedMilestonesAbove(list, rules, tags, floor))
		if next == nil {
			break
		}
		rtn = append(rtn, *next.milestone)
		picked := next.version
		floor = &picked
	}
	return rtn
}

// Propose says which version and tag the next release of a channel carries.
func Propose(in ProposalInput, channel string) Proposal {
	derived := Proposal{PlanResult: in.Rules.Plan(in.Tags, in.Commits, channel, "")}
	if in.Line != nil {
		return proposeLine(in, channel, derived)
	}
	if in.Override != "" {
		return Proposal{PlanResult: in.Rules.Plan(in.Tags, in.Commits, channel, in.Override)}
	}
	m, _ := NextMilestone(in.Milestones, in.Rules, in.Tags)
	if m == nil {
		return derived
	}
	return proposeMilestone(in, channel, derived, m)
}

// proposeLine proposes the open line's version for both channels (FR-REL-007): the version frozen on the line is the next
// release, whatever the trunk's commits since the freeze would call for, and a release of another version is refused while
// the line is open.
func proposeLine(in ProposalInput, channel string, derived Proposal) Proposal {
	line := in.Line
	if in.Override != "" && in.Override != line.Version {
		return Proposal{PlanResult: versions.PlanResult{Channel: channel, How: versions.HowRefused, LastPublic: derived.LastPublic,
			Reason: fmt.Sprintf("The release line %s is open: release %s from it first, or abandon it (molten release unfreeze %s), before releasing %s.", line.Name, line.Version, line.Version, in.Override)}}
	}
	r := Proposal{PlanResult: in.Rules.Plan(in.Tags, in.Commits, channel, line.Version)}
	if r.How == versions.HowRefused {
		return derived
	}
	r.How, r.Source = HowLine, line.Name
	r.Level = bumpFromLast(in, line.Version)
	r.Reason = fmt.Sprintf("Version %s is frozen on its release line %s: it is the next release, released from the line and never from %s.", line.Version, line.Name, line.Trunk)
	if derived.How == versions.HowDerived && derived.Base != line.Version {
		r.CommitsSuggest, r.CommitsLevel = derived.Base, derived.Level
		since := lastOr(derived.LastPublic, "the start")
		r.Mismatch = fmt.Sprintf("the commits since %s suggest %s%s; the release line %s carries %s", since, derived.Base, levelNote(derived.Level), line.Name, line.Version)
	}
	return r
}

// proposeMilestone proposes the next milestone's version instead of the commit-derived one, and reports what the commits
// suggest: a feat since the last release suggests a minor version, a milestone may declare a patch. When the commits call
// for more than the milestone (a breaking change under a patch or minor milestone), the note says both numbers and how to
// take the bigger one: the plan never drops either silently (#2971).
func proposeMilestone(in ProposalInput, channel string, derived Proposal, m *OpenMilestone) Proposal {
	version := MilestoneKey(m.Title)
	r := Proposal{PlanResult: in.Rules.Plan(in.Tags, in.Commits, channel, version)}
	if r.How == versions.HowRefused {
		return derived
	}
	r.How, r.Source = HowMilestone, m.Title
	r.Level = bumpFromLast(in, version)
	state := "is finished and not tagged yet"
	switch {
	case m.OpenIssues == 0:
	case m.DueOn != "":
		state = fmt.Sprintf("is open and due %s (%d open issue(s))", dueDay(m.DueOn), m.OpenIssues)
	default:
		state = fmt.Sprintf("is open (%d open issue(s))", m.OpenIssues)
	}
	r.Reason = fmt.Sprintf("Milestone %s %s.", m.Title, state)
	if derived.How == versions.HowRefused {
		r.Reason = fmt.Sprintf("Milestone %s %s (the commits alone justify no release).", m.Title, state)
	}
	if derived.How != versions.HowDerived || derived.Base == version {
		return r
	}
	r.CommitsSuggest, r.CommitsLevel = derived.Base, derived.Level
	since := lastOr(derived.LastPublic, "the start")
	r.Mismatch = fmt.Sprintf("the commits since %s suggest %s%s; milestone %s declares %s", since, derived.Base, levelNote(derived.Level), m.Title, version)
	if bigger(derived.Base, version) {
		r.Understates = true
		r.Mismatch += fmt.Sprintf(", which understates the changes: release with --version %s to follow the commits", derived.Base)
	}
	return r
}

// bumpFromLast is the size of the step from the last public release to a version a line or a milestone fixed: major,
// minor or patch, "" before the first public release. The window shows it beside the number.
func bumpFromLast(in ProposalInput, version string) string {
	lastTag := in.Rules.LastPublic(in.Tags)
	if lastTag == "" {
		return ""
	}
	from, ok := in.Rules.ReleaseOf(lastTag)
	to, err := versions.ParseBase(version)
	if !ok || err != nil {
		return ""
	}
	switch {
	case to.Major > from.Major:
		return "major"
	case to.Minor > from.Minor:
		return "minor"
	}
	return "patch"
}

// bigger: the commits' version is above the milestone's, so releasing under the milestone's number would understate
// the changes.
func bigger(derived string, declared string) bool {
	d, errD := versions.ParseBase(derived)
	m, errM := versions.ParseBase(declared)
	return errD == nil && errM == nil && versions.Compare(d, m) > 0
}

// The day of a GitHub due date ("2026-12-31T08:00:00Z" → "2026-12-31").
func dueDay(dueOn string) string {
	if len(dueOn) >= 10 {
		return dueOn[:10]
	}
	return dueOn
}

// " (a minor version)" for a derived bump, nothing for a choice.
func levelNote(level string) string {
	if level == "" {
		return ""
	}
	return fmt.Sprintf(" (a %s version)", level)
}

func lastOr(tag string, fallback string) string {
	if tag == "" {
		return fallback
	}
	return tag
}
