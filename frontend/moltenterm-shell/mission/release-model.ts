// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Release menu's numbers and words (FR-MC-015), as Notulia's ReleaseLauncher: the next release candidate and the next
// public release, as the collector proposes them (FR-REL-011: one rule, in Go, the one `molten release plan` reads), or
// asked for when the first public number is a choice. This words the proposal and decides no version. Kept apart from the
// component so the rules can be tested without the app.

import { t } from "../i18n/i18n";
import {
    DefaultTagPrefix,
    formatVersion,
    planRelease,
    PlanResult,
    releaseOf,
    VersionRules,
} from "../releases/versions";
import { PipelineReleaseStep, ReleasePhase } from "./mission-model";
import {
    commitsNoteText,
    proposalSourceText,
    proposedTag,
    type ProposedMilestone,
    type ReleaseProposal,
    type ReleaseProposals,
} from "./next-release";
import { planReasonText } from "./versions";

// must match the channels in pkg/molten/mission/release.go
export type ReleaseChannel = "rc" | "public";

// must match ReleaseSession in pkg/molten/mission/release.go
export type ReleaseSession = { tag: string; version: string; channel: ReleaseChannel; startedat: number };

export type ReleasePlan = {
    // The next candidate's tag; "" when none can be cut (its candidates are used up, or nothing is to release).
    rc: string;
    // The next public release: its tag and version, "" when nothing is to release.
    publicTag: string;
    publicVersion: string;
    // The first public number is a choice: the menu asks for it.
    publicIsDecision: boolean;
    // Where the number comes from: the open line, a milestone, or what the commits say.
    how: ReleaseProposal["how"];
    // Why the public number is what it is, in the interface language.
    reason: string;
    // The number is the line's or a milestone's: "the number of milestone 1.2.0", "frozen on rc-1.2.0". "" for the commits'.
    sourceText: string;
    // What the commits alone would suggest, when it is another number: a note, never a second choice.
    commitsNote: string;
    // The open milestone the number is, when it is one's.
    milestone?: ProposedMilestone;
    // The step from the last public release (major, minor, patch).
    level?: string;
    // The project's tag prefix (versions.tagprefix).
    prefix: string;
    // The rules and tags an explicit first public version is checked against.
    rules: VersionRules;
    tags: readonly string[];
};

// The plan the menu shows from the collector's proposals; null while the snapshot holds none. commits are the subjects since
// the last public release, which only word the reason.
export function releasePlan(
    proposals: ReleaseProposals,
    tagNames: readonly string[],
    rules: VersionRules = {},
    commits: readonly { subject: string }[] = []
): ReleasePlan {
    if (proposals?.public == null || proposals.rc == null) {
        return null;
    }
    const proposal = proposals.public;
    const prefix = rules.tagprefix || DefaultTagPrefix;
    const sourceText = proposalSourceText(proposal);
    const commitsWords = proposal.how === "derived" || proposal.how === "decision" || proposal.how === "refused";
    return {
        rc: proposedTag(proposals.rc),
        publicTag: proposedTag(proposal),
        publicVersion: proposal.how === "refused" ? "" : (proposal.base ?? ""),
        publicIsDecision: proposal.how === "decision",
        how: proposal.how,
        reason: sourceText || (commitsWords ? planReasonText(proposal as PlanResult, rules, commits) : proposal.reason),
        sourceText,
        commitsNote: commitsNoteText(proposal, prefix),
        milestone: proposals.milestone,
        level: proposal.level,
        prefix,
        rules,
        tags: tagNames,
    };
}

// The tag a choice starts; null while the choice is incomplete, or when the number typed for the first public
// release is not one the project can release (below versions.firstpublic, or already tagged).
export function releaseChoiceTag(plan: ReleasePlan, choice: ReleaseChannel, version: string): string {
    if (plan == null) {
        return null;
    }
    if (choice === "rc") {
        return plan.rc || null;
    }
    if (choice !== "public") {
        return null;
    }
    if (!plan.publicIsDecision) {
        return plan.publicTag || null;
    }
    if (!version) {
        return null;
    }
    const chosen = planRelease(plan.rules, plan.tags, [], "public", version);
    return chosen.how === "refused" ? null : chosen.tag;
}

