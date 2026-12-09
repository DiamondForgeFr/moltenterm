// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2902: a pull request ready for review, its required check green and GitHub reporting it mergeable, stayed for a day
// in the Integration panel's "In progress" band, "<lead> is on it", its agent row reading "2 background tasks running ·
// for 1 day". The lead's own turn had ended: its terminal was at work only through what that turn left running. The
// whole path is read here as the panel reads it: wavesrv's answer, the agent states, the card and its section.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { AgentBar, makeCardContext } from "./reviews-agent-bar";
import type { ReviewCheck, ReviewPr } from "./reviews-model";
import { cardStates, sectionsByTurn } from "./reviews-sections-model";
import { branchAgents, type BranchAgent, type UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Now = Date.UTC(2026, 11, 9, 9, 30);
const DayAgo = Now - 23 * 3_600_000;
const Branch = "fix/4200-ledger-rounding";
const Lead = "lead-block";
const Required: ReviewCheck[] = [{ name: "CI", state: "success" }];

function readyPr(over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number: 4201,
        ticket: 4200,
        title: "Ledger rounding",
        url: "https://github.com/acme/app/pull/4201",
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

// The lead's terminal as wavesrv publishes it: its main session idle, at work through one sub-agent and one command.
function leadInfo(over: Partial<AgentStateInfo> = {}): AgentStateInfo {
    return {
        blockid: Lead,
        agent: "claude",
        firstname: "Odile",
        state: "working",
        background: true,
        subagents: 1,
        message: "2 background tasks running",
        messagetext: { code: "agentState.backgroundTasks", vars: { count: "2" } },
        since: DayAgo,
        version: 1,
        ...over,
    };
}

function states(info: AgentStateInfo): AgentStatesData {
    return { states: { [info.blockid]: info }, versions: { [info.blockid]: info.version } };
}

function answer(extra: BranchAgent[] = []): UpcomingAnswer {
    return {
        dir: "/p",
        branches: [],
        agents: [
            {
                branch: Branch,
                worktree: "/p/.claude/worktrees/fix-4200",
                kind: "panel",
                blockid: Lead,
                started: DayAgo,
            },
            ...extra,
        ],
        drafts: [],
        at: Now,
    };
}

function turnOf(upcoming: UpcomingAnswer, data: AgentStatesData, pr = readyPr()) {
    const ctx = makeCardContext("/p", t, upcoming, data, Now, {});
    const cards = cardStates([pr], {}, (n) => String(n), ctx);
    return { card: cards[pr.number], sections: sectionsByTurn([pr], cards, "state"), ctx };
}

describe("a ready, green, mergeable pull request whose lead claims background tasks for a day (#2902)", () => {
    it("is offered for merge, among the pull requests ready to merge", () => {
        const { card, sections } = turnOf(answer(), states(leadInfo()));
        expect(card.kind).toBe("ready");
        expect(sections.map((s) => s.turn)).toEqual(["ready"]);
        expect(card.primary?.id).toBe("validate");
        expect(card.primary?.disabled).toBeUndefined();
    });

    it("still shows the lead attached to it, with what it claims", () => {
        const { ctx } = turnOf(answer(), states(leadInfo()));
        const agents = branchAgents(ctx.upcoming, ctx.states, Branch, 4200, 4201);
        expect(agents.map((a) => [a.kind, a.leftover])).toEqual([["panel", true]]);
        expect(renderToStaticMarkup(<AgentBar facts={agents[0]} />)).toContain("2 background tasks running");
    });

    it("says nothing runs on it: the lead's claim is not the pull request's work", () => {
        const { card } = turnOf(answer(), states(leadInfo()));
        expect(card.works).toBe(false);
    });

    it("stays in progress while it is a draft", () => {
        const { card } = turnOf(answer(), states(leadInfo()), readyPr({ draft: true }));
        expect(card.kind).toBe("agent-working");
    });
});

describe("work on evidence still holds a ready pull request (#2712)", () => {
    it("a lead whose own turn is in progress keeps it in progress", () => {
        const info = leadInfo({ background: false, subagents: 0, message: "", messagetext: undefined });
        const { card, sections } = turnOf(answer(), states(info));
        expect(card.kind).toBe("agent-working");
        expect(sections.map((s) => s.turn)).toEqual(["waiting"]);
    });

    it("a sub-agent running on the branch keeps it in progress", () => {
        const sub: BranchAgent = {
            branch: Branch,
            worktree: "/p/.claude/worktrees/fix-4200",
            kind: "subagent",
            parentblockid: Lead,
            activeat: Now - 60_000,
            state: "running",
            description: "#4200 fix the rounding",
        };
        const { card } = turnOf(answer([sub]), states(leadInfo()));
        expect(card.kind).toBe("agent-working");
    });

    it("a lead whose background work ended is no agent at work", () => {
        const info = leadInfo({ state: "idle", background: false, subagents: 0, message: "", messagetext: undefined });
        const { card } = turnOf(answer(), states(info));
        expect(card.kind).toBe("ready");
    });
});
