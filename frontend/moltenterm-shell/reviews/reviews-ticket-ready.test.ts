// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-037 AC5, AC6, AC7: a part of a ticket is ready to merge only when its pull request is not a draft, has no
// conflict, has its required checks green on the current head, no change requested, no review thread open or unread,
// and nothing at work on that pull request; an agent at work on another part holds nothing. What is missing is named in
// the part's row, and only a ready part carries a merge action. Synthetic tickets, agents and branches only.

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStatesData } from "../agent-state-model";
import { wordPhrase } from "../i18n/phrase";
import type { CardState } from "./reviews-card-model";
import type { RebaseAsk, ReviewCi, ReviewPr } from "./reviews-model";
import { cardStates, familiesOf } from "./reviews-sections-model";
import {
    answerOf,
    cardsOf,
    contextOf,
    leadState,
    NineChecks,
    Now,
    Parent,
    pr,
    statesOf,
    subagentOn,
    ticket,
    upcomingOf,
} from "./reviews-ticket-fixture";
import { partHome, ticketGroups, type PartState } from "./reviews-ticket-model";
import type { BranchAgent, UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Branch = "feature/422-part";

function ci(over: Partial<ReviewCi>): ReviewCi {
    return { state: "success", success: 9, failure: 0, pending: 0, checks: NineChecks, ...over };
}

// One ticket in two parts: the part under test (PR 431, sub-ticket 422) and a part that is always ready (PR 432).
function partOf(
    over: Partial<ReviewPr>,
    upcoming: UpcomingAnswer = upcomingOf(),
    asks: Record<string, RebaseAsk> = {},
    states: AgentStatesData = statesOf(leadState({ state: "idle" }))
) {
    const prs = [pr(431, 422, { branch: Branch, ...over }), pr(432, 423)];
    const answer = answerOf({ prs, ticketparts: [ticket(Parent, [422, 423])] });
    const ctx = contextOf(answer, upcoming, states);
    const cards = cardStates(prs, asks, (n) => String(n), ctx);
    const groups = ticketGroups(familiesOf(prs, ctx), cards, {
        upcoming: ctx.upcoming,
        states: ctx.states,
        now: Now,
        prBranches: ctx.prBranches,
    });
    const part = groups[0].parts.find((p) => p.number === 422);
    return { part, card: cards[431], cards, other: groups[0].parts.find((p) => p.number === 423) };
}

function offersMerge(card: CardState): boolean {
    return [card.primary, ...card.menu].some((a) => a?.id === "validate" && !a.disabled);
}

describe("a part is ready to merge", () => {
    it("with every condition met, and offers Validate on its own row", () => {
        const { part, card, other } = partOf({});
        expect(part.state).toBe("ready");
        expect(card.turn).toBe("ready");
        expect(card.primary?.id).toBe("validate");
        expect(other.state).toBe("ready");
    });

    it("with a skipped check beside its green required ones: skipped is not missing", () => {
        const checks = [...NineChecks, { name: "Optional", state: "neutral" as const }];
        const { part, card } = partOf({ ci: ci({ checks }) });
        expect(part.state).toBe("ready");
        expect(card.primary?.id).toBe("validate");
        expect(wordPhrase(part.ci.text)).toBe("CI 9/9, 1 skipped");
    });

    it("while an agent works on another part of the same ticket", () => {
        const other = subagentOn("feature/423-part", "#423 settle the thread");
        const { part, card, cards } = partOf({}, upcomingOf([other]));
        expect(part.state).toBe("ready");
        expect(card.works).toBe(false);
        expect(cards[432].works).toBe(true);
    });
});

type Hold = {
    name: string;
    over?: Partial<ReviewPr>;
    upcoming?: UpcomingAnswer;
    asks?: Record<string, RebaseAsk>;
    states?: AgentStatesData;
    state: PartState;
    home?: "yours" | "waiting";
    says?: string;
};

const Holds: Hold[] = [
    { name: "a draft", over: { draft: true }, state: "missing" },
    { name: "a conflict with the base", over: { merge: "conflicts" }, state: "missing", home: "yours" },
    {
        name: "a required check that failed",
        over: {
            merge: "failing",
            ci: ci({
                state: "failure",
                success: 8,
                failure: 1,
                checks: [...NineChecks.slice(0, 8), { name: "Backend", state: "failure" }],
            }),
        },
        state: "missing",
        home: "yours",
    },
    {
        name: "a required check that still runs",
        over: {
            merge: "running",
            ci: ci({
                state: "pending",
                success: 8,
                pending: 1,
                checks: [...NineChecks.slice(0, 8), { name: "Backend", state: "pending" }],
            }),
        },
        state: "running",
        home: "waiting",
    },
    {
        name: "a change a reviewer requested",
        over: { reviewdecision: "CHANGES_REQUESTED" },
        state: "missing",
        home: "yours",
    },
    {
        name: "a review thread still open",
        over: { threads: { read: true, unresolved: 1 } },
        state: "missing",
        home: "yours",
        says: "Missing: 1 review thread to settle",
    },
    {
        name: "several review threads still open",
        over: { threads: { read: true, unresolved: 3 } },
        state: "missing",
        home: "yours",
        says: "Missing: 3 review threads to settle",
    },
    {
        name: "review threads nobody could read",
        over: { threads: { read: false } },
        state: "missing",
        says: "Missing: Review threads not read yet",
    },
    {
        name: "an agent at work on the pull request's own branch",
        upcoming: upcomingOf([subagentOn(Branch, "#422 finish the part")]),
        state: "running",
        home: "waiting",
    },
    {
        name: "a retry that pushes to the pull request's branch",
        upcoming: {
            ...upcomingOf([subagentOn("feature/422-retry", "#422 finish the part (retry)")]),
            prbranches: [{ branch: "feature/422-retry", ticket: 422, pr: 431, ahead: 0, worktree: "/w/retry" }],
        },
        state: "running",
        home: "waiting",
    },
    {
        name: "a task handed over to an agent that works on it",
        upcoming: upcomingOf([
            {
                branch: Branch,
                worktree: "/w/part",
                kind: "panel",
                blockid: "pierre",
                agent: "claude",
                started: Now - 120_000,
            } as BranchAgent,
        ]),
        asks: {
            "431": { kind: "rebase", name: "Pierre", blockId: "pierre", head: "head431", at: Now - 60_000 },
        },
        states: statesOf(
            leadState({ state: "idle" }),
            leadState({ blockid: "pierre", firstname: "Pierre", state: "working", since: Now - 120_000 })
        ),
        state: "running",
        home: "waiting",
    },
];

describe("a part holds back for", () => {
    for (const hold of Holds) {
        it(hold.name, () => {
            const { part, card } = partOf(hold.over ?? {}, hold.upcoming, hold.asks, hold.states);
            expect(part.state, `${card.kind}`).not.toBe("ready");
            expect(card.turn).not.toBe("ready");
            expect(offersMerge(card)).toBe(false);
            if (hold.state === "missing") {
                expect(part.state).toBe("missing");
            }
            if (hold.home != null && hold.state !== "running") {
                expect(partHome(part, { 431: card })).toBe(hold.home);
            }
            if (hold.says != null) {
                expect(wordPhrase(part.text)).toBe(hold.says);
            }
        });
    }

    it("a pull request that is no part keeps its card as it was, Validate anyway in its menu included", () => {
        const failing = ci({
            state: "failure",
            success: 8,
            failure: 1,
            checks: [...NineChecks.slice(0, 8), { name: "Backend", state: "failure" }],
        });
        const answer = answerOf({ prs: [pr(431, 422, { merge: "failing", ci: failing })] });
        const cards = cardsOf(answer, contextOf(answer));
        expect(cards[431].turn).toBe("yours");
        expect(offersMerge(cards[431])).toBe(true);
    });

    it("a part whose pull request is not in the answer reads as to do, never ready", () => {
        const answer = answerOf({ prs: [pr(432, 423)], ticketparts: [ticket(Parent, [422, 423])] });
        const ctx = contextOf(answer);
        const cards = cardsOf(answer, ctx);
        const groups = ticketGroups(familiesOf([...answer.ready], ctx), cards, {
            upcoming: ctx.upcoming,
            states: ctx.states,
            now: Now,
        });
        expect(groups[0].parts.find((p) => p.number === 422).state).toBe("todo");
    });
});