// Under an open release line the menu offers the line's version and no other (FR-REL-010): when the proposal is not the
// line's (its tag is taken, or no candidate is left), nothing is offered and this says why.
export function lineRefusal(plan: ReleasePlan, version: string): string {
    if (plan == null || plan.how === "line") {
        return null;
    }
    return t("mc.releaseMenu.lineTagged", { tag: plan.prefix + version });
}

// must match Milestone in pkg/molten/release/milestone.go
export type ReleaseMilestone = {
    number: number;
    title: string;
    url: string;
    opencount: number;
    issues: { number: number; title: string; url: string }[];
};

export const MaxListedMilestoneIssues = 6;

// The public version a release tag leads to ("v1.0.0-3" → "1.0.0"), or null for a tag that is not a release.
export function releaseBaseOf(rules: VersionRules, tag: string): string {
    const v = tag ? releaseOf(rules, tag) : null;
    return v ? formatVersion({ ...v, rc: 0 }) : null;
}

export type MilestoneWarning = {
    text: string;
    // Open issues are a warning, never a refusal for a candidate: they block the public release of an open release line
    // (FR-REL-011), which the list of what it ships says, and nothing else (FR-REL-002).
    warn: boolean;
    issues: ReleaseMilestone["issues"];
    more: number;
};

export function milestoneWarning(version: string, milestone: ReleaseMilestone): MilestoneWarning {
    if (milestone == null) {
        return { text: t("mc.releaseMenu.noMilestone", { version }), warn: false, issues: [], more: 0 };
    }
    const issues = milestone.issues ?? [];
    if (issues.length === 0) {
        return {
            text: t("mc.releaseMenu.milestoneClear", { title: milestone.title }),
            warn: false,
            issues: [],
            more: 0,
        };
    }
    const count =
        issues.length === 1 ? t("mc.releaseMenu.openIssue") : t("mc.releaseMenu.openIssues", { count: issues.length });
    return {
        text: t("mc.releaseMenu.milestoneOpen", { title: milestone.title, count }),
        warn: true,
        issues: issues.slice(0, MaxListedMilestoneIssues),
        more: Math.max(0, issues.length - MaxListedMilestoneIssues),
    };
}

// must match ReleaseStepPhase in pkg/molten/pipeline.go: each step's phase as declared, or, in a list that declares
// phases, the phase of the step before it (the first: prepare). Without any declared phase the first step prepares and
// the others get null, their phase being known only as the release goes. Steps that rewrite the notes get none.
export function releaseStepPhases(steps: readonly PipelineReleaseStep[]): ReleasePhase[] {
    const list = steps ?? [];
    const phased = list.some((s) => s.phase && !s.notes);
    let current: ReleasePhase = "prepare";
    let first = true;
    return list.map((step) => {
        if (step.notes) {
            return null;
        }
        const wasFirst = first;
        first = false;
        if (!phased) {
            return wasFirst ? "prepare" : null;
        }
        current = step.phase || current;
        return current;
    });
}

// The steps that start with the release: the "prepare" phase, or the first step when no phase is declared.
export function preparationSteps(steps: readonly PipelineReleaseStep[]): PipelineReleaseStep[] {
    const phases = releaseStepPhases(steps);
    return (steps ?? []).filter((_, i) => phases[i] === "prepare");
}

export function releaseNote(steps: readonly PipelineReleaseStep[]): string {
    const prepare = preparationSteps(steps).map((s) => s.title || s.id);
    const start = prepare.length
        ? t("mc.releaseMenu.prepareNow", { steps: prepare.join(", ") })
        : t("mc.releaseMenu.prepareNone");
    return t("mc.releaseMenu.note", { start });
}
