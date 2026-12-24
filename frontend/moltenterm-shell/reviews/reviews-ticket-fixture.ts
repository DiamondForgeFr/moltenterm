// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Synthetic tickets, sub-tickets and pull requests for the tests of a ticket and its parts (FR-REV-037): nothing here
// names a real project, person or branch.

import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { makeCardContext } from "./reviews-agent-bar";
import type { CardState } from "./reviews-card-model";
import type { ReviewMergedPr } from "./reviews-merged-model";
import type { ReviewCheck, ReviewPr, ReviewsAnswer, ReviewTicketParts } from "./reviews-model";
import { cardStates, familiesOf, sectionsByTurn, withTurnShown, type CardContext } from "./reviews-sections-model";
import { sectionEntries, ticketGroups, type SectionEntry } from "./reviews-ticket-model";
import type { BranchAgent, UpcomingAnswer, UpcomingCarry } from "./reviews-upcoming-model";

export const Now = Date.UTC(2026, 11, 20, 10, 0);
export const Parent = 420;
export const Dir = "/p";

export const NineChecks: ReviewCheck[] = Array.from({ length: 9 }, (_, i) => ({
    name: `Check ${i + 1}`,
    state: "success" as const,
}));

// A pull request of a ticket: ready for review, mergeable, its checks green, no review decision, no thread. The branch
// names its ticket as the project's branches do.
export function pr(number: number, ticket: number, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        ticket,
        title: `Part ${ticket}`,
        url: `https://github.com/acme/app/pull/${number}`,
        branch: `feature/${ticket}-part`,
        base: "develop",
        headoid: `head${number}`,
        author: "ada",
        draft: false,
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 9, failure: 0, pending: 0, checks: NineChecks },
        report: { state: "present" },
        unpublished: 0,
        threads: { read: true, unresolved: 0 },
        ...over,
    };
}

export function ticket(number: number, subs: number[], over: Partial<ReviewTicketParts> = {}): ReviewTicketParts {
    return {
        number,
        title: `Ticket ${number}`,
        url: `https://github.com/acme/app/issues/${number}`,
        state: "open",
        type: "sf-story",
        parts: subs.map((n) => ({
            number: n,
            title: `Task ${n}`,
            url: `https://github.com/acme/app/issues/${n}`,
            state: "open" as const,
        })),
        ...over,
    };
}

export function mergedPr(number: number, ticketNumber: number, over: Partial<ReviewMergedPr> = {}): ReviewMergedPr {
    return {
        number,
        ticket: ticketNumber,
        title: `Merged part ${ticketNumber}`,
        url: `https://github.com/acme/app/pull/${number}`,
        branch: `feature/${ticketNumber}-merged`,
        base: "develop",
        mergedat: new Date(Now - 3_600_000).toISOString(),
        ...over,
    };
}

export function answerOf(over: Partial<ReviewsAnswer> & { prs?: ReviewPr[] }): ReviewsAnswer {
    const { prs = [], ...rest } = over;
    return {
        dir: Dir,
        state: "ok",
        ready: prs.filter((p) => !p.draft),
        drafts: prs.filter((p) => p.draft),
        ticketparts: [],
        partsread: true,
        ...rest,
    };
}

export function upcomingOf(
    agents: BranchAgent[] = [],
    branches: UpcomingAnswer["branches"] = [],
    carries?: UpcomingCarry[]
): UpcomingAnswer {
    return { dir: Dir, branches, agents, drafts: [], at: Now, ...(carries == null ? {} : { carries }) };
}

// What git said of a sub-agent's branch for a pull request (its head as pr() makes it).
export function carry(branch: string, carries: boolean, over: Partial<UpcomingCarry> = {}): UpcomingCarry {
    return { pr: 431, head: "head431", branch, carries, ...over };
}

export function statesOf(...infos: AgentStateInfo[]): AgentStatesData {
    return {
        states: Object.fromEntries(infos.map((i) => [i.blockid, i])),
        versions: Object.fromEntries(infos.map((i) => [i.blockid, i.version])),
    };
}

export function leadState(over: Partial<AgentStateInfo> = {}): AgentStateInfo {
    return {
        blockid: "lead",
        agent: "claude",
        firstname: "Odile",
        state: "idle",
        since: Now - 3_600_000,
        version: 1,
        ...over,
    } as AgentStateInfo;
}

// An agent of the lead at work in the worktree of a branch.
export function subagentOn(branch: string, description: string, over: Partial<BranchAgent> = {}): BranchAgent {
    return {
        branch,
        worktree: `/w/${branch.replace(/\W/g, "-")}`,
        kind: "subagent",
        parentblockid: "lead",
        parentfirstname: "Odile",
        description,
        state: "running",
        started: Now - 20 * 60_000,
        activeat: Now - 60_000,
        ...over,
    };
}

export function contextOf(
    answer: ReviewsAnswer,
    upcoming: UpcomingAnswer = upcomingOf(),
    states: AgentStatesData = statesOf(leadState())
): CardContext {
    return makeCardContext(Dir, t, upcoming, states, Now, {}, answer);
}

export function cardsOf(answer: ReviewsAnswer, ctx: CardContext): Record<number, CardState> {
    return cardStates([...answer.ready, ...answer.drafts], {}, (n) => String(n), ctx);
}

// The mockup's ticket: four parts, one merged, one ready, one with a review thread to settle, one still to do.
export function mockupAnswer(extra: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    const ready = pr(431, 422, { title: "Ledger totals" });
    const stuck = pr(432, 423, { title: "Ledger export", threads: { read: true, unresolved: 1 } });
    return answerOf({
        prs: [ready, stuck],
        ticketparts: [ticket(Parent, [421, 422, 423, 424])],
        merged: [mergedPr(430, 421, { title: "Ledger schema" })],
        ...extra,
    });
}

export function groupsOf(answer: ReviewsAnswer, upcoming = upcomingOf(), states = statesOf(leadState())) {
    const ctx = contextOf(answer, upcoming, states);
    const cards = cardsOf(answer, ctx);
    const listed = [...answer.ready, ...answer.drafts];
    const families = familiesOf(listed, ctx);
    const groups = ticketGroups(families, cards, {
        upcoming: ctx.upcoming,
        states: ctx.states,
        now: Now,
        prBranches: ctx.prBranches,
    });
    return { ctx, cards, listed, families, groups };
}

// What the view draws: each section's entries, as the view derives them from the cards and the groups.
export function sectionsOf(answer: ReviewsAnswer, upcoming = upcomingOf(), states = statesOf(leadState())) {
    const got = groupsOf(answer, upcoming, states);
    const turns = withTurnShown(sectionsByTurn(got.listed, got.cards, "state"), "waiting", got.groups.length > 0);
    const entries = Object.fromEntries(
        turns.map((s) => [s.turn, sectionEntries(s.turn, s.prs, got.groups, got.cards)])
    ) as Record<string, SectionEntry[]>;
    return { ...got, turns, entries };
}
