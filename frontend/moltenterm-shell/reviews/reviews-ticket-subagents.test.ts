// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2634: a PR's card counts every sub-agent of its ticket, the running one first, even one in a worktree on another
// branch of the ticket (a retry that pushes to the PR's branch); a finished one it replaced is history, and the card
// offers no Resume while one runs. Synthetic agents, tickets and branches only.

import { describe, expect, it } from "vitest";
import type { AgentStatesData } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { duration } from "../time-format";
import { cardState } from "./reviews-card-model";
import type { ReviewPr } from "./reviews-model";
import { CardContext, cardInputOf } from "./reviews-sections-model";
import { barTimeText, branchAgents, type BranchAgent, type UpcomingAnswer } from "./reviews-upcoming-model";

const Now = 10 * 3_600_000;
const Ticket = 9629;
const PrNumber = 9630;
const PrBranch = `fix/${Ticket}-block-line-component`;
const RetryBranch = `fix/${Ticket}-block-line-retry`;

function pr(over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number: PrNumber,
        title: "Block line component",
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
        agents: [{ firstname: "Lead", agent: "claude" }],
        ...over,
    };
}

const States = {
    states: { lead: { state: "idle", firstname: "Lead", agent: "claude", since: Now - 60_000 } },
} as unknown as AgentStatesData;

const Finished: BranchAgent = {
    branch: PrBranch,
    worktree: "/w/first",
    kind: "subagent",
    parentblockid: "lead",
    parentfirstname: "Lead",
    model: "haiku",
    description: `#${Ticket} block line component`,
    state: "done",
    activeat: Now - 88 * 60_000,
};

const Retry: BranchAgent = {
    branch: RetryBranch,
    worktree: "/w/retry",
    kind: "subagent",
    parentblockid: "lead",
    parentfirstname: "Lead",
    model: "sonnet",
    description: `#${Ticket} finish block line (retry)`,
    state: "running",
    started: Now - 60 * 60_000,
    activeat: Now - 60_000,
};

function upcoming(agents: BranchAgent[]): UpcomingAnswer {
    return {
        dir: "/p",
        branches: [],
        agents,
        drafts: [{ branch: PrBranch, ticket: Ticket, status: "AI Testing" }],
        prbranches: [{ branch: RetryBranch, ticket: Ticket, pr: PrNumber, ahead: 0, worktree: "/w/retry" }],
        humantesting: "no",
        at: Now,
    };
}

function ctx(agents: BranchAgent[]): CardContext {
    return { upcoming: upcoming(agents), states: States, now: Now, boardText: (s) => s };
}

describe("a PR's card and the sub-agents of its ticket (#2634)", () => {
    it("reads running, lists the running retry first and offers no Resume", () => {
        const input = cardInputOf(pr(), null, ctx([Finished, Retry]));
        expect(input.agents.map((a) => a.description)).toEqual([Retry.description, Finished.description]);
        const card = cardState(input);
        expect(card.kind).toBe("agent-working");
        expect(card.status.running).toBe(true);
        expect(card.status.line).toMatchObject({
            key: "reviews.card.status.agentSince",
            vars: { name: { key: "reviews.card.name", vars: { name: "Lead" } } },
        });
        expect(card.primary?.id).not.toBe("resume");
        expect(card.menu.some((a) => a.id === "resume")).toBe(false);
        // The sibling branch is still listed as one more branch of the ticket.
        expect(input.others.map((o) => o.branch)).toEqual([RetryBranch]);
    });

    it("counts a running sub-agent whose worktree branch is not the PR's head, without wavesrv's placement", () => {
        const answer = { ...upcoming([Retry]), prbranches: [] };
        const agents = branchAgents(answer, States, PrBranch, Ticket, PrNumber);
        expect(agents).toHaveLength(1);
        expect(agents[0]).toMatchObject({ kind: "subagent", state: "working", subState: "running" });
        const card = cardState(cardInputOf(pr(), null, { ...ctx([Retry]), upcoming: answer }));
        expect(card.kind).toBe("agent-working");
    });

    it("marks the finished sub-agent the retry replaced as superseded, in its own line", () => {
        const [, first] = branchAgents(upcoming([Finished, Retry]), States, PrBranch, Ticket, PrNumber);
        expect(first.superseded).toBe(true);
        expect(barTimeText(t, first, Now)).toBe(
            t("reviewsAgents.subagent.supersededAgo", { duration: duration(88 * 60_000, "coarse") })
        );
    });

    it("still offers Resume once every sub-agent of the ticket finished, and marks none superseded", () => {
        const done = { ...Retry, state: "done" as const };
        const input = cardInputOf(pr(), null, ctx([Finished, done]));
        expect(input.agents.some((a) => a.superseded)).toBe(false);
        const card = cardState(input);
        expect(card.kind).toBe("agent-finish");
        expect(card.primary?.id).toBe("resume");
    });

    it("leaves out a sub-agent on another ticket's branch, and a sibling branch for a row without a PR", () => {
        const other = { ...Retry, branch: "fix/9700-other", description: "#9700 other work" };
        expect(branchAgents(upcoming([other]), States, PrBranch, Ticket, PrNumber)).toEqual([]);
        expect(branchAgents(upcoming([Retry]), States, PrBranch, Ticket)).toEqual([]);
    });
});
