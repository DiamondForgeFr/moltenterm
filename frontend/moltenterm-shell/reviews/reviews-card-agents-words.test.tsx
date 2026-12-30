// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3169: what a pull request's card says of its ticket's agents: the local CI of its head runs, a sub-agent was stopped or
// went quiet, and a reviewer that ran in another folder is there. Synthetic agents, tickets and branches only.

import { getDefaultStore } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStatesData } from "../agent-state-model";
import { AgentBar, MinuteClock, RowAgentLine } from "./reviews-agent-bar";
import { cardState } from "./reviews-card-model";
import type { ReviewPr } from "./reviews-model";
import { type CardContext, cardInputOf, cardPastAgents } from "./reviews-sections-model";
import { UpcomingAnswers } from "./reviews-upcoming-client";
import { type BranchAgent, branchAgents, MaxPastSubagents, type UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Now = new Date(2026, 9, 16, 12, 0).getTime();
const Minute = 60_000;
const Ticket = 9701;
const PrNumber = 9702;
const PrBranch = `fix/${Ticket}-sample`;

function pr(over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number: PrNumber,
        title: "Sample",
        url: `https://github.com/acme/app/pull/${PrNumber}`,
        branch: PrBranch,
        base: "develop",
        headoid: "abc",
        createdat: "",
        updatedat: "",
        merge: "clean",
        ticket: Ticket,
        draft: true,
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "Backend", state: "success" }] },
        report: { state: "missing" },
        unpublished: 0,
        agents: [{ firstname: "Nadia", agent: "claude" }],
        ...over,
    };
}

const States = {
    states: { lead: { state: "idle", firstname: "Nadia", agent: "claude", since: Now - Minute } },
} as unknown as AgentStatesData;

function sub(over: Partial<BranchAgent>): BranchAgent {
    return {
        branch: PrBranch,
        worktree: "/p/.claude/worktrees/build",
        kind: "subagent",
        agent: "claude",
        parentblockid: "lead",
        parentfirstname: "Nadia",
        description: `#${Ticket} build`,
        state: "done",
        activeat: Now - 30 * Minute,
        ...over,
    };
}

function upcoming(agents: BranchAgent[], taskagents: BranchAgent[] = [], humantesting: "yes" | "no" = "no") {
    return {
        dir: "/p",
        branches: [],
        agents,
        taskagents,
        drafts: [{ branch: PrBranch, ticket: Ticket, status: "AI Testing" }],
        humantesting,
        at: Now,
    } as UpcomingAnswer;
}

function ctx(answer: UpcomingAnswer): CardContext {
    return { upcoming: answer, states: States, now: Now, boardText: (s) => s };
}

describe("the local CI of the head", () => {
    const stopped = ctx(upcoming([sub({})]));
    const run = { id: "r1", startedat: Now - 4 * Minute };

    it("is said to run or to wait, and nothing is offered to resume", () => {
        for (const queued of [false, true]) {
            const card = cardState(cardInputOf(pr({ localrun: { ...run, queued } }), null, stopped));
            expect(card.kind).toBe("ci-running");
            expect(card.status.running).toBe(true);
            expect(card.status.line).toMatchObject({
                key: queued ? "reviews.card.status.localCiQueued" : "reviews.card.status.localCi",
                vars: { elapsed: "4 min" },
            });
            expect([card.primary, ...card.menu].some((a) => a?.id === "resume")).toBe(false);
        }
    });

    it("without one, the agent stopped before marking the draft ready, as before", () => {
        const card = cardState(cardInputOf(pr(), null, stopped));
        expect(card.kind).toBe("agent-finish");
        expect(card.status.running).toBe(false);
        expect(card.primary?.id).toBe("resume");
    });

    it("holds the draft of a workflow with a human test too, and leaves a ready pull request its merge", () => {
        const human = ctx({ ...upcoming([], [], "yes"), drafts: [] });
        expect(cardState(cardInputOf(pr({ localrun: run }), null, human)).kind).toBe("ci-running");
        // Its agent was asked to finish and stopped: interrupted, unless the run it left is still at work.
        const task: Parameters<typeof cardInputOf>[1] = {
            kind: "finish",
            name: "Nadia",
            blockId: "lead",
            head: "old",
            at: Now - 20 * Minute,
            markReady: true,
        };
        const asked = { ...human, upcoming: { ...human.upcoming, agents: [sub({ kind: "panel", blockid: "lead" })] } };
        expect(cardState(cardInputOf(pr(), task, asked)).kind).toBe("interrupted");
        expect(cardState(cardInputOf(pr({ localrun: run }), task, asked)).kind).toBe("ci-running");
        const open = pr({ draft: false, threads: { read: true, unresolved: 0 } });
        const before = cardState(cardInputOf(open, null, human));
        const during = cardState(cardInputOf({ ...open, localrun: run }, null, human));
        expect(during.kind).toBe(before.kind);
        expect(during.status.running).toBe(true);
    });
});

