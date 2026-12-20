// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Project panel says of the open release line outside the map (FR-REL-010, DS-REL-009): the two stations of the
// header band (the RC's, and develop's after it), the block of the line's fixes under the map, and the words of each fix's
// carry. Pure, from the line's facts (release-line-facts.ts) and what the panel already holds: it makes no git or GitHub
// call of its own, and a project with no line open gets nothing from it.

import { t, tCount } from "../i18n/i18n";
import {
    type NextStation,
    stationSchedule,
    type StationSchedule,
    type WaitingCounts,
} from "../project/next-station-model";
import { DefaultTagPrefix } from "../releases/versions";
import type { StatusDotState } from "../suite/labels";
import { type Milestone, milestoneKey } from "./github";
import type { MissionGit, RawCommit } from "./mission-model";
import type { ProposedMilestone, ReleaseProposals } from "./next-release";
import type { LineCarry, LineFacts, LineFix, LineFixState, LineOffer } from "./release-line-facts";

// The heat scale's mark of a fix's carry (the same on the map and in the block): done, on its way, or waiting. A carry
// that conflicts waits for the developer's hands, as one that has not started does for the watch.
export function fixMark(state: LineFixState): StatusDotState {
    switch (state) {
        case "carried":
            return "ready";
        case "carrying":
            return "running";
        default:
            return "waiting";
    }
}

// One line of the fix's carry to the trunk, in the interface language.
export function fixStateText(fix: { state: LineFixState; carry?: LineCarry }, trunk: string): string {
    switch (fix.state) {
        case "carried":
            return fix.carry
                ? t("project.rc.state.carriedPr", { trunk, pr: fix.carry.number })
                : t("project.rc.state.carried", { trunk });
        case "carrying":
            return t("project.rc.state.carrying", { pr: fix.carry?.number ?? "" });
        case "conflict":
            return t("project.rc.state.conflict", { trunk });
        default:
            return t("project.rc.state.pending", { trunk });
    }
}

export function fixLabel(fix: { ticket?: number; sha: string }): string {
    return fix.ticket ? `#${fix.ticket}` : fix.sha.slice(0, 7);
}

export function lineTag(line: LineFacts, prefix?: string): string {
    return (prefix || DefaultTagPrefix) + line.version;
}

export type RcStation = {
    // "v1.2.0"
    tag: string;
    // The milestone's due date as the header's chip words it; null when the milestone has none.
    schedule: StationSchedule;
    // When the line was frozen (the cut commit's date), NaN when git did not tell; and the commit.
    frozenAt: number;
    cut: string;
    // The tickets the line holds (-1 when git could not count them), the fixes it took since the freeze and how many of
    // them the trunk does not hold yet.
    tickets: number;
    fixes: number;
    notOnTrunk: number;
};

export function rcStation(line: LineFacts, prefix: string, milestones: readonly Milestone[], now?: number): RcStation {
    const tag = lineTag(line, prefix);
    const frozen = Date.parse(line.cutdate ?? "");
    return {
        tag,
        schedule: stationSchedule({ tag } as NextStation, milestones, prefix, now),
        frozenAt: Number.isFinite(frozen) ? frozen : NaN,
        cut: line.cut ?? "",
        tickets: line.tickets ?? -1,
        fixes: (line.fixes ?? []).length,
        notOnTrunk: line.notontrunk ?? 0,
    };
}

export type DevelopStation = {
    // The version of the milestone that follows the line's; null when none does.
    tag: string;
    milestone: ProposedMilestone;
    schedule: StationSchedule;
    // What waits on the trunk since the line forked from it, never what the freeze holds (-1 when git could not count).
    waiting: number;
    features: number;
    fixes: number;
    other: number;
};

// Develop's station while a line is open: the milestone that follows the line's version, which the collector names with the
// rule of the proposal (Proposals.Following), and the one after it for the schedule's "then".
export function developStation(
    line: LineFacts,
    prefix: string,
    milestones: readonly Milestone[],
    proposals: ReleaseProposals,
    now?: number
): DevelopStation {
    const milestone = proposals?.following?.[0] ?? null;
    const tag = milestone ? (prefix || DefaultTagPrefix) + milestoneKey(milestone.title) : null;
    return {
        tag,
        milestone,
        schedule: tag
            ? stationSchedule({ tag } as NextStation, milestones, prefix, now, proposals.following?.[1])
            : null,
        waiting: line.waiting ?? -1,
        features: line.waitingkinds?.feat ?? 0,
        fixes: line.waitingkinds?.fix ?? 0,
        other: line.waitingkinds?.other ?? 0,
    };
}

// The counts of the "Waiting on develop" block while a line is open, in the shape the header's block and its dialog read.
export function developCounts(line: LineFacts, trunk: string): WaitingCounts {
    const waiting = line.waiting ?? -1;
    return {
        title: t("project.waiting.title", { trunk }),
        total: waiting < 0 ? null : waiting,
        features: line.waitingkinds?.feat ?? 0,
        fixes: line.waitingkinds?.fix ?? 0,
        other: line.waitingkinds?.other ?? 0,
        scope: tCount("project.line.sinceFork", Math.max(0, waiting), { line: line.name }),
    };
}

// The trunk's history as the header reads it while a line is open: the commits since the fork only, so that the ticker and
// the list of what waits never show what the freeze holds. The collector names the newest ones (LineFacts.WaitingShas).
export function developGit(git: MissionGit, line: LineFacts): MissionGit {
    if (git == null) {
        return git;
    }
    const shas = new Set(line.waitingshas ?? []);
    const since = (c: RawCommit) => shas.has(c.sha);
    return { ...git, ahead: (git.ahead ?? []).filter(since), sincepublic: (git.sincepublic ?? []).filter(since) };
}

export type RcBlock = {
    fixes: LineFix[];
    offers: LineOffer[];
    // What waits for the developer's hands: a carry that conflicts, a ticket the line lacks.
    waiting: number;
    // The block shows its rows unless nothing waits.
    open: boolean;
};

export function rcBlock(line: LineFacts): RcBlock {
    const fixes = line.fixes ?? [];
    const offers = line.toline ?? [];
    const waiting =
        fixes.filter((f) => f.state === "conflict").length + offers.filter((o) => o.state === "pending").length;
    return { fixes, offers, waiting, open: waiting > 0 };
}

// The count after the block's title: what asks for the developer first, else how many fixes the line took.
export function rcBlockCount(block: RcBlock): string {
    if (block.waiting > 0) {
        return tCount("project.rc.needYou", block.waiting);
    }
    return block.fixes.length > 0 ? tCount("project.rc.fixes", block.fixes.length) : t("project.rc.noFix");
}
