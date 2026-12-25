// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3095: a ready pull request, green and mergeable, stayed "In progress" for a day: the sub-agent that built it had ended
// its turn and only waited on a background command of its own that never ended. A sub-agent whose turn ended and that
// waits only on its own commands is leftover work, as a lead's is (#2902): the pull request is offered for merge and the
// agent's line stays under it, saying it waits. The whole path is read here as the panel reads it: wavesrv's answer, the
// agent states, the card, its section, the sidebar's counts and the merge queue's reading.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { prCountKind } from "../sidebar/pr-counts-model";
import { AgentBar, makeCardContext } from "./reviews-agent-bar";
import { agentLineMoves, busyAgentOf, cardState, launchTakenOver } from "./reviews-card-model";
import type { ReviewCheck, ReviewPr } from "./reviews-model";
import { cardStates, sectionsByTurn } from "./reviews-sections-model";
import { atWork, branchAgents, type BranchAgent, type UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Now = Date.UTC(2026, 11, 25, 9, 30);
const DayAgo = Now - 22 * 3_600_000;
const Branch = "fix/5100-invoice-totals";
const Tree = "/p/.claude/worktrees/agent-5100";
const Lead = "lead-block";
const Required: ReviewCheck[] = [{ name: "CI", state: "success" }];

function readyPr(over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number: 5101,
        ticket: 5100,
        title: "Invoice totals",
        url: "https://github.com/acme/app/pull/5101",
        branch: Branch,
        base: "develop",
        headoid: "abc",
        draft: false,
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: Required },
        report: { state: "missing" },
        unpublished: 0,
        ...over,
    };
}

// The lead, in the main checkout: its own turn ended, its terminal at work through its sub-agent alone.
function leadInfo(over: Partial<AgentStateInfo> = {}): AgentStateInfo {
    return {
        blockid: Lead,
        agent: "claude",
        firstname: "Odile",
        state: "working",
        background: true,
        subagents: 1,
        message: "1 sub-agent at work",
        messagetext: { code: "agentState.subagent" },
        since: DayAgo,
        version: 1,
        ...over,
    };
}

function states(info: AgentStateInfo): AgentStatesData {
    return { states: { [info.blockid]: info }, versions: { [info.blockid]: info.version } };
}

function subagent(over: Partial<BranchAgent> = {}): BranchAgent {
    return {
        branch: Branch,
        worktree: Tree,
        kind: "subagent",
        agent: "claude",
        parentblockid: Lead,
        activeat: DayAgo,
        state: "running",
        description: "#5100 fix the invoice totals",
        agentid: "a5100",
        ...over,
    };
}

function answer(agents: BranchAgent[]): UpcomingAnswer {
    return { dir: "/p", branches: [], agents, drafts: [], at: Now };
}

function read(agents: BranchAgent[], pr = readyPr(), info = leadInfo()) {
    const ctx = makeCardContext("/p", t, answer(agents), states(info), Now, {});
    const cards = cardStates([pr], {}, (n) => String(n), ctx);
    const card = cards[pr.number];
    const facts = branchAgents(ctx.upcoming, ctx.states, Branch, pr.ticket, pr.number);
    return { card, facts, sections: sectionsByTurn([pr], cards, "state") };
}

const Waiting = subagent({ waiting: true });

describe("a ready, green, mergeable pull request whose sub-agent only waits on its own command (#3095)", () => {
    it("is offered for merge, in the ready section and in the sidebar's count", () => {
        const pr = readyPr();
        const { card, sections } = read([Waiting], pr);
        expect(card.kind).toBe("ready");
        expect(card.works).toBe(false);
        expect(sections.map((s) => s.turn)).toEqual(["ready"]);
        expect(card.primary?.id).toBe("validate");
        expect(prCountKind(pr, card)).toBe(prCountKind(pr, cardState({ pr, agents: [] })));
    });

    it("keeps the agent's line, which says it waits for its background work", () => {
        const { facts } = read([Waiting]);
        expect(facts.map((a) => [a.kind, a.subState, a.leftover])).toEqual([["subagent", "running", true]]);
        const html = renderToStaticMarkup(<AgentBar facts={facts[0]} />);
        expect(html).toContain(t("reviewsAgents.subagent.state.waiting"));
        expect(html).not.toContain("reviews-agent-working");
        expect(html).not.toContain("domino");
        expect(agentLineMoves(facts[0], false)).toBe(false);
    });

    it("is no agent at work for the merge queue nor for the ticket's part rows", () => {
        const { card, facts } = read([Waiting]);
        expect(busyAgentOf(card)).toBeNull();
        expect(atWork(facts[0])).toBe(false);
        expect(launchTakenOver({ pr: readyPr(), agents: facts })).toBe(false);
    });
});

describe("what still holds the pull request (#3095)", () => {
    it("a sub-agent in its turn keeps it in progress", () => {
        const { card, sections, facts } = read([subagent()]);
        expect(card.kind).toBe("agent-working");
        expect(sections.map((s) => s.turn)).toEqual(["waiting"]);
        expect(busyAgentOf(card)).not.toBeNull();
        expect(launchTakenOver({ pr: readyPr(), agents: facts })).toBe(true);
    });

    it("one sub-agent in its turn is enough beside one that waits", () => {
        const other = subagent({
            worktree: "/p/.claude/worktrees/agent-5100b",
            agentid: "b5100",
            description: "#5100 retry",
        });
        expect(read([Waiting, other]).card.kind).toBe("agent-working");
        expect(read([other, Waiting]).card.kind).toBe("agent-working");
    });

    it("a draft stays its agent's", () => {
        expect(read([Waiting], readyPr({ draft: true })).card.kind).toBe("agent-working");
    });

    it("a pull request that is not mergeable or not green keeps its own state", () => {
        const conflicts = read([Waiting], readyPr({ merge: "conflicts" })).card;
        expect(conflicts.kind).toBe("agent-working");
        const red = readyPr({
            ci: { state: "failure", success: 0, failure: 1, pending: 0, checks: [{ name: "CI", state: "failure" }] },
        });
        expect(read([Waiting], red).card.kind).toBe("agent-working");
        const pending = readyPr({
            ci: { state: "pending", success: 0, failure: 0, pending: 1, checks: [{ name: "CI", state: "pending" }] },
        });
        expect(read([Waiting], pending).card.kind).toBe("agent-working");
    });

    it("a lead on the branch whose only sub-agent waits is leftover work too", () => {
        const panel: BranchAgent = { branch: Branch, worktree: Tree, kind: "panel", blockid: Lead, started: DayAgo };
        const { card, facts } = read([panel, Waiting]);
        expect(facts.find((a) => a.kind === "panel")?.leftover).toBe(true);
        expect(card.kind).toBe("ready");
    });
});