describe("a sub-agent that no longer works", () => {
    const words = (over: Partial<BranchAgent>) => {
        const [facts] = branchAgents(upcoming([sub(over)]), States, PrBranch, Ticket, PrNumber);
        return renderToStaticMarkup(<AgentBar facts={facts} stacked />);
    };
    const clock = MinuteClock.getInstance().nowAtom;
    const previous = getDefaultStore().get(clock);
    beforeEach(() => getDefaultStore().set(clock, Now));
    afterEach(() => getDefaultStore().set(clock, previous));

    it("reads stopped, with when, once it was stopped", () => {
        const html = words({ stopped: true });
        expect(html).toContain("stopped 30 min ago");
        expect(html).not.toContain("quiet");
        expect(html).not.toContain("finished");
        expect(words({ stopped: true, activeat: 0 })).toMatch(/data-testid="reviews-agent-state"[^>]*>stopped</);
    });

    it("reads finished when it finished, and quiet when its end is not known", () => {
        expect(words({})).toContain("finished 30 min ago");
        expect(words({ state: "quiet" })).toMatch(/data-testid="reviews-agent-state"[^>]*>quiet</);
        expect(words({ state: "quiet", stopped: true })).not.toContain("stopped");
    });

    it("reads stopped and replaced while a later one runs", () => {
        const later = sub({ worktree: "/p/.claude/worktrees/retry", state: "running", activeat: Now });
        const agents = branchAgents(upcoming([sub({ stopped: true }), later]), States, PrBranch, Ticket, PrNumber);
        const html = renderToStaticMarkup(<AgentBar facts={agents.find((a) => a.superseded)} stacked />);
        expect(html).toContain("stopped 30 min ago, replaced by a later sub-agent");
    });
});

describe("a sub-agent that worked on the ticket from another folder", () => {
    const review = `#${Ticket} independent review of PR #${PrNumber}`;
    const reviewer = sub({ branch: "", worktree: "/p", description: review, activeat: Now - 10 * Minute });
    const listed = (task: BranchAgent[], agents: BranchAgent[] = [sub({})], over: Partial<CardContext> = {}) =>
        cardPastAgents(pr(), { ...ctx(upcoming(agents, task)), ...over }).map((a) => a.description);

    it("is on the card, whichever folder it ran in", () => {
        expect(listed([reviewer])).toEqual([review]);
        expect(listed([{ ...reviewer, branch: PrBranch, worktree: "/w/lead" }])).toEqual([review]);
        expect(listed([], [sub({}), { ...reviewer, branch: "worktree-agent-r1", worktree: "/w/r1" }])).toEqual([
            review,
        ]);
        for (const description of [`Review PR ${PrNumber}`, `Check #${Ticket} and PR #${PrNumber}`]) {
            expect(listed([{ ...reviewer, description }])).toEqual([description]);
        }
    });

    it("leaves out one that only mentions this work, or that nothing ties to it", () => {
        for (const other of [
            { ...reviewer, description: `#9800 follow-up of #${Ticket}` },
            { ...reviewer, description: `Compare #${Ticket} with #9800` },
            { ...reviewer, description: `#${Ticket} review of PR #9999` },
            { ...reviewer, description: `#${Ticket}1 review` },
            { ...reviewer, description: "Review the change" },
            { ...reviewer, branch: "fix/9800-other", worktree: "/w/other" },
            { ...reviewer, worktree: "", parentblockid: "elsewhere" },
        ]) {
            expect(listed([other])).toEqual([]);
        }
        const prBranches = new Set(["next"]);
        expect(listed([{ ...reviewer, branch: "next", worktree: "/w/n" }], undefined, { prBranches })).toEqual([]);
    });

    it("follows the parts of a ticket: without the pull request's number, the delivery decides", () => {
        const plain = { ...reviewer, description: `#${Ticket} review` };
        expect(listed([plain], undefined, { delivery: () => false })).toEqual([]);
        expect(listed([plain], undefined, { delivery: () => true })).toEqual([plain.description]);
        expect(listed([reviewer], undefined, { delivery: () => false })).toEqual([review]);
    });

    it("lists the newest first, and never more than a few", () => {
        const many = [1, 2, 3, 4, 5].map((n) => ({
            ...reviewer,
            description: `#${Ticket} review ${n}`,
            activeat: Now - (10 - n) * Minute,
        }));
        expect(listed(many)).toEqual([5, 4, 3].map((n) => `#${Ticket} review ${n}`));
        expect(MaxPastSubagents).toBe(3);
    });

    it("is history: the card's state, its lead and Resume are those it had", () => {
        const without = cardInputOf(pr(), null, ctx(upcoming([sub({})])));
        const withIt = cardInputOf(pr(), null, ctx(upcoming([sub({})], [reviewer])));
        expect(withIt.agents).toEqual(without.agents);
        expect(cardState(withIt)).toEqual(cardState(without));
    });

    describe("in the card's lines", () => {
        const store = getDefaultStore();
        const answers = UpcomingAnswers.getInstance().answersAtom;
        const clock = MinuteClock.getInstance().nowAtom;
        const previous = { answers: store.get(answers), now: store.get(clock) };
        beforeEach(() => store.set(clock, Now));
        afterEach(() => {
            store.set(answers, previous.answers);
            store.set(clock, previous.now);
        });
        const lines = (answer: UpcomingAnswer) => {
            store.set(answers, { "/p": answer });
            return renderToStaticMarkup(
                <RowAgentLine dir="/p" pr={pr()} task={null} onOpenWork={async () => null} onStop={async () => null} />
            );
        };

        it("comes after the branch's own agents, with what it did and when", () => {
            const bars = lines(upcoming([sub({})], [reviewer])).split('data-testid="reviews-agent-bar"');
            expect(bars).toHaveLength(3);
            expect(bars[1]).toContain(`#${Ticket} build`);
            expect(bars[2]).toContain(review);
            expect(bars[2]).toContain("finished 10 min ago");
        });

        it("shows alone too, and does not take the signature of the pull request", () => {
            const html = lines(upcoming([], [reviewer]));
            expect(html).toContain('data-testid="reviews-signature"');
            expect(html).toContain(review);
            expect(html).not.toContain('data-testid="reviews-agent-signers"');
        });
    });
});
