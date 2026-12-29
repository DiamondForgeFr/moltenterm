// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The version the next release carries (FR-REL-011), as the collector hands it to the window: the one rule is Go's
// (release.Propose in pkg/molten/release/proposal.go, which `molten release plan` reads too) and the snapshot carries its
// answer. The window words it and decides nothing: no version is computed from the tags, the commits or the milestones
// here, and what the commits alone would suggest is a note beside the number, never a second choice.

import { t } from "../i18n/i18n";
import { BumpLevel, DefaultTagPrefix, PlanHow } from "../releases/versions";
import type { Milestone } from "./github";

// must match Proposal in pkg/molten/release/proposal.go (and PlanResult in pkg/molten/versions/plan.go)
export type ReleaseProposal = {
    channel: string;
    // "line" (the open release line's version), "milestone" (the next open milestone's), then what the commits say:
    // "derived", "decision" (a first public release: a number to choose), "override" or "refused" (nothing to release, or
    // not releasable).
    how: PlanHow | "line" | "milestone";
    // The public version the release leads to ("1.2.0"), its own version and its tag ("v1.2.0-2" for a candidate).
    base?: string;
    version?: string;
    tag?: string;
    // The step from the last public release (major, minor, patch): the commits' for a derived number, the milestone's or the
    // line's own for those.
    level?: BumpLevel;
    // In English: the window words it from the facts below when it can, and shows this when it cannot.
    reason: string;
    lastpublic?: string;
    // The line's name or the milestone's title that set the number.
    source?: string;
    // What the commits alone would call for, when it is another number than the proposal; its step; and whether it is above
    // the milestone's number, which would understate the changes.
    commitssuggest?: string;
    commitslevel?: string;
    understates?: boolean;
    mismatch?: string;
};

// The open milestone a proposal comes from, or follows: what GitHub lists of it, as the collector keeps it.
export type ProposedMilestone = Pick<Milestone, "number" | "title" | "open_issues" | "html_url" | "due_on">;

// must match Proposals in pkg/molten/release/proposal.go
export type ReleaseProposals = {
    public: ReleaseProposal;
    rc: ReleaseProposal;
    // Set when the number is a milestone's.
    milestone?: ProposedMilestone;
    // The open milestones that come after the proposed version, lowest first: the station after the next one, and the one
    // after that.
    following?: ProposedMilestone[];
};

// The tag of a proposal, "" when the channel has nothing to release.
export function proposedTag(proposal: ReleaseProposal): string {
    return proposal == null || proposal.how === "refused" ? "" : (proposal.tag ?? "");
}

// The step's word in the interface language ("minor"), "" for none.
export function levelWord(level: string): string {
    return level ? t(`project.station.levels.${level}`) : "";
}

// "The commits alone would suggest v2.0.0 (a major version)": the note beside a number that is not the commits'. "" when
// the commits agree, and for a number that the commits give.
export function commitsNoteText(proposal: ReleaseProposal, prefix: string = DefaultTagPrefix): string {
    if (proposal == null || !proposal.commitssuggest) {
        return "";
    }
    const vars = { tag: prefix + proposal.commitssuggest, level: levelWord(proposal.commitslevel ?? "") };
    if (proposal.understates) {
        return vars.level
            ? t("mc.releaseMenu.commitsNoteUnder", vars)
            : t("mc.releaseMenu.commitsNoteUnderPlain", vars);
    }
    return vars.level ? t("mc.releaseMenu.commitsNote", vars) : t("mc.releaseMenu.commitsNotePlain", vars);
}

// Where the number comes from, in one clause: "the number of milestone 1.2.0", "frozen on rc-1.2.0".
export function proposalSourceText(proposal: ReleaseProposal): string {
    if (proposal?.how === "line") {
        return t("mc.releaseMenu.sourceLine", { line: proposal.source ?? "" });
    }
    if (proposal?.how === "milestone") {
        return t("mc.releaseMenu.sourceMilestone", { milestone: proposal.source ?? "" });
    }
    return "";
}
